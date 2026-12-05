import { getMe } from "../api/user-api.js";
import { getConfig } from "../api/config-api.js";
import { mountUserMenu } from "./user-menu.js";
import { listFiles, deleteFile, uploadFile as uploadFileRequest } from "../api/file-api.js";
import {
	createShare,
	getShareInfo,
	revokeShare,
	downloadSharedFile as downloadSharedBlob,
} from "../api/share-api.js";

const $ = (selector) => document.querySelector(selector);

const state = {
	user: null,
	files: [],
	token: null,
	shareInfo: null,
	uploadFile: null,
	// 服务端配置的单文件上限，拿到 /api/config 后覆盖
	maxUploadBytes: 100 * 1024 * 1024,
	maxUploadLabel: "100 MB",
};

// 登录页/注册页是独立页面，这里只负责把未登录用户送过去
function loginUrl(next = location.pathname + location.hash) {
	return `/login?next=${encodeURIComponent(next)}`;
}

function goLogin(next) {
	location.replace(loginUrl(next));
}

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

function formatTime(timestamp) {
	if (!timestamp) return "不限";
	return new Date(timestamp * 1000).toLocaleString("zh-CN", {
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
	});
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

async function copyText(text) {
	if (!text) return;
	try {
		await navigator.clipboard.writeText(text);
	} catch {
		const input = document.createElement("textarea");
		input.value = text;
		input.style.position = "fixed";
		input.style.opacity = "0";
		document.body.appendChild(input);
		input.select();
		document.execCommand("copy");
		input.remove();
	}
}

function renderAccount() {
	const el = $("#account");
	if (state.user) {
		mountUserMenu(el, state.user, {
			items: [{ label: "控制台", href: "/console" }],
		});
	} else {
		el.innerHTML = `<a class="btn ghost" href="/login">登录</a>`;
	}
}

function showOnly(id) {
	["appView", "shareView"].forEach((name) => {
		$("#" + name).classList.toggle("hidden", name !== id);
	});
}

async function showAppView() {
	showOnly("appView");
	await loadFiles();
}

async function route() {
	const match = location.hash.match(/^#\/s\/([A-Za-z0-9_-]+)$/);
	if (match) {
		state.token = match[1];
		await showShareView();
		return;
	}
	state.token = null;
	state.shareInfo = null;
	if (state.user) await showAppView();
	else goLogin();
}

async function loadFiles() {
	try {
		const data = await listFiles();
		state.files = data.files;
		renderFiles();
	} catch (error) {
		if (error.status === 401) {
			state.user = null;
			renderAccount();
			goLogin();
		} else {
			toast(error.message, "error");
		}
	}
}

function renderFiles() {
	const list = $("#fileList");
	if (!state.files.length) {
		list.innerHTML = `<div class="empty">还没有文件。选择或拖入一个文件开始闪传吧。</div>`;
		return;
	}
	list.innerHTML = state.files
		.map((file) => {
			const shares = file.shares
				.map((share) => {
					const dead = share.expired || share.exhausted;
					return `
						<div class="share-row">
							<code title="${escapeHtml(share.url)}">${escapeHtml(share.token)}</code>
							<span class="share-state ${dead ? "dead" : ""}">${dead ? "已失效" : formatRemaining(share.expires_at)}</span>
							<span class="muted">${share.downloads}${share.max_downloads ? `/${share.max_downloads}` : ""} 次</span>
							<button type="button" class="btn" data-copy-value="${escapeHtml(share.url)}">复制</button>
							<button type="button" class="btn" data-open-share="${escapeHtml(share.url)}" ${dead ? "disabled" : ""}>跳转</button>
							<button type="button" class="btn danger" data-revoke="${escapeHtml(share.token)}">停用</button>
						</div>`;
				})
				.join("");
			return `
				<div class="file-item">
					<div class="file-head">
						<div>
							<div class="file-name">${escapeHtml(file.name)}</div>
							<div class="file-meta">${formatSize(file.size)} · ${formatTime(file.created_at)} 上传</div>
						</div>
						<div class="file-actions">
							<button type="button" class="btn danger" data-delete="${escapeHtml(file.id)}">删除</button>
						</div>
					</div>
					${shares ? `<div class="share-list">${shares}</div>` : `<div class="share-list"><span class="muted small">暂无分享链接</span></div>`}
				</div>`;
		})
		.join("");
}

function setSelectedFile(file) {
	state.uploadFile = file;
	$("#selectedFile").textContent = file
		? `${file.name} · ${formatSize(file.size)}`
		: "尚未选择文件";
	$("#uploadBtn").disabled = !file;
	$("#resultCard").classList.add("hidden");
}

async function uploadSelectedFile() {
	const file = state.uploadFile;
	if (!file) return;
	if (file.size > state.maxUploadBytes) {
		toast(`文件不能超过 ${state.maxUploadLabel}`, "error");
		return;
	}
	const button = $("#uploadBtn");
	button.disabled = true;
	$("#progressWrap").classList.remove("hidden");
	$("#progressBar").style.width = "0%";
	$("#progressText").textContent = "上传中… 0%";

	try {
		const data = await uploadFileRequest(file, {
			onProgress: (fraction) => {
				const percent = Math.round(fraction * 100);
				$("#progressBar").style.width = `${percent}%`;
				$("#progressText").textContent = `上传中… ${percent}%`;
			},
		});

		$("#progressBar").style.width = "100%";
		$("#progressText").textContent = "生成分享链接…";

		const shareData = await createShare(data.file.id, {
			expiresIn: Number($("#expiresIn").value),
			maxDownloads: Number($("#maxDownloads").value),
			requireLogin: $("#requireLogin").checked,
			password: $("#sharePassword").value,
		});

		$("#shareUrl").value = shareData.share.url;
		const hints = [];
		hints.push(
			shareData.share.expires_at
				? formatRemaining(shareData.share.expires_at)
				: "永不过期",
		);
		hints.push(
			shareData.share.max_downloads
				? `最多下载 ${shareData.share.max_downloads} 次`
				: "下载次数不限",
		);
		hints.push(shareData.share.require_login ? "需登录后下载" : "可匿名下载");
		if (shareData.share.password_required) hints.push("需访问密码");
		$("#resultHint").textContent = hints.join(" · ");
		$("#resultCard").classList.remove("hidden");
		$("#sharePassword").value = "";
		setSelectedFile(null);
		$("#fileInput").value = "";
		await loadFiles();
		toast("上传成功，链接已生成", "success");
	} catch (error) {
		toast(error.message, "error");
	} finally {
		button.disabled = false;
		$("#progressWrap").classList.add("hidden");
	}
}

async function showShareView() {
	if (!state.token) return;
	showOnly("shareView");
	const card = $("#shareCard");
	card.innerHTML = `<div class="muted">正在读取分享信息…</div>`;
	try {
		state.shareInfo = await getShareInfo(state.token);
		renderShareCard();
	} catch (error) {
		if (error.status === 401 && !state.user) {
			// 需要登录才能访问的分享链接，登录后回到这个分享页
			goLogin(`/${location.hash}`);
			return;
		}
		card.innerHTML = `
			<div class="share-icon">!</div>
			<h1>无法访问</h1>
			<p class="share-error">${escapeHtml(error.message)}</p>
			<button type="button" class="btn" id="backHome">返回首页</button>
		`;
	}
}

function renderShareCard() {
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
		<button type="button" id="downloadBtn" class="btn primary">下载文件</button>
	`;
}

async function downloadSharedFile() {
	const button = $("#downloadBtn");
	button.disabled = true;
	button.textContent = "准备下载…";
	try {
		const password = $("#downloadPassword")?.value ?? "";
		const { blob } = await downloadSharedBlob(state.token, password);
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
		toast(error.message, "error");
	} finally {
		button.disabled = false;
		button.textContent = "下载文件";
	}
}

// 把服务端配置的上限渲染到上传区说明
function renderUploadLimit() {
	const el = $("#uploadLimit");
	if (el) el.textContent = `单文件上限 ${state.maxUploadLabel}`;
}

async function boot() {
	try {
		const data = await getMe();
		state.user = data.user;
	} catch {
		state.user = null;
	}
	try {
		const config = await getConfig();
		if (Number.isSafeInteger(config.max_upload_bytes) && config.max_upload_bytes > 0) {
			state.maxUploadBytes = config.max_upload_bytes;
		}
		if (config.max_upload_label) state.maxUploadLabel = config.max_upload_label;
	} catch {
		/* 拿不到配置时沿用默认 100 MB */
	}
	renderUploadLimit();
	renderAccount();
	await route();
}

// 登录/注册已抽离为独立页面（/login、/register），这里不再处理表单

document.addEventListener("click", async (event) => {
	const target = event.target;

	if (target.closest("#backHome")) {
		location.hash = "";
		await route();
		return;
	}

	const copyButton = target.closest("[data-copy], [data-copy-value]");
	if (copyButton) {
		const value =
			copyButton.dataset.copyValue ??
			document.getElementById(copyButton.dataset.copy)?.value;
		await copyText(value);
		toast("链接已复制", "success");
		return;
	}

	// 跳转：在新标签页打开该分享链接的访问页面
	const openShareButton = target.closest("[data-open-share]");
	if (openShareButton) {
		window.open(openShareButton.dataset.openShare, "_blank", "noopener");
		return;
	}

	const revokeButton = target.closest("[data-revoke]");
	if (revokeButton) {
		const token = revokeButton.dataset.revoke;
		if (!confirm("确定停用这个分享链接吗？")) return;
		try {
			await revokeShare(token);
			await loadFiles();
			toast("链接已停用", "success");
		} catch (error) {
			toast(error.message, "error");
		}
		return;
	}

	const deleteButton = target.closest("[data-delete]");
	if (deleteButton) {
		const id = deleteButton.dataset.delete;
		if (!confirm("删除文件会同时删除所有分享链接，确定继续吗？")) return;
		try {
			await deleteFile(id);
			await loadFiles();
			toast("文件已删除", "success");
		} catch (error) {
			toast(error.message, "error");
		}
	}
});

$("#refreshFiles").addEventListener("click", loadFiles);

const dropzone = $("#dropzone");
const fileInput = $("#fileInput");
dropzone.addEventListener("click", () => fileInput.click());
dropzone.addEventListener("keydown", (event) => {
	if (event.key === "Enter" || event.key === " ") {
		event.preventDefault();
		fileInput.click();
	}
});
dropzone.addEventListener("dragover", (event) => {
	event.preventDefault();
	dropzone.classList.add("dragover");
});
dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
dropzone.addEventListener("drop", (event) => {
	event.preventDefault();
	dropzone.classList.remove("dragover");
	if (event.dataTransfer.files.length) setSelectedFile(event.dataTransfer.files[0]);
});
fileInput.addEventListener("change", () => {
	if (fileInput.files.length) setSelectedFile(fileInput.files[0]);
});

$("#uploadBtn").addEventListener("click", uploadSelectedFile);

document.addEventListener("click", (event) => {
	if (event.target.closest("#downloadBtn")) downloadSharedFile();
});

window.addEventListener("hashchange", route);

boot();
