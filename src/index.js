import {
	DEFAULT_PBKDF2_ITERATIONS,
	base64UrlEncode,
	constantTimeEqual,
	createSessionToken,
	hashSecret,
	verifySecret,
	verifySessionToken,
} from "./crypto.js";

const COOKIE_NAME = "ft_session";
const SESSION_MAX_AGE = 7 * 24 * 60 * 60; // 7 天
const DEFAULT_MAX_UPLOAD = 100 * 1024 * 1024; // 100 MB
const MAX_EXPIRES_IN = 30 * 24 * 60 * 60; // 分享最长 30 天
const MAX_SHARE_PASSWORD = 128;

function json(data, status = 200, headers = {}) {
	return Response.json(data, { status, headers });
}

function fail(status, message) {
	return json({ error: message }, status);
}

function nowSeconds() {
	return Math.floor(Date.now() / 1000);
}

function getCookie(request, name) {
	const raw = request.headers.get("cookie");
	if (!raw) return null;
	for (const segment of raw.split(";")) {
		const index = segment.indexOf("=");
		if (index < 0) continue;
		if (segment.slice(0, index).trim() === name) {
			try {
				return decodeURIComponent(segment.slice(index + 1).trim());
			} catch {
				return null;
			}
		}
	}
	return null;
}

function requireSessionSecret(env) {
	if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 16) {
		throw new Error("SESSION_SECRET 未配置或长度不足 16 位");
	}
	return env.SESSION_SECRET;
}

function iterations(env) {
	const value = Number(env.PASSWORD_ITERATIONS);
	return Number.isInteger(value) && value >= 1000 && value <= 1000000
		? value
		: DEFAULT_PBKDF2_ITERATIONS;
}

function cookieOptions(request, maxAge) {
	const secure = new URL(request.url).protocol === "https:" ? "Secure; " : "";
	return `Path=/; HttpOnly; SameSite=Lax; ${secure}Max-Age=${maxAge}`;
}

function withSessionCookie(response, token, request, maxAge = SESSION_MAX_AGE) {
	const headers = new Headers(response.headers);
	headers.append("set-cookie", `${COOKIE_NAME}=${token}; ${cookieOptions(request, maxAge)}`);
	return new Response(response.body, { status: response.status, headers });
}

function clearSessionCookie(response, request) {
	const headers = new Headers(response.headers);
	headers.append("set-cookie", `${COOKIE_NAME}=; ${cookieOptions(request, 0)}`);
	return new Response(response.body, { status: response.status, headers });
}

async function currentUserId(request, env) {
	const token = getCookie(request, COOKIE_NAME);
	if (!token || !env.SESSION_SECRET) return null;
	return verifySessionToken(token, env.SESSION_SECRET);
}

async function readJson(request) {
	try {
		return await request.json();
	} catch {
		return null;
	}
}

