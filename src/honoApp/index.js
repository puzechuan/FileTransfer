// 后端统一入口：集中挂载服务路由、访问策略和错误处理。

import { Hono } from "hono";
import { fail } from "./http.js";
import { accessPolicy } from "./security.js";
import { registerUserService } from "../service/user-service.js";
import { registerFileService } from "../service/file-service.js";
import { registerShareService } from "../service/share-service.js";

const api = new Hono();

// 所有 /api/* 请求先经过统一访问策略（白名单除外）
api.use("*", accessPolicy);

registerUserService(api);
registerFileService(api);
registerShareService(api);

api.notFound((c) => fail(c, 404, "接口不存在"));

const app = new Hono();

app.route("/api", api);

app.onError((error, c) => {
	console.error(error);
	return fail(c, 500, "服务器内部错误");
});

app.notFound((c) => c.text("Not Found", 404));

export default app;
