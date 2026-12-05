// 登录/注册页共用的小工具：提示、跳转目标、错误展示

const $ = (selector) => document.querySelector(selector);

let toastTimer;
export function toast(message, type = "info") {
	const el = $("#toast");
	if (!el) return;
	el.textContent = message;
	el.className = `toast ${type}`;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => el.classList.add("hidden"), 3000);
}

// 只接受站内相对路径，避免登录后被带到外部地址
export function nextTarget() {
	const raw = new URLSearchParams(location.search).get("next");
	if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/";
	return raw;
}

export function showNotice(message) {
	const el = $("#authNotice");
	if (!el) return;
	el.textContent = message;
	el.classList.remove("hidden");
}
