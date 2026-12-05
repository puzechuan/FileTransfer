// 文件服务：上传、列表、删除

import {
	fail,
	formatBytes,
	nowSeconds,
	publicFile,
	publicShare,
} from "../honoApp/http.js";

const DEFAULT_MAX_UPLOAD = 100 * 1024 * 1024; // 100 MB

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

		const maxBytes = Number(env.MAX_UPLOAD_BYTES) || DEFAULT_MAX_UPLOAD;
		// R2 写入流必须是已知长度的流；浏览器 XHR 上传会带 Content-Length。
		const contentLength = Number(c.req.header("content-length"));
		if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
			return fail(c, 411, "上传请求缺少有效的 Content-Length");
		}
		if (contentLength > maxBytes) {
			return fail(c, 413, `文件不能超过 ${formatBytes(maxBytes)}`);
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
