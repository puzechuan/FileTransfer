// honoApp 内部共用的 HTTP 与数据格式化工具

export function nowSeconds() {
	return Math.floor(Date.now() / 1000);
}

export function fail(c, status, message) {
	return c.json({ error: message }, status);
}

export async function readJson(c) {
	try {
		return await c.req.json();
	} catch {
		return null;
	}
}

export function formatBytes(bytes) {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function contentDisposition(name) {
	const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, '\\"');
	return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export function publicUser(row) {
	return {
		id: row.id,
		username: row.username,
		created_at: row.created_at,
		is_admin: Boolean(row.is_admin),
	};
}

export function publicFile(row) {
	return {
		id: row.id,
		name: row.name,
		size: row.size,
		mime: row.mime,
		created_at: row.created_at,
	};
}

export function publicShare(row, origin) {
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
