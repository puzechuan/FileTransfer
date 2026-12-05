// 用户服务：邮箱验证码注册、登录、退出、改密、邮箱找回密码

import {
	DEFAULT_PBKDF2_ITERATIONS,
	hashSecret,
	verifySecret,
} from "../crypto.js";
import { fail, failFromError, nowSeconds, publicUser, readJson } from "../honoApp/http.js";
import { signIn, signOut } from "../honoApp/security.js";
import {
	consumeEmailCode,
	normalizeEmail,
	requestEmailCode,
	validEmail,
} from "./email-code-service.js";

function iterations(env) {
	const value = Number(env.PASSWORD_ITERATIONS);
	return Number.isInteger(value) && value >= 1000 && value <= 1000000
		? value
		: DEFAULT_PBKDF2_ITERATIONS;
}

function validUsername(value) {
	return /^[A-Za-z0-9_-]{3,32}$/.test(value);
}

function validPassword(value) {
	return typeof value === "string" && value.length >= 8 && value.length <= 128;
}

async function registrationOpen(env) {
	if (!env.DB) return false;
	try {
		const setting = await env.DB.prepare(
			"SELECT value FROM settings WHERE key = 'registration_enabled'",
		).first();
		return setting?.value === "1";
	} catch {
		return false;
	}
}

export function registerUserService(api) {
	// 发送邮箱验证码：注册前验证邮箱归属，忘记密码时也用它
	api.post("/email-code", async (c) => {
		const { env } = c;
		const body = await readJson(c);
		if (!body) return fail(c, 400, "请求格式错误");

		const email = normalizeEmail(body.email);
		const purpose = String(body.purpose ?? "register");
		if (purpose !== "register" && purpose !== "reset") {
			return fail(c, 400, "purpose 参数无效");
		}
		if (!validEmail(email)) return fail(c, 400, "邮箱格式不正确");

		if (purpose === "register") {
			if (!(await registrationOpen(env))) return fail(c, 403, "注册已关闭");
			const existing = await env.DB.prepare("SELECT id FROM users WHERE email = ?")
				.bind(email)
				.first();
			if (existing) return fail(c, 409, "该邮箱已注册，可直接登录");
		} else {
			const user = await env.DB.prepare("SELECT id FROM users WHERE email = ?")
				.bind(email)
				.first();
			// 未注册的邮箱不发信，但返回与成功一致的结果，避免被用来探测账号
			if (!user) {
				return c.json({
					ok: true,
					message: "如果该邮箱已注册，验证码已发送",
					cooldown: 60,
				});
			}
		}

		try {
			const result = await requestEmailCode(env, email, purpose);
			return c.json({
				ok: true,
				message: "验证码已发送，请查看邮箱",
				...result,
			});
		} catch (error) {
			return failFromError(c, error);
		}
	});

	api.post("/register", async (c) => {
		const { env } = c;
		if (!(await registrationOpen(env))) return fail(c, 403, "注册已关闭");

		const body = await readJson(c);
		if (!body) return fail(c, 400, "请求格式错误");
		const username = String(body.username ?? "").trim();
		const email = normalizeEmail(body.email);
		const code = String(body.code ?? "").trim();
		const password = String(body.password ?? "");

		if (!validUsername(username)) {
			return fail(c, 400, "用户名需为 3-32 位字母、数字、下划线或短横线");
		}
		if (!validEmail(email)) return fail(c, 400, "邮箱格式不正确");
		if (!validPassword(password)) return fail(c, 400, "密码长度需在 8-128 位之间");

		const usernameTaken = await env.DB.prepare("SELECT id FROM users WHERE username = ?")
			.bind(username)
			.first();
		if (usernameTaken) return fail(c, 409, "用户名已存在");
		const emailTaken = await env.DB.prepare("SELECT id FROM users WHERE email = ?")
			.bind(email)
			.first();
		if (emailTaken) return fail(c, 409, "该邮箱已注册");

		try {
			await consumeEmailCode(env, email, "register", code);
		} catch (error) {
			return failFromError(c, error);
		}

		const passwordHash = await hashSecret(password, iterations(env));
		const createdAt = nowSeconds();
		let result;
		try {
			result = await env.DB.prepare(
				"INSERT INTO users (username, email, password_hash, created_at, is_admin) VALUES (?, ?, ?, ?, 0)",
			)
				.bind(username, email, passwordHash, createdAt)
				.run();
		} catch {
			return fail(c, 409, "用户名或邮箱已被使用");
		}

		const userId = Number(result.meta?.last_row_id);
		await signIn(c, userId);
		return c.json(
			{ user: { id: userId, username, email, created_at: createdAt, is_admin: false } },
			201,
		);
	});

	api.post("/login", async (c) => {
		const body = await readJson(c);
		if (!body) return fail(c, 400, "请求格式错误");
		const identifier = String(body.username ?? "").trim();
		const password = String(body.password ?? "");

		const user = await c.env.DB.prepare(
			"SELECT id, username, email, password_hash, created_at, is_admin FROM users WHERE username = ? OR email = ?",
		)
			.bind(identifier, normalizeEmail(identifier))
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

	// 邮箱找回密码：验证码验证通过后重置密码，并直接登录
	api.post("/password/reset", async (c) => {
		const { env } = c;
		const body = await readJson(c);
		if (!body) return fail(c, 400, "请求格式错误");

		const email = normalizeEmail(body.email);
		const code = String(body.code ?? "").trim();
		const password = String(body.password ?? "");

		if (!validEmail(email)) return fail(c, 400, "邮箱格式不正确");
		if (!validPassword(password)) return fail(c, 400, "密码长度需在 8-128 位之间");

		const user = await env.DB.prepare(
			"SELECT id, username, email, created_at, is_admin FROM users WHERE email = ?",
		)
			.bind(email)
			.first();
		if (!user) return fail(c, 400, "邮箱或验证码不正确");

		try {
			await consumeEmailCode(env, email, "reset", code);
		} catch (error) {
			return failFromError(c, error);
		}

		const passwordHash = await hashSecret(password, iterations(env));
		await env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?")
			.bind(passwordHash, user.id)
			.run();

		await signIn(c, user.id);
		return c.json({ ok: true, user: publicUser(user) });
	});

	api.post("/me/password", async (c) => {
		const userId = c.get("userId");
		const body = await readJson(c);
		if (!body) return fail(c, 400, "请求格式错误");
		const currentPassword = String(body.currentPassword ?? "");
		const newPassword = String(body.newPassword ?? "");
		if (!validPassword(newPassword)) {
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
			"SELECT id, username, email, created_at, is_admin FROM users WHERE id = ?",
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
