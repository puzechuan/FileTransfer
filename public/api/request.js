// 统一的 API 访问工具：所有前端服务模块都通过这里发请求。
// 负责：拼接请求、统一 JSON 解析、统一错误对象、上传进度、文件下载。

export class ApiError extends Error {
	constructor(message, status, data = null) {
		super(message);
		this.name = "ApiError";
		this.status = status;
		this.data = data;
	}
}

function toApiError(response, data) {
	return new ApiError(
		data?.error || `请求失败 (${response.status})`,
		response.status,
		data,
	);
}

async function readJson(response) {
	if (response.status === 204) return null;
	return response.json().catch(() => ({}));
}

/**
 * 发送 JSON / 普通请求。
 * body 为普通对象时自动 JSON.stringify 并设置 content-type。
 */
export async function request(path, options = {}) {
	const { body, headers, ...rest } = options;
	const finalHeaders = { ...(headers ?? {}) };
	let payload = body;

	if (body !== undefined && body !== null && isPlainBody(body)) {
		if (!Object.keys(finalHeaders).some((key) => key.toLowerCase() === "content-type")) {
			finalHeaders["content-type"] = "application/json";
		}
		payload = JSON.stringify(body);
	}

	const response = await fetch(path, {
		credentials: "same-origin",
		...rest,
		headers: finalHeaders,
		body: payload,
	});
	const data = await readJson(response);
	if (!response.ok) throw toApiError(response, data);
	return data;
}

function isPlainBody(value) {
	return (
		typeof value === "object" &&
		!(value instanceof FormData) &&
		!(value instanceof Blob) &&
		!(value instanceof ArrayBuffer) &&
		!(value instanceof URLSearchParams)
	);
}

/**
 * 上传文件。使用 XMLHttpRequest 以获得上传进度。
 * onProgress(fraction, loaded, total)
 */
export function upload(path, file, { headers = {}, onProgress } = {}) {
	return new Promise((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		xhr.open("POST", path);
		xhr.withCredentials = true;
		for (const [key, value] of Object.entries(headers)) {
			xhr.setRequestHeader(key, value);
		}

		if (onProgress) {
			xhr.upload.onprogress = (event) => {
				if (!event.lengthComputable) return;
				onProgress(event.loaded / event.total, event.loaded, event.total);
			};
		}

		xhr.onerror = () => reject(new ApiError("网络错误，请求失败", 0));
		xhr.onload = () => {
			let data = {};
			try {
				data = JSON.parse(xhr.responseText);
			} catch {
				/* 非 JSON 响应时保留空对象 */
			}
			if (xhr.status < 200 || xhr.status >= 300) {
				reject(new ApiError(data?.error || `请求失败 (${xhr.status})`, xhr.status, data));
				return;
			}
			resolve(data);
		};

		xhr.send(file);
	});
}

/**
 * 下载二进制文件。返回 { blob, headers }。
 * 传了 onProgress 时改用 XHR，以便拿到下载进度：onProgress(fraction, loaded, total)，
 * 服务端没给 Content-Length 时 fraction 为 null。
 */
export async function download(path, { headers = {}, onProgress } = {}) {
	if (!onProgress) {
		const response = await fetch(path, {
			credentials: "same-origin",
			headers,
		});
		if (!response.ok) {
			const data = await readJson(response);
			throw toApiError(response, data);
		}
		return { blob: await response.blob(), headers: response.headers };
	}

	return new Promise((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		xhr.open("GET", path);
		xhr.responseType = "blob";
		xhr.withCredentials = true;
		for (const [key, value] of Object.entries(headers)) {
			xhr.setRequestHeader(key, value);
		}

		xhr.onprogress = (event) => {
			const total =
				event.lengthComputable && event.total > 0
					? event.total
					: Number(xhr.getResponseHeader("content-length")) || 0;
			onProgress(total > 0 ? Math.min(event.loaded / total, 1) : null, event.loaded, total);
		};

		xhr.onerror = () => reject(new ApiError("网络错误，下载失败", 0));
		xhr.onload = async () => {
			if (xhr.status < 200 || xhr.status >= 300) {
				let data = {};
				try {
					// responseType 为 blob，错误响应体会被包成 Blob，需要读成文本再解析
					data = JSON.parse(await xhr.response.text());
				} catch {
					/* 非 JSON 错误体 */
				}
				reject(new ApiError(data?.error || `下载失败 (${xhr.status})`, xhr.status, data));
				return;
			}
			resolve({ blob: xhr.response, headers: xhr.getAllResponseHeaders() });
		};

		xhr.send();
	});
}
