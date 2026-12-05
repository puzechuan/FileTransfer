// 文件服务：上传、列表、删除

import {
	contentDisposition,
	fail,
	nowSeconds,
	publicFile,
	publicShare,
} from "../honoApp/http.js";
import { formatLimit, maxUploadBytes } from "./config-service.js";

export function registerFileService(api) {
	api.post("/upload", async (c) => {
		const { env } = c;
		const userId = c.get("userId");
		const rawName = c.req.header("x-file-name");
		if (!rawName) return fail(c, 400, "缺少文件名");
		let name;
		try {
			name = decodeURIComponent(rawName);
		} catch {
			return fail(c, 400, "文件名编码错误");
		}
		name = name.replace(/[\\/]/g, "_").slice(0, 255) || "unnamed";

		const maxBytes = maxUploadBytes(env);
		// R2 写入流必须是已知长度的流；浏览器 XHR 上传会带 Content-Length。
		const contentLength = Number(c.req.header("content-length"));
		if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
			return fail(c, 411, "上传请求缺少有效的 Content-Length");
		}
		if (contentLength > maxBytes) {
			return fail(c, 413, `文件不能超过 ${formatLimit(maxBytes)}`);
		}
		if (!c.req.raw.body) return fail(c, 400, "没有文件内容");

		const contentType = c.req.header("x-file-type") || "application/octet-stream";
		const id = crypto.randomUUID();
		const objectKey = `${userId}/${id}`;

		// 直接传入 request.body，保留其已知长度，避免在 Worker 中整包缓存文件。
		await env.FILES.put(objectKey, c.req.raw.body, {
			httpMetadata: { contentType },
			customMetadata: { name, userId: String(userId) },
		});

		const createdAt = nowSeconds();
		await env.DB.prepare(
			"INSERT INTO files (id, user_id, object_key, name, size, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
		)
			.bind(id, userId, objectKey, name, contentLength, contentType, createdAt)
			.run();

		return c.json(
			{
				file: {
					id,
					name,
					size: contentLength,
					mime: contentType,
					created_at: createdAt,
				},
			},
			201,
		);
	});

	api.get("/files", async (c) => {
		const userId = c.get("userId");
		const { results: files } = await c.env.DB.prepare(
			"SELECT id, name, size, mime, created_at FROM files WHERE user_id = ? ORDER BY created_at DESC, rowid DESC",
		)
			.bind(userId)
			.all();
		const { results: shares } = await c.env.DB.prepare(
			"SELECT token, file_id, expires_at, max_downloads, downloads, password_hash, require_login, revoked_at, created_at FROM shares WHERE user_id = ? ORDER BY created_at DESC, rowid DESC",
		)
			.bind(userId)
			.all();

		const origin = new URL(c.req.url).origin;
		const sharesByFile = new Map();
		for (const share of shares) {
			if (share.revoked_at) continue;
			if (!sharesByFile.has(share.file_id)) sharesByFile.set(share.file_id, []);
			sharesByFile.get(share.file_id).push(publicShare(share, origin));
		}

		return c.json({
			files: files.map((file) => ({
				...publicFile(file),
				shares: sharesByFile.get(file.id) ?? [],
			})),
		});
	});

	// 文件所有者直接下载原件：不经过分享链接，不消耗分享次数
	api.get("/files/:id/download", async (c) => {
		const userId = c.get("userId");
		const file = await c.env.DB.prepare(
			"SELECT object_key, name FROM files WHERE id = ? AND user_id = ?",
		)
			.bind(c.req.param("id"), userId)
			.first();
		if (!file) return fail(c, 404, "文件不存在");

		const range = c.req.header("range");
		let object;
		try {
			object = await c.env.FILES.get(
				file.object_key,
				range ? { range: c.req.raw.headers } : undefined,
			);
		} catch {
			object = null;
		}
		if (!object) return fail(c, 404, "文件不存在");

		const headers = new Headers();
		object.writeHttpMetadata(headers);
		headers.set("etag", object.httpEtag);
		headers.set("content-disposition", contentDisposition(file.name));
		headers.set("x-content-type-options", "nosniff");
		if (range) headers.set("accept-ranges", "bytes");

		const hasBody = "body" in object;
		return new Response(hasBody ? object.body : null, {
			status: hasBody ? (range ? 206 : 200) : 412,
			headers,
		});
	});

	api.delete("/files/:id", async (c) => {
		const userId = c.get("userId");
		const fileId = c.req.param("id");
		const file = await c.env.DB.prepare(
			"SELECT id, object_key FROM files WHERE id = ? AND user_id = ?",
		)
			.bind(fileId, userId)
			.first();
		if (!file) return fail(c, 404, "文件不存在");

		await c.env.FILES.delete(file.object_key);
		await c.env.DB.prepare("DELETE FROM shares WHERE file_id = ?").bind(fileId).run();
		await c.env.DB.prepare("DELETE FROM files WHERE id = ?").bind(fileId).run();
		return c.json({ ok: true });
	});
}
