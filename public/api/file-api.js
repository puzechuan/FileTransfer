import { request, upload } from "./request.js";

// 文件服务：上传、列表、删除

export function listFiles() {
	return request("/api/files");
}

export function deleteFile(id) {
	return request(`/api/files/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function uploadFile(file, { onProgress } = {}) {
	return upload("/api/upload", file, {
		headers: {
			"x-file-name": encodeURIComponent(file.name),
			"x-file-size": String(file.size),
			"x-file-type": file.type || "application/octet-stream",
		},
		onProgress,
	});
}
