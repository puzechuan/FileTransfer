import { getMe, changePassword } from "../api/user-api.js";
import { mountUserMenu } from "./user-menu.js";
import { listFiles, deleteFile, downloadFile } from "../api/file-api.js";
import { createShare, revokeShare } from "../api/share-api.js";
import {
	listUsers,
	setUserAdmin,
	deleteUser,
	getRegistrationEnabled,
	setRegistrationEnabled,
} from "../api/admin-api.js";

const $ = (selector) => document.querySelector(selector);

const state = { user: null };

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
	mountUserMenu($("#account"), state.user, {
		items: [{ label: "上传文件", href: "/" }],
	});
}

function switchTab(name) {
	document.querySelectorAll(".console-tabs .tab").forEach((tab) => {
		tab.classList.toggle("active", tab.dataset.tab === name);
	});
	["files", "security", "users", "settings"].forEach((panel) => {
		$("#tab-" + panel).classList.toggle("hidden", panel !== name);
	});
}

async function loadFiles() {
	try {
		const data = await listFiles();
		renderFiles(data.files);
	} catch (error) {
		toast(error.message, "error");
	}
}

function renderFiles(files) {
	const container = $("#fileRows");
	if (!files.length) {
		container.innerHTML = `<div class="empty">还没有文件。先到首页上传一个吧。</div>`;
		return;
	}
	container.innerHTML = files
		.map((file) => {
			const shares = file.shares
				.map((share) => {
					const dead = share.expired || share.exhausted;
					return `
						<div class="console-share">
							<code title="${escapeHtml(share.url)}">${escapeHtml(share.token)}</code>
							<span class="share-state ${dead ? "dead" : ""}">${dead ? "已失效" : formatRemaining(share.expires_at)}</span>
							<span class="muted">${share.downloads}${share.max_downloads ? `/${share.max_downloads}` : ""} 次</span>
							<button type="button" class="btn" data-copy-value="${escapeHtml(share.url)}">复制</button>
							<button type="button" class="btn" data-download-file="${escapeHtml(file.id)}">下载</button>
							<button type="button" class="btn" data-open-share="${escapeHtml(share.url)}" ${dead ? "disabled" : ""}>跳转</button>
							<button type="button" class="btn danger" data-revoke="${escapeHtml(share.token)}">停用</button>
						</div>`;
				})
				.join("");
			return `
				<div class="console-item">
					<div class="console-row">
						<div>
							<div class="console-title">${escapeHtml(file.name)}</div>
							<div class="console-meta">${formatSize(file.size)} · ${formatTime(file.created_at)} 上传</div>
						</div>
						<div class="console-actions">
							<button type="button" class="btn" data-new-share="${escapeHtml(file.id)}">新建链接</button>
							<button type="button" class="btn danger" data-delete-file="${escapeHtml(file.id)}">删除</button>
						</div>
					</div>
					<div class="console-shares">
						${shares || `<span class="muted small">暂无分享链接</span>`}
					</div>
				</div>`;
		})
		.join("");
}

async function loadUsers() {
	try {
		const data = await listUsers();
		renderUsers(data.users);
	} catch (error) {
		toast(error.message, "error");
	}
}

function renderUsers(users) {
	const container = $("#userRows");
	container.innerHTML = users
		.map((user) => {
			const isCurrent = user.id === state.user.id;
			return `
				<div class="console-item">
					<div class="console-row">
						<div>
							<div class="console-title">
								${escapeHtml(user.username)}
								<span class="role-badge ${user.is_admin ? "admin" : ""}">${user.is_admin ? "管理员" : "普通用户"}</span>
								${isCurrent ? `<span class="role-badge">当前账号</span>` : ""}
							</div>
							<div class="console-meta">${user.email ? `${escapeHtml(user.email)} · ` : ""}注册于 ${formatTime(user.created_at)} · ${user.file_count} 个文件 · ${user.share_count} 个有效链接</div>
						</div>
						<div class="console-actions">
							<button type="button" class="btn" data-toggle-admin="${user.id}" data-is-admin="${user.is_admin ? "1" : "0"}" ${isCurrent ? "disabled" : ""}>
								${user.is_admin ? "取消管理员" : "设为管理员"}
							</button>
							<button type="button" class="btn danger" data-delete-user="${user.id}" ${isCurrent ? "disabled" : ""}>删除</button>
						</div>
					</div>
				</div>`;
		})
		.join("");
}

async function loadRegistrationSetting() {
	try {
		const data = await getRegistrationEnabled();
		$("#registrationEnabled").checked = data.registrationEnabled;
	} catch (error) {
		toast(error.message, "error");
	}
}