function formatBytes(bytes) {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function contentDisposition(name) {
	const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, '\\"');
	return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function publicUser(row) {
	return { id: row.id, username: row.username, created_at: row.created_at };
}

function publicFile(row) {
	return {
		id: row.id,
		name: row.name,
		size: row.size,
		mime: row.mime,
		created_at: row.created_at,
	};
}

function publicShare(row, origin) {
	return {
		token: row.token,
		url: `${origin}/#/s/${row.token}`,
		file_id: row.file_id,
		expires_at: row.expires_at,
		max_downloads: row.max_downloads,
		downloads: row.downloads,
		password_required: Boolean(row.password_hash),
		require_login: Boolean(row.require_login),
		revoked_at: row.revoked_at,
		created_at: row.created_at,
		expired: row.expires_at !== null && row.expires_at <= nowSeconds(),
		exhausted: row.max_downloads !== null && row.downloads >= row.max_downloads,
	};
}

function validUsername(value) {
	return /^[A-Za-z0-9_-]{3,32}$/.test(value);
}

async function handleRegister(request, env) {
	if (!env.REGISTRATION_CODE) return fail(403, "当前未开放注册");
	const body = await readJson(request);
	if (!body) return fail(400, "请求格式错误");
	const username = String(body.username ?? "").trim();
	const password = String(body.password ?? "");
	const inviteCode = String(body.inviteCode ?? "");

	if (!validUsername(username)) {
		return fail(400, "用户名需为 3-32 位字母、数字、下划线或短横线");
	}
	if (password.length < 8 || password.length > 128) {
		return fail(400, "密码长度需在 8-128 位之间");
	}
	if (!constantTimeEqual(new TextEncoder().encode(inviteCode), new TextEncoder().encode(env.REGISTRATION_CODE))) {
		return fail(403, "邀请码错误");
	}

	const existing = await env.DB.prepare("SELECT id FROM users WHERE username = ?")
		.bind(username)
		.first();
	if (existing) return fail(409, "用户名已存在");

	const passwordHash = await hashSecret(password, iterations(env));
	const createdAt = nowSeconds();
	let result;
	try {
		result = await env.DB.prepare(
			"INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)",
		)
			.bind(username, passwordHash, createdAt)
			.run();
	} catch {
		return fail(409, "用户名已存在");
	}

	const userId = Number(result.meta?.last_row_id);
	const secret = requireSessionSecret(env);
	const token = await createSessionToken(userId, secret, SESSION_MAX_AGE);
	return withSessionCookie(
		json({ user: { id: userId, username, created_at: createdAt } }, 201),
		token,
		request,
	);
}

async function handleLogin(request, env) {
	const body = await readJson(request);
	if (!body) return fail(400, "请求格式错误");
	const username = String(body.username ?? "").trim();
	const password = String(body.password ?? "");

	const user = await env.DB.prepare(
		"SELECT id, username, password_hash, created_at FROM users WHERE username = ?",
	)
		.bind(username)
		.first();
	if (!user || !(await verifySecret(password, user.password_hash))) {
		return fail(401, "用户名或密码错误");
	}

	const secret = requireSessionSecret(env);
	const token = await createSessionToken(user.id, secret, SESSION_MAX_AGE);
	return withSessionCookie(json({ user: publicUser(user) }), token, request);
}

async function handleMe(request, env) {
	const userId = await currentUserId(request, env);
	if (!userId) return fail(401, "请先登录");
	const user = await env.DB.prepare("SELECT id, username, created_at FROM users WHERE id = ?")
		.bind(userId)
		.first();
	if (!user) return clearSessionCookie(fail(401, "登录已失效"), request);
	return json({ user: publicUser(user) });
}

async function handleUpload(request, env, userId) {
	const rawName = request.headers.get("x-file-name");
	if (!rawName) return fail(400, "缺少文件名");
	let name;
	try {
		name = decodeURIComponent(rawName);
	} catch {
		return fail(400, "文件名编码错误");
	}
	name = name.replace(/[\\/]/g, "_").slice(0, 255) || "unnamed";

	const maxBytes = Number(env.MAX_UPLOAD_BYTES) || DEFAULT_MAX_UPLOAD;
	// R2 写入流必须是已知长度的流；浏览器 XHR 上传会带 Content-Length。
	const contentLength = Number(request.headers.get("content-length"));
	if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
		return fail(411, "上传请求缺少有效的 Content-Length");
	}
	if (contentLength > maxBytes) {
		return fail(413, `文件不能超过 ${formatBytes(maxBytes)}`);
	}
	if (!request.body) return fail(400, "没有文件内容");

	const contentType = request.headers.get("x-file-type") || "application/octet-stream";
	const id = crypto.randomUUID();
	const objectKey = `${userId}/${id}`;
	const actualSize = contentLength;

	// 直接传入 request.body，保留其已知长度，避免在 Worker 中整包缓存文件。
	await env.FILES.put(objectKey, request.body, {
		httpMetadata: { contentType },
		customMetadata: { name, userId: String(userId) },
	});

	const createdAt = nowSeconds();
	await env.DB.prepare(
		"INSERT INTO files (id, user_id, object_key, name, size, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
	)
		.bind(id, userId, objectKey, name, actualSize, contentType, createdAt)
		.run();

	return json({ file: { id, name, size: actualSize, mime: contentType, created_at: createdAt } }, 201);
}

