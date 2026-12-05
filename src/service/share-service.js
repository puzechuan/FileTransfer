// 分享服务：创建链接、查看信息、下载、停用

import {
	DEFAULT_PBKDF2_ITERATIONS,
	base64UrlEncode,
	hashSecret,
	verifySecret,
} from "../crypto.js";
import {
	contentDisposition,
	fail,
	nowSeconds,
	publicShare,
	readJson,
} from "../honoApp/http.js";
import { getSessionUserId } from "../honoApp/security.js";

const MAX_EXPIRES_IN = 30 * 24 * 60 * 60; // 分享最长 30 天
const MAX_SHARE_PASSWORD = 128;

function iterations(env) {
	const value = Number(env.PASSWORD_ITERATIONS);
	return Number.isInteger(value) && value >= 1000 && value <= 1000000
		? value
		: DEFAULT_PBKDF2_ITERATIONS;
}

async function loadActiveShare(env, token) {
	const share = await env.DB.prepare(
		"SELECT s.*, f.object_key, f.name, f.size, f.mime FROM shares s JOIN files f ON f.id = s.file_id WHERE s.token = ?",
	)
		.bind(token)
		.first();
	if (!share || share.revoked_at) {
		return { error: { status: 410, message: "分享链接已失效" } };
	}
	if (share.expires_at !== null && share.expires_at <= nowSeconds()) {
		return { error: { status: 410, message: "分享链接已过期" } };
	}
	if (share.max_downloads !== null && share.downloads >= share.max_downloads) {
		return { error: { status: 410, message: "分享链接下载次数已用完" } };
	}
	return { share };
}

async function requireShareAccess(c, share) {
	if (!share.require_login) return true;
	return Boolean(await getSessionUserId(c));
}

export function registerShareService(api) {
	// 下载：公开路由，但若分享设置了 require_login，则单独要求登录
	api.get("/shares/:token/download", async (c) => {
		const token = c.req.param("token");
		const { share, error } = await loadActiveShare(c.env, token);
		if (error) return fail(c, error.status, error.message);
		if (!(await requireShareAccess(c, share))) {
			return fail(c, 401, "该分享链接需要登录后访问");
		}

		if (share.password_hash) {
			let provided = c.req.header("x-share-password") ?? "";
			try {
				provided = decodeURIComponent(provided);
			} catch {
				return fail(c, 401, "访问密码错误");
			}
			if (!(await verifySecret(provided, share.password_hash))) {
				return fail(c, 401, "访问密码错误");
			}
		}

		// 条件更新保证并发下载不会超过次数上限
		const update = await c.env.DB.prepare(
			"UPDATE shares SET downloads = downloads + 1 WHERE token = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) AND (max_downloads IS NULL OR downloads < max_downloads)",
		)
			.bind(token, nowSeconds())
			.run();
		if ((update.meta?.changes ?? 0) !== 1) {
			return fail(c, 410, "分享链接已失效或下载次数已用完");
		}

		const range = c.req.header("range");
		let object;
		try {
			object = await c.env.FILES.get(
				share.object_key,
				range ? { range: c.req.raw.headers } : undefined,
			);
		} catch {
			object = null;
		}
		if (!object) return fail(c, 404, "文件不存在");

		const headers = new Headers();
		object.writeHttpMetadata(headers);
		headers.set("etag", object.httpEtag);
		headers.set("content-disposition", contentDisposition(share.name));
		headers.set("x-content-type-options", "nosniff");
		if (range) headers.set("accept-ranges", "bytes");

		const hasBody = "body" in object;
		return new Response(hasBody ? object.body : null, {
			status: hasBody ? (range ? 206 : 200) : 412,
			headers,
		});
	});

	// 分享信息：公开路由，若分享要求登录则单独校验
	api.get("/shares/:token", async (c) => {
		const token = c.req.param("token");
		const { share, error } = await loadActiveShare(c.env, token);
		if (error) return fail(c, error.status, error.message);
		if (!(await requireShareAccess(c, share))) {
			return fail(c, 401, "该分享链接需要登录后访问");
		}

		return c.json({
			file: { name: share.name, size: share.size, mime: share.mime },
			share: {
				expires_at: share.expires_at,
				max_downloads: share.max_downloads,
				downloads: share.downloads,
				password_required: Boolean(share.password_hash),
				require_login: Boolean(share.require_login),
			},
		});
	});

	api.post("/files/:id/shares", async (c) => {
		const userId = c.get("userId");
		const fileId = c.req.param("id");
		const file = await c.env.DB.prepare("SELECT id FROM files WHERE id = ? AND user_id = ?")
			.bind(fileId, userId)
			.first();
		if (!file) return fail(c, 404, "文件不存在");

		const body = (await readJson(c)) ?? {};
		let expiresIn = body.expiresIn === undefined ? 24 * 60 * 60 : Number(body.expiresIn);
		if (!Number.isInteger(expiresIn) || expiresIn < 0 || expiresIn > MAX_EXPIRES_IN) {
			return fail(c, 400, `有效期需在 0-${MAX_EXPIRES_IN} 秒之间（0 表示永不过期）`);
		}
		let maxDownloads = body.maxDownloads === undefined ? null : Number(body.maxDownloads);
		if (maxDownloads === 0 || maxDownloads === null) maxDownloads = null;
		if (
			maxDownloads !== null &&
			(!Number.isInteger(maxDownloads) || maxDownloads < 1 || maxDownloads > 10000)
		) {
			return fail(c, 400, "下载次数需为 0（不限）或 1-10000");
		}
		const requireLogin = body.requireLogin === undefined ? true : Boolean(body.requireLogin);
		const password = String(body.password ?? "").slice(0, MAX_SHARE_PASSWORD);
		const passwordHash = password ? await hashSecret(password, iterations(c.env)) : null;

		const token = base64UrlEncode(crypto.getRandomValues(new Uint8Array(18)));
		const createdAt = nowSeconds();
		const expiresAt = expiresIn > 0 ? createdAt + expiresIn : null;
		await c.env.DB.prepare(
			"INSERT INTO shares (token, file_id, user_id, password_hash, expires_at, max_downloads, downloads, require_login, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)",
		)
			.bind(token, fileId, userId, passwordHash, expiresAt, maxDownloads, requireLogin ? 1 : 0, createdAt)
			.run();

		const row = await c.env.DB.prepare("SELECT * FROM shares WHERE token = ?")
			.bind(token)
			.first();
		return c.json({ share: publicShare(row, new URL(c.req.url).origin) }, 201);
	});

	api.delete("/shares/:token", async (c) => {
		const userId = c.get("userId");
		const token = c.req.param("token");
		const share = await c.env.DB.prepare("SELECT token FROM shares WHERE token = ? AND user_id = ?")
			.bind(token, userId)
			.first();
		if (!share) return fail(c, 404, "分享链接不存在");
		await c.env.DB.prepare("UPDATE shares SET revoked_at = ? WHERE token = ?")
			.bind(nowSeconds(), token)
			.run();
		return c.json({ ok: true });
	});
}
