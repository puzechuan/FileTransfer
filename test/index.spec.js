import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { hmacSha256Hex } from "../src/crypto.js";

let adminCookie;

const TEST_CODE = "246810";

function sessionCookie(response) {
	const raw = response.headers.get("set-cookie");
	if (!raw) throw new Error("响应缺少 set-cookie");
	return raw.split(";")[0];
}

// 测试环境不真正发信：直接按生产同样的 HMAC 规则写入一条验证码记录
async function issueCode(email, purpose = "register", code = TEST_CODE) {
	const now = Math.floor(Date.now() / 1000);
	await env.DB.prepare(
		"INSERT INTO email_codes (email, purpose, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
	)
		.bind(email, purpose, await hmacSha256Hex(env.SESSION_SECRET, `${purpose}:${email}:${code}`), now + 600, now)
		.run();
	return code;
}

async function register(username, email = `${username}@example.com`) {
	const code = await issueCode(email, "register");
	const response = await SELF.fetch("http://example.com/api/register", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			username,
			email,
			code,
			password: "correct-horse-battery",
		}),
	});
	expect(response.status).toBe(201);
	return { cookie: sessionCookie(response), body: await response.json() };
}

async function initializeAdmin(username, adminKey = env.TEST_ADMIN_KEY) {
	const response = await SELF.fetch("http://example.com/api/init", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			username,
			password: "admin-password-123",
			adminKey,
		}),
	});
	return { response, body: await response.json().catch(() => ({})) };
}

async function postJson(path, body, headers = {}) {
	const response = await SELF.fetch(`http://example.com${path}`, {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: JSON.stringify(body),
	});
	return { response, status: response.status, body: await response.json().catch(() => ({})) };
}

async function uploadFile(cookie, text, name = "hello.txt") {	const response = await SELF.fetch("http://example.com/api/upload", {
		method: "POST",
		headers: {
			cookie,
			"x-file-name": encodeURIComponent(name),
			"x-file-size": String(new TextEncoder().encode(text).length),
			"x-file-type": "text/plain",
		},
		body: text,
	});
	expect(response.status).toBe(201);
	return (await response.json()).file;
}

async function createShare(cookie, fileId, options) {
	const response = await SELF.fetch(`http://example.com/api/files/${fileId}/shares`, {
		method: "POST",
		headers: { cookie, "content-type": "application/json" },
		body: JSON.stringify(options),
	});
	expect(response.status).toBe(201);
	return (await response.json()).share;
}

