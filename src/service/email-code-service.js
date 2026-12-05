// 邮箱验证码：签发、投递、校验。验证码只存 HMAC 摘要，且一次性使用。

import { constantTimeEqual, hmacSha256Hex } from "../crypto.js";
import { nowSeconds } from "../honoApp/http.js";
import { sendMail, verificationEmailHtml } from "./mail-service.js";

const MAX_ATTEMPTS = 5;
const HOURLY_LIMIT = 5;
const DEFAULT_TTL = 600;
const DEFAULT_COOLDOWN = 60;

export class EmailCodeError extends Error {
	constructor(message, status = 400, retryAfter = null) {
		super(message);
		this.name = "EmailCodeError";
		this.status = status;
		this.retryAfter = retryAfter;
	}
}

export function normalizeEmail(value) {
	return String(value ?? "").trim().toLowerCase();
}

export function validEmail(value) {
	return typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
}

function clampNumber(value, min, max, fallback) {
	const number = Number(value);
	if (!Number.isFinite(number)) return fallback;
	return Math.min(Math.max(Math.round(number), min), max);
}

function codeTtl(env) {
	return clampNumber(env.EMAIL_CODE_TTL, 300, 1800, DEFAULT_TTL);
}

function cooldown(env) {
	return clampNumber(env.EMAIL_CODE_COOLDOWN, 30, 300, DEFAULT_COOLDOWN);
}

function secret(env) {
	if (!env.SESSION_SECRET) throw new EmailCodeError("服务未配置签名密钥", 503);
	return env.SESSION_SECRET;
}

async function hashCode(env, email, purpose, code) {
	return hmacSha256Hex(secret(env), `${purpose}:${email}:${code}`);
}

function randomCode() {
	const buffer = new Uint32Array(1);
	crypto.getRandomValues(buffer);
	return String(buffer[0] % 1000000).padStart(6, "0");
}

// 签发验证码并发信；发信失败时把刚写入的记录删掉，避免占用发送冷却时间
export async function requestEmailCode(env, email, purpose) {
	const now = nowSeconds();
	const wait = cooldown(env);

	const latest = await env.DB.prepare(
		"SELECT created_at FROM email_codes WHERE email = ? AND purpose = ? ORDER BY id DESC LIMIT 1",
	)
		.bind(email, purpose)
		.first();
	if (latest) {
		const elapsed = now - latest.created_at;
		if (elapsed < wait) {
			throw new EmailCodeError(
				`请求过于频繁，请 ${wait - elapsed} 秒后重试`,
				429,
				wait - elapsed,
			);
		}
	}

	const recent = await env.DB.prepare(
		"SELECT COUNT(*) AS count FROM email_codes WHERE email = ? AND purpose = ? AND created_at >= ?",
	)
		.bind(email, purpose, now - 3600)
		.first();
	if (Number(recent?.count ?? 0) >= HOURLY_LIMIT) {
		throw new EmailCodeError("验证码发送次数过多，请稍后再试", 429);
	}

	// 新验证码生效时旧的立即作废
	await env.DB.prepare(
		"UPDATE email_codes SET consumed_at = ? WHERE email = ? AND purpose = ? AND consumed_at IS NULL",
	)
		.bind(now, email, purpose)
		.run();

	const ttl = codeTtl(env);
	const code = randomCode();
	const inserted = await env.DB.prepare(
		"INSERT INTO email_codes (email, purpose, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
	)
		.bind(email, purpose, await hashCode(env, email, purpose, code), now + ttl, now)
		.run();
	const id = Number(inserted.meta?.last_row_id);

	try {
		await sendMail(env, {
			to: email,
			subject:
				purpose === "reset"
					? `【闪传】重置密码验证码 ${code}`
					: `【闪传】注册验证码 ${code}`,
			html: verificationEmailHtml({ code, purpose, ttlMinutes: Math.round(ttl / 60) }),
		});
	} catch (error) {
		await env.DB.prepare("DELETE FROM email_codes WHERE id = ?").bind(id).run();
		throw error;
	}

	// 顺手清理一天前的记录
	await env.DB.prepare("DELETE FROM email_codes WHERE created_at < ?")
		.bind(now - 86400)
		.run();

	return { ttl, cooldown: wait };
}

// 校验并消费验证码；失败时抛出 EmailCodeError
export async function consumeEmailCode(env, email, purpose, input) {
	if (!input) throw new EmailCodeError("请填写验证码", 400);

	const row = await env.DB.prepare(
		"SELECT id, code_hash, attempts, expires_at FROM email_codes WHERE email = ? AND purpose = ? AND consumed_at IS NULL ORDER BY id DESC LIMIT 1",
	)
		.bind(email, purpose)
		.first();
	if (!row) throw new EmailCodeError("验证码无效，请重新获取", 400);

	const now = nowSeconds();
	if (row.expires_at <= now) {
		throw new EmailCodeError("验证码已过期，请重新获取", 400);
	}
	if (Number(row.attempts) >= MAX_ATTEMPTS) {
		throw new EmailCodeError("验证码错误次数过多，请重新获取", 429);
	}

	const expected = await hashCode(env, email, purpose, String(input).trim());
	const matched = constantTimeEqual(
		new TextEncoder().encode(expected),
		new TextEncoder().encode(row.code_hash),
	);
	if (!matched) {
		await env.DB.prepare("UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?")
			.bind(row.id)
			.run();
		throw new EmailCodeError("验证码错误", 400);
	}

	await env.DB.prepare("UPDATE email_codes SET consumed_at = ? WHERE id = ?")
		.bind(now, row.id)
		.run();
	return true;
}
