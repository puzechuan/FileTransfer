import { request } from "./request.js";

// 配置服务：读取服务端可调参数（如单文件上限）

export function getConfig() {
	return request("/api/config");
}
