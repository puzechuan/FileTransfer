// 配置服务：把服务端可调参数（如单文件上限）暴露给前端展示

const DEFAULT_MAX_UPLOAD = 100 * 1024 * 1024; // 100 MB

// 单文件上传上限：优先读 MAX_UPLOAD_BYTES 变量，非法或未设置时回退默认值
export function maxUploadBytes(env) {
	const configured = Number(env.MAX_UPLOAD_BYTES);
	return Number.isSafeInteger(configured) && configured > 0
		? configured
		: DEFAULT_MAX_UPLOAD;
}

// 展示用的上限文案：整数 MB 不带小数（100 MB），否则保留一位（1.5 MB）
export function formatLimit(bytes) {
	const mb = bytes / (1024 * 1024);
	if (mb >= 1024) {
		const gb = mb / 1024;
		return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
	}
	return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

export function registerConfigService(api) {
	api.get("/config", (c) => {
		const bytes = maxUploadBytes(c.env);
		return c.json({
			max_upload_bytes: bytes,
			max_upload_label: formatLimit(bytes),
		});
	});
}