document.addEventListener("click", async (event) => {
	const target = event.target;

	const tab = target.closest(".console-tabs .tab");
	if (tab) {
		switchTab(tab.dataset.tab);
		return;
	}

	const copyButton = target.closest("[data-copy-value]");
	if (copyButton) {
		await copyText(copyButton.dataset.copyValue);
		toast("链接已复制", "success");
		return;
	}

	// 下载原件：走所有者下载接口，不消耗分享次数
	const downloadButton = target.closest("[data-download-file]");
	if (downloadButton) {
		const fileId = downloadButton.dataset.downloadFile;
		const name =
			downloadButton.closest(".console-item")?.querySelector(".console-title")
				?.textContent ?? "download";
		downloadButton.disabled = true;
		try {
			const { blob } = await downloadFile(fileId);
			const url = URL.createObjectURL(blob);
			const link = document.createElement("a");
			link.href = url;
			link.download = name;
			document.body.appendChild(link);
			link.click();
			link.remove();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
			toast("下载已开始", "success");
		} catch (error) {
			toast(error.message, "error");
		} finally {
			downloadButton.disabled = false;
		}
		return;
	}

	// 跳转：在新标签页打开该分享链接的访问页面
	const openShareButton = target.closest("[data-open-share]");
	if (openShareButton) {
		window.open(openShareButton.dataset.openShare, "_blank", "noopener");
		return;
	}

	const newShareButton = target.closest("[data-new-share]");
	if (newShareButton) {
		const fileId = newShareButton.dataset.newShare;
		try {
			await createShare(fileId, {
				expiresIn: 86400,
				maxDownloads: 10,
				requireLogin: true,
			});
			await loadFiles();
			toast("新链接已生成", "success");
		} catch (error) {
			toast(error.message, "error");
		}
		return;
	}

	const revokeButton = target.closest("[data-revoke]");
	if (revokeButton) {
		if (!confirm("确定停用这个分享链接吗？")) return;
		try {
			await revokeShare(revokeButton.dataset.revoke);
			await loadFiles();
			toast("链接已停用", "success");
		} catch (error) {
			toast(error.message, "error");
		}
		return;
	}

	const deleteFileButton = target.closest("[data-delete-file]");
	if (deleteFileButton) {
		if (!confirm("删除文件会同时删除所有分享链接，确定继续吗？")) return;
		try {
			await deleteFile(deleteFileButton.dataset.deleteFile);
			await loadFiles();
			toast("文件已删除", "success");
		} catch (error) {
			toast(error.message, "error");
		}
		return;
	}

	const toggleAdminButton = target.closest("[data-toggle-admin]");
	if (toggleAdminButton) {
		const id = Number(toggleAdminButton.dataset.toggleAdmin);
		const nextValue = toggleAdminButton.dataset.isAdmin !== "1";
		try {
			await setUserAdmin(id, nextValue);
			await loadUsers();
			toast("用户角色已更新", "success");
		} catch (error) {
			toast(error.message, "error");
		}
		return;
	}

	const deleteUserButton = target.closest("[data-delete-user]");
	if (deleteUserButton) {
		if (!confirm("删除用户会同时删除其所有文件和链接，确定继续吗？")) return;
		try {
			await deleteUser(Number(deleteUserButton.dataset.deleteUser));
			await loadUsers();
			toast("用户已删除", "success");
		} catch (error) {
			toast(error.message, "error");
		}
	}
});

$("#refreshFiles").addEventListener("click", loadFiles);
$("#refreshUsers").addEventListener("click", loadUsers);

$("#passwordForm").addEventListener("submit", async (event) => {
	event.preventDefault();
	const currentPassword = $("#currentPassword").value;
	const newPassword = $("#newPassword").value;
	const confirmPassword = $("#confirmPassword").value;
	if (newPassword !== confirmPassword) {
		toast("两次输入的新密码不一致", "error");
		return;
	}
	try {
		await changePassword({ currentPassword, newPassword });
		$("#passwordForm").reset();
		toast("密码已修改", "success");
	} catch (error) {
		toast(error.message, "error");
	}
});

// 开关即时生效：切换后立刻保存，失败则回滚状态
$("#registrationEnabled").addEventListener("change", async (event) => {
	const input = event.target;
	const nextValue = input.checked;
	input.disabled = true;
	try {
		await setRegistrationEnabled(nextValue);
		toast(nextValue ? "已允许新用户注册" : "已关闭注册", "success");
	} catch (error) {
		input.checked = !nextValue;
		toast(error.message, "error");
	} finally {
		input.disabled = false;
	}
});

async function boot() {
	try {
		const data = await getMe();
		state.user = data.user;
	} catch {
		$("#loginRequired").classList.remove("hidden");
		return;
	}

	renderAccount();
	$("#welcome").textContent = state.user.is_admin
		? "管理文件、用户和注册策略。"
		: "管理你上传的文件、分享链接和密码。";
	$("#consoleApp").classList.remove("hidden");

	if (state.user.is_admin) {
		// 只显示管理员标签页按钮；面板本身仍由 switchTab 控制，避免刷新时全部展开
		document.querySelectorAll(".console-tabs .admin-only").forEach((el) => {
			el.classList.remove("hidden");
		});
		await loadUsers();
		await loadRegistrationSetting();
	}
	await loadFiles();
}

boot();
