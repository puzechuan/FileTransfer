// 分享访问页：读取分享信息、校验密码/登录、下载文件

import { getShareInfo, downloadSharedFile } from "../api/share-api.js";
import { getMe } from "../api/user-api.js";
import { mountUserMenu } from "./user-menu.js";

const $ = (selector) => document.querySelector(selector);

const state = { token: null, shareInfo: null, user: null };

function escapeHtml(value) {
	return String(value ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function formatSize(bytes) {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
	return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatRemaining(timestamp) {
	if (!timestamp) return "永不过期";
	const diff = timestamp * 1000 - Date.now();
	if (diff <= 0) return "已过期";
	const hours = Math.floor(diff / 3600000);
	if (hours < 1) return `${Math.ceil(diff / 60000)} 分钟后过期`;
	if (hours < 24) return `${hours} 小时后过期`;
	return `${Math.floor(hours / 24)} 天后过期`;
}

let toastTimer;
function toast(message, type = "info") {
	const el = $("#toast");
	el.textContent = message;
	el.className = `toast ${type}`;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => el.classList.add("hidden"), 3000);
}

// 从 /share/<token> 里取 token
function readToken() {
	const match = location.pathname.match(/^\/share\/([A-Za-z0-9_-]+)\/?$/);
	return match ? match[1] : null;
}

function loginUrl() {
	const next = `/share/${state.token}`;
	return `/login?next=${encodeURIComponent(next)}`;
}

async function loadUser() {
	try {
		state.user = (await getMe()).user;
	} catch {
		state.user = null;
	}
	const el = $("#account");
	if (state.user) {
		mountUserMenu(el, state.user, {
			items: [
				{ label: "控制台", href: "/console" },
				{ label: "返回首页", href: "/" },
			],
		});
	} else {
		el.innerHTML = `<a class="btn ghost" href="${loginUrl()}">登录</a>`;
	}
}

async function loadShare() {
	const card = $("#shareCard");
	state.token = readToken();
	if (!state.token) {
		card.innerHTML = `
			<div class="share-icon">!</div>
			<h1>链接不完整</h1>
			<p class="share-error">这个分享地址缺少链接标识，请向分享者重新索取。</p>
			<a class="btn" href="/">返回首页</a>
		`;
		return;
	}

	try {
		state.shareInfo = await getShareInfo(state.token);
		renderShare();
	} catch (error) {
		if (error.status === 401) {
			card.innerHTML = `
				<div class="share-icon">⇩</div>
				<h1>需要登录</h1>
				<p class="share-error">这个分享链接要求登录后才能下载。</p>
				<a class="btn primary" href="${loginUrl()}">登录后继续</a>
				<a class="btn ghost share-back" href="/">返回首页</a>
			`;
			return;
		}
		card.innerHTML = `
			<div class="share-icon">!</div>
			<h1>无法访问</h1>
			<p class="share-error">${escapeHtml(error.message)}</p>
			<a class="btn" href="/">返回首页</a>
		`;
	}
}

function renderShare() {
	const { file, share } = state.shareInfo;
	const remaining = share.max_downloads ? share.max_downloads - share.downloads : null;
	$("#shareCard").innerHTML = `
		<div class="share-icon">⇩</div>
		<h1>${escapeHtml(file.name)}</h1>
		<p class="muted">${formatSize(file.size)} · ${escapeHtml(file.mime)}</p>
		<div class="share-facts">
			<span>${share.expires_at ? formatRemaining(share.expires_at) : "永不过期"}</span>
			<span>${remaining === null ? "下载次数不限" : `剩余 ${Math.max(remaining, 0)} 次下载`}</span>
			<span>${share.require_login ? "需登录" : "可匿名下载"}</span>
		</div>
		${share.password_required ? `
			<label class="share-password">
				<span>访问密码</span>
				<input id="downloadPassword" type="password" placeholder="请输入分享密码" />
			</label>` : ""}
		<button type="button" id="downloadBtn" class="btn primary block">下载文件</button>
		<div id="downloadProgress" class="progress-wrap hidden">
			<div class="progress"><div id="downloadBar" class="progress-bar"></div></div>
			<span id="downloadText" class="muted">下载中…</span>
		</div>
		<p class="fine-print"><a class="link" href="/">也去闪传传个文件</a></p>
	`;
}

async function downloadFile() {
	const button = $("#downloadBtn");
	const progressWrap = $("#downloadProgress");
	const bar = $("#downloadBar");
	const text = $("#downloadText");

	button.disabled = true;
	button.textContent = "准备下载…";
	progressWrap.classList.remove("hidden");
	bar.style.width = "0%";
	text.textContent = "正在连接…";

	try {
		const password = $("#downloadPassword")?.value ?? "";
		const { blob } = await downloadSharedFile(state.token, password, {
			onProgress: (fraction, loaded, total) => {
				if (fraction === null || !total) {
					// 服务端没给长度时只能显示已下载量
					text.textContent = `已下载 ${formatSize(loaded)}`;
					return;
				}
				const percent = Math.min(Math.round(fraction * 100), 100);
				bar.style.width = `${percent}%`;
				text.textContent = `下载中… ${percent}% · ${formatSize(loaded)} / ${formatSize(total)}`;
			},
		});

		bar.style.width = "100%";
		text.textContent = `已下载 ${formatSize(blob.size)}，正在保存…`;

		const url = URL.createObjectURL(blob);
		const link = document.createElement("a");
		link.href = url;
		link.download = state.shareInfo.file.name;
		document.body.appendChild(link);
		link.click();
		link.remove();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
		toast("下载已开始", "success");
	} catch (error) {
		progressWrap.classList.add("hidden");
		bar.style.width = "0%";
		if (error.status === 401) {
			// 登录状态失效或链接要求登录：带上当前分享地址去登录
			location.href = loginUrl();
			return;
		}
		toast(error.message, "error");
	} finally {
		button.disabled = false;
		button.textContent = "下载文件";
	}
}

document.addEventListener("click", (event) => {
	if (event.target.closest("#downloadBtn")) downloadFile();
});

loadUser();
loadShare();
