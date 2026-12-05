import { getMe, login } from "../api/user-api.js";
import { nextTarget, showNotice, toast } from "./auth-common.js";

const $ = (selector) => document.querySelector(selector);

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
