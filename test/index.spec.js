import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

let adminCookie;

function sessionCookie(response) {
	const raw = response.headers.get("set-cookie");
	if (!raw) throw new Error("响应缺少 set-cookie");
	return raw.split(";")[0];
}

async function register(username) {
	const response = await SELF.fetch("http://example.com/api/register", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			username,
			password: "correct-horse-battery",
			inviteCode: "file-transfer-dev",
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

async function uploadFile(cookie, text, name = "hello.txt") {
	const response = await SELF.fetch("http://example.com/api/upload", {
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
		expect(share.url).toContain(`/#/s/${share.token}`);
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
				password: "correct-horse-battery",
				inviteCode: "file-transfer-dev",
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
});
