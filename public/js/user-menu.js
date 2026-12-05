// 顶栏账户菜单：圆形用户图标 + 下拉菜单（控制台 / 退出登录）

import { logout } from "../api/user-api.js";

function escapeHtml(value) {
	return String(value ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

/**
 * 在容器里渲染账户菜单。
 * @param {HTMLElement} container 顶栏右侧容器（.account）
 * @param {{username:string,email?:string|null,is_admin?:boolean}} user
 * @param {{items?:{label:string,href:string}[], redirect?:string}} options
 */
export function mountUserMenu(container, user, options = {}) {
	const items = options.items ?? [];
	const redirect = options.redirect ?? "/login";
	const subtitle = user.email || (user.is_admin ? "管理员" : "已登录");

	container.innerHTML = `
		<button type="button" class="avatar-btn" id="userMenuBtn" aria-haspopup="menu" aria-expanded="false" aria-label="账户菜单" title="${escapeHtml(user.username)}">
			<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
				<circle cx="12" cy="8" r="3.6" />
				<path d="M4.8 20c.9-3.7 3.7-5.7 7.2-5.7s6.3 2 7.2 5.7" />
			</svg>
		</button>
		<div class="user-menu hidden" id="userMenu" role="menu" aria-labelledby="userMenuBtn">
			<div class="user-menu-head">
				<strong>${escapeHtml(user.username)}</strong>
				<span>${escapeHtml(subtitle)}</span>
			</div>
			${items
				.map(
					(item) =>
						`<a class="user-menu-item" href="${escapeHtml(item.href)}" role="menuitem">${escapeHtml(item.label)}</a>`,
				)
				.join("")}
			<button type="button" class="user-menu-item" id="userLogoutBtn" role="menuitem">退出登录</button>
		</div>
	`;

	const button = container.querySelector("#userMenuBtn");
	const menu = container.querySelector("#userMenu");
	const logoutButton = container.querySelector("#userLogoutBtn");

	function setOpen(open) {
		menu.classList.toggle("hidden", !open);
		button.setAttribute("aria-expanded", open ? "true" : "false");
	}

	button.addEventListener("click", (event) => {
		event.stopPropagation();
		setOpen(menu.classList.contains("hidden"));
	});

	menu.addEventListener("click", (event) => {
		if (event.target.closest("a")) setOpen(false);
		event.stopPropagation();
	});

	document.addEventListener("click", (event) => {
		if (!container.contains(event.target)) setOpen(false);
	});

	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape") setOpen(false);
	});

	logoutButton.addEventListener("click", async () => {
		logoutButton.disabled = true;
		try {
			await logout();
		} catch {
			/* 即便请求失败也回到登录页 */
		}
		location.replace(redirect);
	});
}
