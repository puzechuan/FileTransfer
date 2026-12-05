import { getMe, register, sendEmailCode } from "../api/user-api.js";
import { nextTarget, showNotice, startCountdown, toast, validEmail } from "./auth-common.js";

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

$("#sendCode").addEventListener("click", async () => {
	const button = $("#sendCode");
	const email = $("#email").value.trim();
	if (!validEmail(email)) {
		showNotice("请先填写正确的邮箱地址");
		toast("请先填写正确的邮箱地址", "error");
		$("#email").focus();
		return;
	}

	button.disabled = true;
	try {
		await sendEmailCode({ email, purpose: "register" });
		$("#authNotice").classList.add("hidden");
		toast("验证码已发送，请查看邮箱", "success");
		startCountdown(button, 60);
		$("#code").focus();
	} catch (error) {
		toast(error.message, "error");
		showNotice(error.message);
		startCountdown(button, error.status === 429 ? 60 : 0);
	}
});

$("#registerForm").addEventListener("submit", async (event) => {
	event.preventDefault();
	const button = $("#registerSubmit");
	$("#authNotice").classList.add("hidden");

	const email = $("#email").value.trim();
	const code = $("#code").value.trim();
	const password = $("#password").value;

	if (!validEmail(email)) {
		showNotice("邮箱格式不正确");
		toast("邮箱格式不正确", "error");
		return;
	}
	if (!/^\d{6}$/.test(code)) {
		showNotice("请填写 6 位邮箱验证码");
		toast("请填写 6 位邮箱验证码", "error");
		return;
	}
	if (password !== $("#confirmPassword").value) {
		showNotice("两次输入的密码不一致");
		toast("两次输入的密码不一致", "error");
		return;
	}

	button.disabled = true;
	try {
		await register({
			username: $("#username").value.trim(),
			email,
			code,
			password,
		});
		location.replace(nextTarget());
	} catch (error) {
		showNotice(error.message);
		toast(error.message, "error");
		button.disabled = false;
	}
});
