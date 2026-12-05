// 管理员服务：用户管理、角色管理、注册开关

import {
	DEFAULT_PBKDF2_ITERATIONS,
	constantTimeEqual,
	hashSecret,
	sha256Hex,
} from "../crypto.js";
import { fail, nowSeconds, publicUser, readJson } from "../honoApp/http.js";
import { requireAdmin, signIn } from "../honoApp/security.js";

function iterations(env) {
	const value = Number(env.PASSWORD_ITERATIONS);
	return Number.isInteger(value) && value >= 1000 && value <= 1000000
		? value
		: DEFAULT_PBKDF2_ITERATIONS;
}

function validUsername(value) {
	return /^[A-Za-z0-9_-]{3,32}$/.test(value);
}

export function registerAdminService(api) {
	// 初始化管理员账号：公开路由，需用 vars 中的管理员注册密钥校验
	api.post("/init", async (c) => {
		const { env } = c;
		if (!env.ADMIN_REGISTRATION_KEY) {
			return fail(c, 503, "未配置管理员注册密钥");
		}
		const body = await readJson(c);
		if (!body) return fail(c, 400, "请求格式错误");
		const username = String(body.username ?? "").trim();
		const password = String(body.password ?? "");
		const adminKey = String(body.adminKey ?? "");

		if (!validUsername(username)) {
			return fail(c, 400, "用户名需为 3-32 位字母、数字、下划线或短横线");
		}
		if (password.length < 8 || password.length > 128) {
			return fail(c, 400, "密码长度需在 8-128 位之间");
		}
		const providedHash = await sha256Hex(adminKey);
		if (
			!constantTimeEqual(
				new TextEncoder().encode(providedHash),
				new TextEncoder().encode(env.ADMIN_REGISTRATION_KEY),
			)
		) {
			return fail(c, 403, "管理员密钥错误");
		}

		const adminCount = await env.DB.prepare(
			"SELECT COUNT(*) AS count FROM users WHERE is_admin = 1",
		).first();
		if (Number(adminCount?.count ?? 0) > 0) {
			return fail(c, 409, "管理员账号已初始化");
		}
		const existing = await env.DB.prepare("SELECT id FROM users WHERE username = ?")
			.bind(username)
			.first();
		if (existing) return fail(c, 409, "用户名已存在");

		const passwordHash = await hashSecret(password, iterations(env));
		const createdAt = nowSeconds();
		let result;
		try {
			result = await env.DB.prepare(
				"INSERT INTO users (username, password_hash, created_at, is_admin) VALUES (?, ?, ?, 1)",
			)
				.bind(username, passwordHash, createdAt)
				.run();
		} catch {
			return fail(c, 409, "用户名已存在");
		}

		const userId = Number(result.meta?.last_row_id);
		await signIn(c, userId);
		return c.json(
			{ user: { id: userId, username, created_at: createdAt, is_admin: true } },
			201,
		);
	});

	api.get("/admin/users", requireAdmin, async (c) => {
		const { results } = await c.env.DB.prepare(
			"SELECT u.id, u.username, u.email, u.created_at, u.is_admin, (SELECT COUNT(*) FROM files f WHERE f.user_id = u.id) AS file_count, (SELECT COUNT(*) FROM shares s WHERE s.user_id = u.id AND s.revoked_at IS NULL) AS share_count FROM users u ORDER BY u.id",
		).all();
		return c.json({
			users: results.map((row) => ({
				...publicUser(row),
				file_count: row.file_count,
				share_count: row.share_count,
			})),
		});
	});

	api.patch("/admin/users/:id", requireAdmin, async (c) => {
		const targetId = Number(c.req.param("id"));
		const currentUserId = c.get("userId");
		if (!Number.isInteger(targetId)) return fail(c, 400, "用户 ID 无效");
		const body = await readJson(c);
		if (!body || typeof body.isAdmin !== "boolean") {
			return fail(c, 400, "isAdmin 必须是布尔值");
		}
		if (targetId === currentUserId && !body.isAdmin) {
			return fail(c, 400, "不能取消自己的管理员权限");
		}
		const user = await c.env.DB.prepare("SELECT id FROM users WHERE id = ?")
			.bind(targetId)
			.first();
		if (!user) return fail(c, 404, "用户不存在");

		await c.env.DB.prepare("UPDATE users SET is_admin = ? WHERE id = ?")
			.bind(body.isAdmin ? 1 : 0, targetId)
			.run();
		return c.json({ ok: true });
	});

	api.delete("/admin/users/:id", requireAdmin, async (c) => {
		const targetId = Number(c.req.param("id"));
		const currentUserId = c.get("userId");
		if (!Number.isInteger(targetId)) return fail(c, 400, "用户 ID 无效");
		if (targetId === currentUserId) return fail(c, 400, "不能删除当前管理员账号");

		const user = await c.env.DB.prepare("SELECT id FROM users WHERE id = ?")
			.bind(targetId)
			.first();
		if (!user) return fail(c, 404, "用户不存在");

		const { results: files } = await c.env.DB.prepare(
			"SELECT object_key FROM files WHERE user_id = ?",
		)
			.bind(targetId)
			.all();
		for (const file of files) {
			await c.env.FILES.delete(file.object_key);
		}
		await c.env.DB.prepare("DELETE FROM shares WHERE user_id = ?").bind(targetId).run();
		await c.env.DB.prepare("DELETE FROM files WHERE user_id = ?").bind(targetId).run();
		await c.env.DB.prepare("DELETE FROM users WHERE id = ?").bind(targetId).run();
		return c.json({ ok: true });
	});

	api.get("/admin/settings/registration", requireAdmin, async (c) => {
		const setting = await c.env.DB.prepare(
			"SELECT value FROM settings WHERE key = 'registration_enabled'",
		).first();
		return c.json({ registrationEnabled: setting?.value === "1" });
	});

	api.put("/admin/settings/registration", requireAdmin, async (c) => {
		const body = await readJson(c);
		if (!body || typeof body.enabled !== "boolean") {
			return fail(c, 400, "enabled 必须是布尔值");
		}
		await c.env.DB.prepare(
			"INSERT INTO settings (key, value) VALUES ('registration_enabled', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
		)
			.bind(body.enabled ? "1" : "0")
			.run();
		return c.json({ registrationEnabled: body.enabled });
	});
}