async function handleListFiles(request, env, userId) {
	const { results: files } = await env.DB.prepare(
		"SELECT id, name, size, mime, created_at FROM files WHERE user_id = ? ORDER BY created_at DESC, rowid DESC",
	)
		.bind(userId)
		.all();
	const { results: shares } = await env.DB.prepare(
		"SELECT token, file_id, expires_at, max_downloads, downloads, password_hash, require_login, revoked_at, created_at FROM shares WHERE user_id = ? ORDER BY created_at DESC, rowid DESC",
	)
		.bind(userId)
		.all();

	const origin = new URL(request.url).origin;
	const sharesByFile = new Map();
	for (const share of shares) {
		if (share.revoked_at) continue;
		if (!sharesByFile.has(share.file_id)) sharesByFile.set(share.file_id, []);
		sharesByFile.get(share.file_id).push(publicShare(share, origin));
	}

	return json({
		files: files.map((file) => ({ ...publicFile(file), shares: sharesByFile.get(file.id) ?? [] })),
	});
}

async function handleDeleteFile(request, env, userId, fileId) {
	const file = await env.DB.prepare(
		"SELECT id, object_key FROM files WHERE id = ? AND user_id = ?",
	)
		.bind(fileId, userId)
		.first();
	if (!file) return fail(404, "文件不存在");

	await env.FILES.delete(file.object_key);
	await env.DB.prepare("DELETE FROM shares WHERE file_id = ?").bind(fileId).run();
	await env.DB.prepare("DELETE FROM files WHERE id = ?").bind(fileId).run();
	return json({ ok: true });
}

async function handleCreateShare(request, env, userId, fileId) {
	const file = await env.DB.prepare("SELECT id FROM files WHERE id = ? AND user_id = ?")
		.bind(fileId, userId)
		.first();
	if (!file) return fail(404, "文件不存在");

	const body = (await readJson(request)) ?? {};
	let expiresIn = body.expiresIn === undefined ? 24 * 60 * 60 : Number(body.expiresIn);
	if (!Number.isInteger(expiresIn) || expiresIn < 0 || expiresIn > MAX_EXPIRES_IN) {
		return fail(400, `有效期需在 0-${MAX_EXPIRES_IN} 秒之间（0 表示永不过期）`);
	}
	let maxDownloads = body.maxDownloads === undefined ? null : Number(body.maxDownloads);
	if (maxDownloads === 0 || maxDownloads === null) maxDownloads = null;
	if (maxDownloads !== null && (!Number.isInteger(maxDownloads) || maxDownloads < 1 || maxDownloads > 10000)) {
		return fail(400, "下载次数需为 0（不限）或 1-10000");
	}
	const requireLogin = body.requireLogin === undefined ? true : Boolean(body.requireLogin);
	const password = String(body.password ?? "").slice(0, MAX_SHARE_PASSWORD);
	const passwordHash = password ? await hashSecret(password, iterations(env)) : null;

	const token = base64UrlEncode(crypto.getRandomValues(new Uint8Array(18)));
	const createdAt = nowSeconds();
	const expiresAt = expiresIn > 0 ? createdAt + expiresIn : null;
	await env.DB.prepare(
		"INSERT INTO shares (token, file_id, user_id, password_hash, expires_at, max_downloads, downloads, require_login, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)",
	)
		.bind(token, fileId, userId, passwordHash, expiresAt, maxDownloads, requireLogin ? 1 : 0, createdAt)
		.run();

	const row = await env.DB.prepare("SELECT * FROM shares WHERE token = ?").bind(token).first();
	return json({ share: publicShare(row, new URL(request.url).origin) }, 201);
}

async function handleRevokeShare(request, env, userId, token) {
	const share = await env.DB.prepare("SELECT token FROM shares WHERE token = ? AND user_id = ?")
		.bind(token, userId)
		.first();
	if (!share) return fail(404, "分享链接不存在");
	await env.DB.prepare("UPDATE shares SET revoked_at = ? WHERE token = ?")
		.bind(nowSeconds(), token)
		.run();
	return json({ ok: true });
}