describe("闪传系统 API", () => {
	it("未初始化管理员时页面跳转到 /init，静态资源正常放行", async () => {
		const index = await SELF.fetch("http://example.com/", { redirect: "manual" });
		expect(index.status).toBe(302);
		expect(index.headers.get("location")).toBe("http://example.com/init");

		const consolePage = await SELF.fetch("http://example.com/console", {
			redirect: "manual",
		});
		expect(consolePage.status).toBe(302);
		expect(consolePage.headers.get("location")).toBe("http://example.com/init");

		const initPage = await SELF.fetch("http://example.com/init");
		expect(initPage.status).toBe(200);
		expect(initPage.headers.get("content-type")).toContain("text/html");

		// 管理员未初始化时，登录/注册页也先引导到初始化页
		const loginBeforeInit = await SELF.fetch("http://example.com/login", {
			redirect: "manual",
		});
		expect(loginBeforeInit.status).toBe(302);
		expect(loginBeforeInit.headers.get("location")).toBe("http://example.com/init");

		// 分目录后的静态资源：html/、js/、css/，前端 API 模块仍在 api/
		const htmlFile = await SELF.fetch("http://example.com/html/init.html");
		expect(htmlFile.status).toBe(200);
		expect(htmlFile.headers.get("content-type")).toContain("text/html");

		const script = await SELF.fetch("http://example.com/js/app.js");
		expect(script.status).toBe(200);
		expect(script.headers.get("content-type")).toContain("text/javascript");

		const style = await SELF.fetch("http://example.com/css/styles.css");
		expect(style.status).toBe(200);
		expect(style.headers.get("content-type")).toContain("text/css");

		const module = await SELF.fetch("http://example.com/api/user-api.js");
		expect(module.status).toBe(200);
		expect(module.headers.get("content-type")).toContain("text/javascript");

		// 旧的扁平路径不再放行
		const legacy = await SELF.fetch("http://example.com/app.js");
		expect(legacy.status).toBe(404);

		const blocked = await SELF.fetch("http://example.com/secret.txt");
		expect(blocked.status).toBe(404);

		const privateApi = await SELF.fetch("http://example.com/api/secret.txt");
		expect(privateApi.status).toBe(401);
	});

	it("未登录时拒绝访问文件列表", async () => {
		const response = await SELF.fetch("http://example.com/api/files");
		expect(response.status).toBe(401);
	});

	it("注册登录后可上传文件，分享链接支持密码、登录要求与下载次数", async () => {
		const { cookie, body } = await register(`alice_${crypto.randomUUID().slice(0, 8)}`);
		expect(body.user.username).toMatch(/^alice_/);
		expect(body.user.is_admin).toBe(false);

		const file = await uploadFile(cookie, "hello from R2");
		expect(file.name).toBe("hello.txt");
		expect(file.size).toBe(13);

		const share = await createShare(cookie, file.id, {
			expiresIn: 3600,
			maxDownloads: 1,
			requireLogin: true,
			password: "share-pass",
		});
		expect(share.url).toContain(`/share/${share.token}`);
		expect(share.password_required).toBe(true);

		// 未登录不能读取需要登录的分享
		const anonymous = await SELF.fetch(`http://example.com/api/shares/${share.token}`);
		expect(anonymous.status).toBe(401);

		const info = await SELF.fetch(`http://example.com/api/shares/${share.token}`, {
			headers: { cookie },
		});
		expect(info.status).toBe(200);
		expect((await info.json()).file.name).toBe("hello.txt");

		// 密码错误不能下载
		const wrongPassword = await SELF.fetch(`http://example.com/api/shares/${share.token}/download`, {
			headers: { cookie, "x-share-password": "wrong" },
		});
		expect(wrongPassword.status).toBe(401);

		// 正确密码可以下载，内容完整
		const download = await SELF.fetch(`http://example.com/api/shares/${share.token}/download`, {
			headers: { cookie, "x-share-password": encodeURIComponent("share-pass") },
		});
		expect(download.status).toBe(200);
		expect(await download.text()).toBe("hello from R2");
		expect(download.headers.get("content-disposition")).toContain("hello.txt");

		// 超过下载次数后失效
		const exhausted = await SELF.fetch(`http://example.com/api/shares/${share.token}/download`, {
			headers: { cookie, "x-share-password": encodeURIComponent("share-pass") },
		});
		expect(exhausted.status).toBe(410);
	});

	it("匿名分享可凭链接下载，删除文件后链接失效", async () => {
		const { cookie } = await register(`bob_${crypto.randomUUID().slice(0, 8)}`);
		const file = await uploadFile(cookie, "public content", "public.txt");
		const share = await createShare(cookie, file.id, {
			expiresIn: 0,
			maxDownloads: 0,
			requireLogin: false,
		});

		const info = await SELF.fetch(`http://example.com/api/shares/${share.token}`);
		expect(info.status).toBe(200);
		expect((await info.json()).share.password_required).toBe(false);

		const download = await SELF.fetch(`http://example.com/api/shares/${share.token}/download`);
		expect(download.status).toBe(200);
		expect(await download.text()).toBe("public content");

		const deleted = await SELF.fetch(`http://example.com/api/files/${file.id}`, {
			method: "DELETE",
			headers: { cookie },
		});
		expect(deleted.status).toBe(200);

		const afterDelete = await SELF.fetch(`http://example.com/api/shares/${share.token}/download`);
		expect(afterDelete.status).toBe(410);
	});

	it("初始化管理员需要正确密钥且只能初始化一次", async () => {
		const wrong = await initializeAdmin(
			`badadmin_${crypto.randomUUID().slice(0, 8)}`,
			"wrong-key",
		);
		expect(wrong.response.status).toBe(403);

		const created = await initializeAdmin(`admin_${crypto.randomUUID().slice(0, 8)}`);
		expect(created.response.status).toBe(201);
		expect(created.body.user.is_admin).toBe(true);
		adminCookie = sessionCookie(created.response);

		const initPageAfter = await SELF.fetch("http://example.com/init", {
			redirect: "manual",
		});
		expect(initPageAfter.status).toBe(302);
		expect(initPageAfter.headers.get("location")).toBe("http://example.com/");

		// 管理员就绪后，首页和控制台正常返回页面
		const home = await SELF.fetch("http://example.com/");
		expect(home.status).toBe(200);
		expect(home.headers.get("content-type")).toContain("text/html");

		const consoleAfter = await SELF.fetch("http://example.com/console");
		expect(consoleAfter.status).toBe(200);

		// 登录页与注册页是独立页面
		const loginPage = await SELF.fetch("http://example.com/login");
		expect(loginPage.status).toBe(200);
		expect(loginPage.headers.get("content-type")).toContain("text/html");

		const registerPage = await SELF.fetch("http://example.com/register");
		expect(registerPage.status).toBe(200);
		expect(registerPage.headers.get("content-type")).toContain("text/html");

		// 找回密码也是独立页面
		const forgotPage = await SELF.fetch("http://example.com/forgot");
		expect(forgotPage.status).toBe(200);
		expect(forgotPage.headers.get("content-type")).toContain("text/html");

		// 已登录用户访问登录页直接回首页
		const loginWhenSignedIn = await SELF.fetch("http://example.com/login", {
			headers: { cookie: adminCookie },
			redirect: "manual",
		});
		expect(loginWhenSignedIn.status).toBe(302);
		expect(loginWhenSignedIn.headers.get("location")).toBe("http://example.com/");

		const again = await initializeAdmin(`admin2_${crypto.randomUUID().slice(0, 8)}`);
		expect(again.response.status).toBe(409);
	});

	it("分享页独立为 /share/<token>", async () => {
		const { cookie } = await register(`share_${crypto.randomUUID().slice(0, 8)}`);
		const file = await uploadFile(cookie, "share page content");
		const share = await createShare(cookie, file.id, {
			expiresIn: 3600,
			maxDownloads: 5,
			requireLogin: false,
		});

		const page = await SELF.fetch(`http://example.com/share/${share.token}`);
		expect(page.status).toBe(200);
		expect(page.headers.get("content-type")).toContain("text/html");
		expect(await page.text()).toContain("/js/share.js");

		// 不带 token 的 /share 也能打开页面，由前端提示链接不完整
		const noToken = await SELF.fetch("http://example.com/share");
		expect(noToken.status).toBe(200);
		expect(noToken.headers.get("content-type")).toContain("text/html");

		// 页面本身公开可访问，不需要登录
		const anonymousPage = await SELF.fetch(
			`http://example.com/share/${share.token}`,
		);
		expect(anonymousPage.status).toBe(200);
	});

	it("用户可以修改自己的密码", async () => {
		const { cookie, body } = await register(`charlie_${crypto.randomUUID().slice(0, 8)}`);
		const changed = await SELF.fetch("http://example.com/api/me/password", {
			method: "POST",
			headers: { cookie, "content-type": "application/json" },
			body: JSON.stringify({
				currentPassword: "correct-horse-battery",
				newPassword: "new-password-123",
			}),
		});
		expect(changed.status).toBe(200);

		const oldLogin = await SELF.fetch("http://example.com/api/login", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				username: body.user.username,
				password: "correct-horse-battery",
			}),
		});
		expect(oldLogin.status).toBe(401);

		const newLogin = await SELF.fetch("http://example.com/api/login", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				username: body.user.username,
				password: "new-password-123",
			}),
		});
		expect(newLogin.status).toBe(200);
	});

	it("管理员可以管理用户、角色和注册开关", async () => {
		expect(adminCookie).toBeTruthy();

		const usersResponse = await SELF.fetch("http://example.com/api/admin/users", {
			headers: { cookie: adminCookie },
		});
		expect(usersResponse.status).toBe(200);
		const { users } = await usersResponse.json();
		expect(users.some((user) => user.is_admin)).toBe(true);

		const normal = await register(`dave_${crypto.randomUUID().slice(0, 8)}`);
		expect(normal.body.user.is_admin).toBe(false);
		const forbidden = await SELF.fetch("http://example.com/api/admin/users", {
			headers: { cookie: normal.cookie },
		});
		expect(forbidden.status).toBe(403);

		const off = await SELF.fetch("http://example.com/api/admin/settings/registration", {
			method: "PUT",
			headers: { cookie: adminCookie, "content-type": "application/json" },
			body: JSON.stringify({ enabled: false }),
		});
		expect(off.status).toBe(200);
		const blockedRegister = await SELF.fetch("http://example.com/api/register", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				username: `blocked_${crypto.randomUUID().slice(0, 8)}`,
				email: `blocked_${crypto.randomUUID().slice(0, 8)}@example.com`,
				code: TEST_CODE,
				password: "correct-horse-battery",
			}),
		});
		expect(blockedRegister.status).toBe(403);

		const on = await SELF.fetch("http://example.com/api/admin/settings/registration", {
			method: "PUT",
			headers: { cookie: adminCookie, "content-type": "application/json" },
			body: JSON.stringify({ enabled: true }),
		});
		expect(on.status).toBe(200);

		const promoted = await SELF.fetch(`http://example.com/api/admin/users/${normal.body.user.id}`, {
			method: "PATCH",
			headers: { cookie: adminCookie, "content-type": "application/json" },
			body: JSON.stringify({ isAdmin: true }),
		});
		expect(promoted.status).toBe(200);
	});

	it("邮箱验证码用于注册，忘记密码可用邮箱重置", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const username = `mail_${suffix}`;
		const email = `${username}@example.com`;

		// 邮箱格式校验
		const badEmail = await postJson("/api/email-code", {
			email: "not-an-email",
			purpose: "register",
		});
		expect(badEmail.status).toBe(400);

		// 非法 purpose
		const badPurpose = await postJson("/api/email-code", {
			email,
			purpose: "whatever",
		});
		expect(badPurpose.status).toBe(400);

		// 测试环境的 KV 中没有发信凭证，发信环节失败并回滚验证码记录
		const noCredentials = await postJson("/api/email-code", {
			email,
			purpose: "register",
		});
		expect(noCredentials.status).toBe(503);
		const leftover = await env.DB.prepare(
			"SELECT COUNT(*) AS count FROM email_codes WHERE email = ?",
		)
			.bind(email)
			.first();
		expect(leftover.count).toBe(0);

		// 验证码错误不能注册
		await issueCode(email, "register");
		const wrongCode = await postJson("/api/register", {
			username,
			email,
			code: "000000",
			password: "correct-horse-battery",
		});
		expect(wrongCode.status).toBe(400);

		// 正确验证码可以注册，账号带邮箱
		const created = await postJson("/api/register", {
			username,
			email,
			code: TEST_CODE,
			password: "correct-horse-battery",
		});
		expect(created.status).toBe(201);
		expect(created.body.user.email).toBe(email);

		// 验证码与邮箱绑定：换成别的邮箱使用同一验证码无效
		const reused = await postJson("/api/register", {
			username: `${username}_x`,
			email: `${username}_x@example.com`,
			code: TEST_CODE,
			password: "correct-horse-battery",
		});
		expect(reused.status).toBe(400);

		// 已注册邮箱不能再申请注册验证码
		const duplicate = await postJson("/api/email-code", { email, purpose: "register" });
		expect(duplicate.status).toBe(409);

		// 可以直接用邮箱登录
		const emailLogin = await postJson("/api/login", {
			username: email,
			password: "correct-horse-battery",
		});
		expect(emailLogin.status).toBe(200);
		expect(sessionCookie(emailLogin.response)).toContain("ft_session=");

		// 未注册邮箱申请找回验证码：返回成功但不发信
		const unknownEmail = await postJson("/api/email-code", {
			email: `none_${suffix}@example.com`,
			purpose: "reset",
		});
		expect(unknownEmail.status).toBe(200);

		// 找回密码：错误验证码失败，正确验证码重置成功
		await issueCode(email, "reset");
		const wrongReset = await postJson("/api/password/reset", {
			email,
			code: "111111",
			password: "reset-password-456",
		});
		expect(wrongReset.status).toBe(400);

		const reset = await postJson("/api/password/reset", {
			email,
			code: TEST_CODE,
			password: "reset-password-456",
		});
		expect(reset.status).toBe(200);
		expect(reset.body.user.username).toBe(username);

		// 旧密码失效，新密码可用
		const oldPassword = await postJson("/api/login", {
			username,
			password: "correct-horse-battery",
		});
		expect(oldPassword.status).toBe(401);
		const newPassword = await postJson("/api/login", {
			username,
			password: "reset-password-456",
		});
		expect(newPassword.status).toBe(200);
	});
});

