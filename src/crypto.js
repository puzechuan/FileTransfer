// 密码派生、会话签名等通用加密工具（Web Crypto API，Worker 与测试环境均可用）

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// 免费版 Workers 单请求 CPU 预算较紧，默认 6 万次 PBKDF2；可通过环境变量调整。
// 哈希字符串里记录迭代次数，之后调整配置也不会让旧密码失效。
export const DEFAULT_PBKDF2_ITERATIONS = 60000;

export function base64UrlEncode(input) {
	const bytes = typeof input === "string" ? encoder.encode(input) : new Uint8Array(input);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(value) {
	const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
	const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
	const binary = atob(padded);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

export function constantTimeEqual(a, b) {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
	return diff === 0;
}

export async function sha256Hex(value) {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
	return Array.from(new Uint8Array(digest))
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

export async function hashSecret(secret, iterations = DEFAULT_PBKDF2_ITERATIONS) {
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		"PBKDF2",
		false,
		["deriveBits"],
	);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", salt, iterations, hash: "SHA-256" },
		key,
		256,
	);
	return `pbkdf2$${iterations}$${base64UrlEncode(salt)}$${base64UrlEncode(new Uint8Array(bits))}`;
}

export async function verifySecret(secret, stored) {
	if (typeof stored !== "string") return false;
	const parts = stored.split("$");
	if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
	const iterations = Number(parts[1]);
	if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 1000000) return false;

	try {
		const salt = base64UrlDecode(parts[2]);
		const expected = base64UrlDecode(parts[3]);
		const key = await crypto.subtle.importKey(
			"raw",
			encoder.encode(secret),
			"PBKDF2",
			false,
			["deriveBits"],
		);
		const bits = await crypto.subtle.deriveBits(
			{ name: "PBKDF2", salt, iterations, hash: "SHA-256" },
			key,
			256,
		);
		return constantTimeEqual(new Uint8Array(bits), expected);
	} catch {
		return false;
	}
}

async function hmac(secret, message) {
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
}

// 验证码等短摘要的 HMAC-SHA256 十六进制形式
export async function hmacSha256Hex(secret, message) {
	const bytes = await hmac(secret, message);
	return Array.from(bytes)
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

export async function createSessionToken(userId, secret, maxAgeSeconds) {
	const payload = base64UrlEncode(
		JSON.stringify({
			uid: userId,
			exp: Math.floor(Date.now() / 1000) + maxAgeSeconds,
		}),
	);
	const signature = await hmac(secret, payload);
	return `${payload}.${base64UrlEncode(signature)}`;
}

export async function verifySessionToken(token, secret) {
	if (typeof token !== "string") return null;
	const parts = token.split(".");
	if (parts.length !== 2) return null;
	const [payload, signature] = parts;
	try {
		const expected = await hmac(secret, payload);
		if (!constantTimeEqual(base64UrlDecode(signature), expected)) return null;
		const data = JSON.parse(decoder.decode(base64UrlDecode(payload)));
		if (!Number.isInteger(data.uid) || data.uid <= 0) return null;
		if (!Number.isFinite(data.exp) || data.exp <= Math.floor(Date.now() / 1000)) return null;
		return data.uid;
	} catch {
		return null;
	}
}