async function loadActiveShare(env, token) {
	const share = await env.DB.prepare(
		"SELECT s.*, f.object_key, f.name, f.size, f.mime FROM shares s JOIN files f ON f.id = s.file_id WHERE s.token = ?",
	)
		.bind(token)
		.first();
	if (!share || share.revoked_at) return { error: fail(410, "分享链接已失效") };
	if (share.expires_at !== null && share.expires_at <= nowSeconds()) {
		return { error: fail(410, "分享链接已过期") };
	}
	if (share.max_downloads !== null && share.downloads >= share.max_downloads) {
		return { error: fail(410, "分享链接下载次数已用完") };
	}
	return { share };
}

async function handleShareInfo(request, env, token) {
	const { share, error } = await loadActiveShare(env, token);
	if (error) return error;
	if (share.require_login) {
		const userId = await currentUserId(request, env);
		if (!userId) return fail(401, "该分享链接需要登录后访问");
	}
	return json({
		file: { name: share.name, size: share.size, mime: share.mime },
		share: {
			expires_at: share.expires_at,
			max_downloads: share.max_downloads,
			downloads: share.downloads,
			password_required: Boolean(share.password_hash),
			require_login: Boolean(share.require_login),
		},
	});
}

async function handleShareDownload(request, env, token) {
	const { share, error } = await loadActiveShare(env, token);
	if (error) return error;
	if (share.require_login) {
		const userId = await currentUserId(request, env);
		if (!userId) return fail(401, "该分享链接需要登录后访问");
	}
	if (share.password_hash) {
		let provided = request.headers.get("x-share-password") ?? "";
		try {
			provided = decodeURIComponent(provided);
		} catch {
			return fail(401, "访问密码错误");
		}
		if (!(await verifySecret(provided, share.password_hash))) {
			return fail(401, "访问密码错误");
		}
	}

	// 条件更新保证并发下载不会超过次数上限
	const update = await env.DB.prepare(
		"UPDATE shares SET downloads = downloads + 1 WHERE token = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) AND (max_downloads IS NULL OR downloads < max_downloads)",
	)
		.bind(token, nowSeconds())
		.run();
	if ((update.meta?.changes ?? 0) !== 1) {
		return fail(410, "分享链接已失效或下载次数已用完");
	}

	const range = request.headers.get("range");
	let object;
	try {
		object = await env.FILES.get(share.object_key, range ? { range: request.headers } : undefined);
	} catch {
		object = null;
	}
	if (!object) return fail(404, "文件不存在");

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
}

async function handleApi(request, env, path, url) {
	const method = request.method;

	if (path === "/api/register" && method === "POST") return handleRegister(request, env);
	if (path === "/api/login" && method === "POST") return handleLogin(request, env);
	if (path === "/api/logout" && method === "POST") {
		return clearSessionCookie(json({ ok: true }), request);
	}
	if (path === "/api/me" && method === "GET") return handleMe(request, env);

	// 分享访问接口本身允许匿名请求，是否必须登录由分享链接自己的配置决定
	let match = path.match(/^\/api\/shares\/([^/]+)\/download$/);
	if (match && method === "GET") return handleShareDownload(request, env, match[1]);
	match = path.match(/^\/api\/shares\/([^/]+)$/);
	if (match && method === "GET") return handleShareInfo(request, env, match[1]);

	// 以下接口都需要登录
	const userId = await currentUserId(request, env);
	if (!userId) return fail(401, "请先登录");

	if (path === "/api/upload" && method === "POST") return handleUpload(request, env, userId);
	if (path === "/api/files" && method === "GET") return handleListFiles(request, env, userId);

	match = path.match(/^\/api\/files\/([^/]+)\/shares$/);
	if (match && method === "POST") return handleCreateShare(request, env, userId, match[1]);

	match = path.match(/^\/api\/files\/([^/]+)$/);
	if (match && method === "DELETE") return handleDeleteFile(request, env, userId, match[1]);

	match = path.match(/^\/api\/shares\/([^/]+)$/);
	if (match && method === "DELETE") return handleRevokeShare(request, env, userId, match[1]);

	return fail(404, "接口不存在");
}

export default {
	async fetch(request, env) {
		try {
			const url = new URL(request.url);
			if (url.pathname.startsWith("/api/")) {
				return handleApi(request, env, url.pathname, url);
			}
			return new Response("Not Found", { status: 404 });
		} catch (error) {
			console.error(error);
			return fail(500, "服务器内部错误");
		}
	},
};
