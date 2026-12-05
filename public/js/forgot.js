import { getMe, resetPassword, sendEmailCode } from "../api/user-api.js";
import { nextTarget, showNotice, startCountdown, toast, validEmail } from "./auth-common.js";

const $ = (selector) => document.querySelector(selector);

// 已登录用户不需要停留在找回密码页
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
		await sendEmailCode({ email, purpose: "reset" });
		$("#authNotice").classList.add("hidden");
		toast("如果邮箱已注册，验证码已发出", "success");
		startCountdown(button, 60);
		$("#code").focus();
	} catch (error) {
		toast(error.message, "error");
		showNotice(error.message);
		startCountdown(button, error.status === 429 ? 60 : 0);
	}
});

$("#forgotForm").addEventListener("submit", async (event) => {
	event.preventDefault();
	const button = $("#resetSubmit");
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
		showNotice("两次输入的新密码不一致");
		toast("两次输入的新密码不一致", "error");
		return;
	}

	button.disabled = true;
	try {
		await resetPassword({ email, code, password });
		location.replace(nextTarget());
	} catch (error) {
		showNotice(error.message);
		toast(error.message, "error");
		button.disabled = false;
	}
});
