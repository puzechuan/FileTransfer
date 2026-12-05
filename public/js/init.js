import { initializeAdmin } from "../api/admin-api.js";

const $ = (selector) => document.querySelector(selector);

let toastTimer;
function toast(message, type = "info") {
	const el = $("#toast");
	el.textContent = message;
	el.className = `toast ${type}`;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => el.classList.add("hidden"), 3000);
}

$("#initForm").addEventListener("submit", async (event) => {
	event.preventDefault();
	const password = $("#password").value;
	const confirmPassword = $("#confirmPassword").value;
	if (password !== confirmPassword) {
		toast("两次输入的密码不一致", "error");
		return;
	}

	const button = $("#initSubmit");
	button.disabled = true;
	try {
		await initializeAdmin({
			username: $("#username").value.trim(),
			password,
			adminKey: $("#adminKey").value,
		});
		$("#initForm").classList.add("hidden");
		$("#initNotice").classList.add("hidden");
		$("#successPanel").classList.remove("hidden");
		toast("管理员账号创建成功", "success");
	} catch (error) {
		$("#initNotice").textContent = error.message;
		$("#initNotice").classList.remove("hidden");
		toast(error.message, "error");
	} finally {
		button.disabled = false;
	}
});
