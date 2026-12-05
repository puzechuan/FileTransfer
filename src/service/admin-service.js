// 管理员服务：用户管理、角色管理、注册开关

import { fail, publicUser, readJson } from "../honoApp/http.js";
import { requireAdmin } from "../honoApp/security.js";

export function registerAdminService(api) {
	api.get("/admin/users", requireAdmin, async (c) => {
		const { results } = await c.env.DB.prepare(
			"SELECT u.id, u.username, u.created_at, u.is_admin, (SELECT COUNT(*) FROM files f WHERE f.user_id = u.id) AS file_count, (SELECT COUNT(*) FROM shares s WHERE s.user_id = u.id AND s.revoked_at IS NULL) AS share_count FROM users u ORDER BY u.id",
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
