// 用户服务：注册、登录、退出、当前用户

import {
	DEFAULT_PBKDF2_ITERATIONS,
	constantTimeEqual,
	hashSecret,
	verifySecret,
} from "../crypto.js";
import { fail, nowSeconds, publicUser, readJson } from "../honoApp/http.js";
import { signIn, signOut } from "../honoApp/security.js";

function iterations(env) {
	const value = Number(env.PASSWORD_ITERATIONS);
	return Number.isInteger(value) && value >= 1000 && value <= 1000000
		? value
		: DEFAULT_PBKDF2_ITERATIONS;
}

function validUsername(value) {
	return /^[A-Za-z0-9_-]{3,32}$/.test(value);
}

export function registerUserService(api) {
	api.post("/register", async (c) => {
		const { env } = c;
		if (!env.REGISTRATION_CODE) return fail(c, 403, "当前未开放注册");
		const registrationSetting = await env.DB.prepare(
			"SELECT value FROM settings WHERE key = 'registration_enabled'",
		).first();
		if (registrationSetting?.value !== "1") return fail(c, 403, "注册已关闭");
		const body = await readJson(c);
		if (!body) return fail(c, 400, "请求格式错误");
		const username = String(body.username ?? "").trim();
		const password = String(body.password ?? "");
		const inviteCode = String(body.inviteCode ?? "");

		if (!validUsername(username)) {
			return fail(c, 400, "用户名需为 3-32 位字母、数字、下划线或短横线");
		}
		if (password.length < 8 || password.length > 128) {
			return fail(c, 400, "密码长度需在 8-128 位之间");
		}
		if (
			!constantTimeEqual(
				new TextEncoder().encode(inviteCode),
				new TextEncoder().encode(env.REGISTRATION_CODE),
			)
		) {
			return fail(c, 403, "邀请码错误");
		}

		const existing = await env.DB.prepare("SELECT id FROM users WHERE username = ?")
			.bind(username)
			.first();
		if (existing) return fail(c, 409, "用户名已存在");

		// 首个注册账号自动成为管理员，后续账号由管理员在控制台管理。
		const userCount = await env.DB.prepare("SELECT COUNT(*) AS count FROM users").first();
		const isAdmin = Number(userCount?.count ?? 0) === 0 ? 1 : 0;

		const passwordHash = await hashSecret(password, iterations(env));
		const createdAt = nowSeconds();
		let result;
		try {
			result = await env.DB.prepare(
				"INSERT INTO users (username, password_hash, created_at, is_admin) VALUES (?, ?, ?, ?)",
			)
				.bind(username, passwordHash, createdAt, isAdmin)
				.run();
		} catch {
			return fail(c, 409, "用户名已存在");
		}

		const userId = Number(result.meta?.last_row_id);
		await signIn(c, userId);
		return c.json(
			{ user: { id: userId, username, created_at: createdAt, is_admin: Boolean(isAdmin) } },
			201,
		);
	});

	api.post("/login", async (c) => {
		const body = await readJson(c);
		if (!body) return fail(c, 400, "请求格式错误");
		const username = String(body.username ?? "").trim();
		const password = String(body.password ?? "");

		const user = await c.env.DB.prepare(
			"SELECT id, username, password_hash, created_at, is_admin FROM users WHERE username = ?",
		)
			.bind(username)
			.first();
		if (!user || !(await verifySecret(password, user.password_hash))) {
			return fail(c, 401, "用户名或密码错误");
		}

		await signIn(c, user.id);
		return c.json({ user: publicUser(user) });
	});

	api.post("/logout", (c) => {
		signOut(c);
		return c.json({ ok: true });
	});

	api.post("/me/password", async (c) => {
		const userId = c.get("userId");
		const body = await readJson(c);
		if (!body) return fail(c, 400, "请求格式错误");
		const currentPassword = String(body.currentPassword ?? "");
		const newPassword = String(body.newPassword ?? "");
		if (newPassword.length < 8 || newPassword.length > 128) {
			return fail(c, 400, "新密码长度需在 8-128 位之间");
		}

		const user = await c.env.DB.prepare("SELECT password_hash FROM users WHERE id = ?")
			.bind(userId)
			.first();
		if (!user || !(await verifySecret(currentPassword, user.password_hash))) {
			return fail(c, 401, "当前密码错误");
		}

		const newHash = await hashSecret(newPassword, iterations(c.env));
		await c.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?")
			.bind(newHash, userId)
			.run();
		return c.json({ ok: true });
	});

	api.get("/me", async (c) => {
		const userId = c.get("userId");
		const user = await c.env.DB.prepare(
			"SELECT id, username, created_at, is_admin FROM users WHERE id = ?",
		)
			.bind(userId)
			.first();
		if (!user) {
			signOut(c);
			return fail(c, 401, "登录已失效");
		}
		return c.json({ user: publicUser(user) });
	});
}
