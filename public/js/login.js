import { getConfig } from "../api/config-api.js";
import { getMe, login } from "../api/user-api.js";
import { nextTarget, showNotice, toast } from "./auth-common.js";

const $ = (selector) => document.querySelector(selector);

// 管理员关闭注册：登录页给出提示，并撤掉注册入口
function showRegistrationClosed() {
	showNotice("系统管理员已经关闭用户注册");
	const alt = $("#authAlt");
	if (alt) alt.textContent = "注册暂未开放，请联系管理员";
}

// 从注册页被弹回来时立刻可见，其余情况以服务端配置为准
if (new URLSearchParams(location.search).get("register") === "closed") {
	showRegistrationClosed();
}

getConfig()
	.then((config) => {
		if (config.registration_enabled === false) showRegistrationClosed();
	})
	.catch(() => {
		/* 取不到配置时不影响正常登录 */
	});

// 已经登录的用户不需要停留在登录页
(async () => {
	try {
		await getMe();
		location.replace(nextTarget());
	} catch {
		/* 未登录，停留在当前页 */
	}
})();

$("#loginForm").addEventListener("submit", async (event) => {
	event.preventDefault();
	const button = $("#loginSubmit");
	$("#authNotice").classList.add("hidden");
	button.disabled = true;
	try {
		await login({
			username: $("#username").value.trim(),
			password: $("#password").value,
		});
		location.replace(nextTarget());
	} catch (error) {
		showNotice(error.message);
		toast(error.message, "error");
		button.disabled = false;
	}
});