describe("config", () => {
	it("exposes the configured upload limit for the frontend", async () => {
		const response = await SELF.fetch("http://example.com/api/config");
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.max_upload_bytes).toBe(100 * 1024 * 1024);
		expect(body.max_upload_label).toBe("100 MB");
	});
});

describe("owner download", () => {
	it("所有者可直接下载原件，其他用户与未登录用户被拒", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const owner = await register(`owner_${suffix}`);
		const file = await uploadFile(owner.cookie, "owner-download-content", "owner.txt");

		const own = await SELF.fetch(
			`http://example.com/api/files/${file.id}/download`,
			{ headers: { cookie: owner.cookie } },
		);
		expect(own.status).toBe(200);
		expect(own.headers.get("content-disposition")).toContain("attachment");
		expect(await own.text()).toBe("owner-download-content");

		// 所有者下载不产生分享次数记录
		const list = await SELF.fetch("http://example.com/api/files", {
			headers: { cookie: owner.cookie },
		});
		expect((await list.json()).files[0].shares).toHaveLength(0);

		const other = await register(`other_${suffix}`);
		const denied = await SELF.fetch(
			`http://example.com/api/files/${file.id}/download`,
			{ headers: { cookie: other.cookie } },
		);
		expect(denied.status).toBe(404);

		const anonymous = await SELF.fetch(
			`http://example.com/api/files/${file.id}/download`,
		);
		expect(anonymous.status).toBe(401);
	});
});

