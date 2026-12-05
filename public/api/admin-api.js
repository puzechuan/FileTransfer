import { request } from "./request.js";

// 管理员服务：初始化、用户管理、角色管理、注册开关

export function initializeAdmin({ username, password, adminKey }) {
	return request("/api/init", {
		method: "POST",
		body: { username, password, adminKey },
	});
}

export function listUsers() {
	return request("/api/admin/users");
}

export function setUserAdmin(id, isAdmin) {
	return request(`/api/admin/users/${encodeURIComponent(id)}`, {
		method: "PATCH",
		body: { isAdmin },
	});
}

export function deleteUser(id) {
	return request(`/api/admin/users/${encodeURIComponent(id)}`, {
		method: "DELETE",
	});
}

export function getRegistrationEnabled() {
	return request("/api/admin/settings/registration");
}

export function setRegistrationEnabled(enabled) {
	return request("/api/admin/settings/registration", {
		method: "PUT",
		body: { enabled },
	});
}
