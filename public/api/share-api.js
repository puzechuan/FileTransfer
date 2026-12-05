import { request, download } from "./request.js";

// 分享服务：创建链接、查看信息、下载、停用

export function createShare(fileId, options) {
	return request(`/api/files/${encodeURIComponent(fileId)}/shares`, {
		method: "POST",
		body: options,
	});
}

export function getShareInfo(token) {
	return request(`/api/shares/${encodeURIComponent(token)}`);
}

export function revokeShare(token) {
	return request(`/api/shares/${encodeURIComponent(token)}`, {
		method: "DELETE",
	});
}

export function downloadSharedFile(token, password = "", { onProgress } = {}) {
	const headers = {};
	if (password) headers["x-share-password"] = encodeURIComponent(password);
	return download(`/api/shares/${encodeURIComponent(token)}/download`, {
		headers,
		onProgress,
	});
}
