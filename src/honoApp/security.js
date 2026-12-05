// 统一访问策略：会话 Cookie、公开路由白名单、登录校验中间件

import { createSessionToken, verifySessionToken } from "../crypto.js";
import { fail } from "./http.js";

const COOKIE_NAME = "ft_session";
const SESSION_MAX_AGE = 7 * 24 * 60 * 60; // 7 天

// 白名单中的接口无需登录即可访问；其他 /api/* 接口统一要求登录。
// 分享链接是否必须登录，由 shares.require_login 在 service 层单独判断。
export const PUBLIC_ROUTES = [
	{ method: "POST", pattern: /^\/api\/register$/ },
	{ method: "POST", pattern: /^\/api\/login$/ },
	{ method: "POST", pattern: /^\/api\/logout$/ },
	{ method: "GET", pattern: /^\/api\/shares\/[^/]+$/ },
	{ method: "GET", pattern: /^\/api\/shares\/[^/]+\/download$/ },
];

function getCookie(request, name) {
	const raw = request.headers.get("cookie");
	if (!raw) return null;
	for (const segment of raw.split(";")) {
		const index = segment.indexOf("=");
		if (index < 0) continue;
		if (segment.slice(0, index).trim() === name) {
			try {
				return decodeURIComponent(segment.slice(index + 1).trim());
			} catch {
				return null;
			}
		}
	}
	return null;
}

function requireSessionSecret(env) {
	if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 16) {
		throw new Error("SESSION_SECRET 未配置或长度不足 16 位");
	}
	return env.SESSION_SECRET;
}

function cookieOptions(request, maxAge) {
	const secure = new URL(request.url).protocol === "https:" ? "Secure; " : "";
	return `Path=/; HttpOnly; SameSite=Lax; ${secure}Max-Age=${maxAge}`;
}

export async function getSessionUserId(c) {
	const token = getCookie(c.req.raw, COOKIE_NAME);
	if (!token || !c.env.SESSION_SECRET) return null;
	return verifySessionToken(token, c.env.SESSION_SECRET);
}

export async function signIn(c, userId) {
	const token = await createSessionToken(
		userId,
		requireSessionSecret(c.env),
		SESSION_MAX_AGE,
	);
	c.header(
		"set-cookie",
		`${COOKIE_NAME}=${token}; ${cookieOptions(c.req.raw, SESSION_MAX_AGE)}`,
	);
}

export function signOut(c) {
	c.header("set-cookie", `${COOKIE_NAME}=; ${cookieOptions(c.req.raw, 0)}`);
}

export function isPublicRoute(method, pathname) {
	return PUBLIC_ROUTES.some(
		(rule) => rule.method === method && rule.pattern.test(pathname),
	);
}

export async function accessPolicy(c, next) {
	const pathname = new URL(c.req.url).pathname;
	if (isPublicRoute(c.req.method, pathname)) return next();

	const userId = await getSessionUserId(c);
	if (!userId) return fail(c, 401, "请先登录");
	c.set("userId", userId);
	await next();
}