describe("closed registration", () => {
	async function setRegistration(enabled) {
		const response = await SELF.fetch(
			"http://example.com/api/admin/settings/registration",
			{
				method: "PUT",
				headers: { cookie: adminCookie, "content-type": "application/json" },
				body: JSON.stringify({ enabled }),
			},
		);
		expect(response.status).toBe(200);
	}

	it("关闭注册后注册页不可访问，登录页得到关闭提示", async () => {
		expect(adminCookie).toBeTruthy();
		await setRegistration(false);

		// /register 与 /register.html 都重定向回登录页，并带上提示标记
		for (const path of ["/register", "/register.html"]) {
			const page = await SELF.fetch(`http://example.com${path}`, {
				redirect: "manual",
			});
			expect(page.status).toBe(302);
			expect(page.headers.get("location")).toBe(
				"http://example.com/login?register=closed",
			);
		}

		const config = await (
			await SELF.fetch("http://example.com/api/config")
		).json();
		expect(config.registration_enabled).toBe(false);

		// 注册关闭时也不允许发注册验证码
		const codeResponse = await SELF.fetch("http://example.com/api/email-code", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ email: "closed@example.com", purpose: "register" }),
		});
		expect(codeResponse.status).toBe(403);
		expect((await codeResponse.json()).error).toContain("关闭");

		// 重新开启后注册页恢复可访问
		await setRegistration(true);
		const reopened = await SELF.fetch("http://example.com/register");
		expect(reopened.status).toBe(200);
		const reopenedConfig = await (
			await SELF.fetch("http://example.com/api/config")
		).json();
		expect(reopenedConfig.registration_enabled).toBe(true);
	});
});
