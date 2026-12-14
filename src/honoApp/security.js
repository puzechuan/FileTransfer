// 统一访问策略：会话 Cookie、公开路由白名单、登录校验中间件

import { createSessionToken, verifySessionToken } from "../crypto.js";
import { registrationOpen } from "../service/config-service.js";
import { fail } from "./http.js";

const COOKIE_NAME = "ft_session";
const SESSION_MAX_AGE = 7 * 24 * 60 * 60; // 7 天

// 白名单中的接口无需登录即可访问；其他 /api/* 接口统一要求登录。
// 分享链接是否必须登录，由 shares.require_login 在 service 层单独判断。
export const PUBLIC_ROUTES = [
	{ method: "POST", pattern: /^\/api\/init$/ },
	{ method: "POST", pattern: /^\/api\/register$/ },
	{ method: "POST", pattern: /^\/api\/email-code$/ },
	{ method: "POST", pattern: /^\/api\/password\/reset$/ },
	{ method: "POST", pattern: /^\/api\/login$/ },
	{ method: "POST", pattern: /^\/api\/logout$/ },
	{ method: "GET", pattern: /^\/api\/config$/ },
	{ method: "GET", pattern: /^\/api\/shares\/[^/]+$/ },
	{ method: "GET", pattern: /^\/api\/shares\/[^/]+\/download$/ },
];

// public/ 目录下的前端资源按类型分目录存放：
//   public/html/*.html、public/js/*.js、public/css/*.css、public/api/*.js（前端 API 模块）
// 页面路径保持友好别名（/、/login、/register、/console、/init），内部映射到 html/ 下的实际文件。
export const PAGE_ASSETS = new Map([
	["/", "/html/index.html"],
	["/index.html", "/html/index.html"],
	["/login", "/html/login.html"],
	["/login.html", "/html/login.html"],
	["/register", "/html/register.html"],
	["/register.html", "/html/register.html"],
	["/forgot", "/html/forgot.html"],
	["/forgot.html", "/html/forgot.html"],
	["/console", "/html/console.html"],
	["/console.html", "/html/console.html"],
	["/share", "/html/share.html"],
	["/share.html", "/html/share.html"],
	["/init", "/html/init.html"],
	["/init.html", "/html/init.html"],
]);

const INIT_PAGE_ASSET = "/html/init.html";
const REGISTER_PAGE_ASSET = "/html/register.html";
// 注册关闭时被拦截的注册页跳转目标，带上标记供登录页显示提示
const REGISTER_CLOSED_TARGET = "/login?register=closed";

// 登录后才能访问会跳走的页面：已登录用户不必再看登录/注册/找回密码页
const AUTH_PAGES = new Set([
	"/html/login.html",
	"/html/register.html",
	"/html/forgot.html",
]);

// 允许匿名访问的静态资源白名单。
// /api/*.js 是前端 API 模块，与后端 /api/* JSON 接口通过 .js 后缀区分。
export const PUBLIC_ASSET_ROUTES = [
	/^\/html\/[A-Za-z0-9_-]+\.html$/,
	/^\/js\/[A-Za-z0-9_-]+\.js$/,
	/^\/api\/[A-Za-z0-9_-]+\.js$/,
	/^\/css\/[A-Za-z0-9_-]+\.css$/,
];

export function isPublicAsset(pathname) {
	return PUBLIC_ASSET_ROUTES.some((pattern) => pattern.test(pathname));
}

// 分享链接使用 /share/<token>，token 放在路径上，静态页与接口都更直观
const SHARE_PAGE_PATTERN = /^\/share\/[A-Za-z0-9_-]+\/?$/;

// 解析请求路径对应的静态资源路径；非白名单资源返回 null。
export function resolveAssetPath(pathname) {
	const page = PAGE_ASSETS.get(pathname);
	if (page) return page;
	if (SHARE_PAGE_PATTERN.test(pathname)) return "/html/share.html";
	return isPublicAsset(pathname) ? pathname : null;
}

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

// 管理员权限策略：在 accessPolicy 之后使用，校验当前用户是否具备管理员角色。
export async function requireAdmin(c, next) {
	const userId = await getSessionUserId(c);
	if (!userId) return fail(c, 401, "请先登录");
	const user = await c.env.DB.prepare("SELECT is_admin FROM users WHERE id = ?")
		.bind(userId)
		.first();
	if (!user || !user.is_admin) return fail(c, 403, "需要管理员权限");
	c.set("userId", userId);
	await next();
}

// 静态资源放行策略：命中白名单的 GET/HEAD 请求直接交给 ASSETS 绑定处理。
export async function assetPolicy(c, next) {
	const method = c.req.method;
	if (method !== "GET" && method !== "HEAD") return next();
	const pathname = new URL(c.req.url).pathname;
	const assetPath = resolveAssetPath(pathname);
	if (!assetPath) return next();

	// 页面请求需要按管理员初始化状态分流
	if (assetPath.endsWith(".html")) {
		const initialized = await hasAdmin(c);
		if (!initialized) {
			// 还没有管理员时，任何页面都先把用户引导到初始化页
			if (assetPath === INIT_PAGE_ASSET) return serveAsset(c, assetPath);
			return redirectTo(c, "/init");
		}
		// 管理员创建完成后，初始化页面不再允许访问
		if (assetPath === INIT_PAGE_ASSET) return redirectTo(c, "/");
		// 管理员关闭注册后，注册页本身也不可访问，回到登录页并带上提示标记
		if (assetPath === REGISTER_PAGE_ASSET && !(await registrationOpen(c.env))) {
			return redirectTo(c, REGISTER_CLOSED_TARGET);
		}
		// 已登录用户访问登录/注册页时直接回到首页
		if (AUTH_PAGES.has(assetPath) && (await getSessionUserId(c))) {
			return redirectTo(c, "/");
		}
	}

	return serveAsset(c, assetPath);
}

async function hasAdmin(c) {
	try {
		const row = await c.env.DB.prepare(
			"SELECT id FROM users WHERE is_admin = 1 LIMIT 1",
		).first();
		return Boolean(row);
	} catch {
		// 数据库尚未就绪时不阻塞页面访问，由初始化页兜底
		return false;
	}
}

function redirectTo(c, pathname) {
	return Response.redirect(new URL(pathname, c.req.url).toString(), 302);
}

// 把请求重写到实际静态资源路径后交给 ASSETS 绑定。
function serveAsset(c, assetPath) {
	const url = new URL(c.req.url);
	url.pathname = assetPath;
	url.search = "";
	return c.env.ASSETS.fetch(
		new Request(url.toString(), {
			method: c.req.method,
			headers: c.req.raw.headers,
		}),
	);
}
