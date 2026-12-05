import { getMe, register } from "../api/user-api.js";
import { nextTarget, showNotice, toast } from "./auth-common.js";

const $ = (selector) => document.querySelector(selector);

// 已经登录的用户不需要停留在注册页
(async () => {
	try {
		await getMe();
		location.replace(nextTarget());
	} catch {
		/* 未登录，停留在当前页 */
	}
})();

$("#registerForm").addEventListener("submit", async (event) => {
	event.preventDefault();
	const button = $("#registerSubmit");
	$("#authNotice").classList.add("hidden");

	const password = $("#password").value;
	if (password !== $("#confirmPassword").value) {
		showNotice("两次输入的密码不一致");
		toast("两次输入的密码不一致", "error");
		return;
	}

	button.disabled = true;
	try {
		await register({
			username: $("#username").value.trim(),
			password,
			inviteCode: $("#inviteCode").value.trim(),
		});
		location.replace(nextTarget());
	} catch (error) {
		showNotice(error.message);
		toast(error.message, "error");
		button.disabled = false;
	}
});
