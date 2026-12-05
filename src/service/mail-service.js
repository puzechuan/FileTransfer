// 发信服务：凭证从 KV 读取，通过 email-sender 的 HTTP 接口投递

const CREDENTIALS_KEY = "mail-credentials";
const DEFAULT_ENDPOINT = "https://email-sender.koomer.site/email/send";

export class MailError extends Error {
	constructor(message, status = 502) {
		super(message);
		this.name = "MailError";
		this.status = status;
	}
}

// KV 中存的是 JSON 文本：key/username/password/host/port/nickname/ssl
export async function readMailCredentials(env) {
	if (!env.MAIL_KV) throw new MailError("未配置发信服务（缺少 KV 绑定）", 503);
	let raw;
	try {
		raw = await env.MAIL_KV.get(CREDENTIALS_KEY, "text");
	} catch {
		throw new MailError("读取发信凭证失败", 503);
	}
	if (!raw) throw new MailError("发信凭证尚未配置", 503);

	let credentials;
	try {
		credentials = JSON.parse(raw);
	} catch {
		throw new MailError("发信凭证格式错误", 503);
	}
	for (const field of ["key", "username", "password", "host"]) {
		if (!credentials?.[field]) throw new MailError("发信凭证缺少必要字段", 503);
	}
	return credentials;
}

export async function sendMail(env, { to, subject, html }) {
	const credentials = await readMailCredentials(env);
	const endpoint = env.MAIL_API_URL || DEFAULT_ENDPOINT;

	const payload = {
		key: credentials.key,
		username: credentials.username,
		password: credentials.password,
		host: credentials.host,
		port: String(credentials.port ?? "465"),
		ssl: credentials.ssl !== false,
		nickname: credentials.nickname || undefined,
		to: Array.isArray(to) ? to : [to],
		subject,
		content: html,
		html: true,
	};

	let response;
	try {
		response = await fetch(endpoint, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(payload),
			signal: AbortSignal.timeout(15000),
		});
	} catch (error) {
		console.error("mail request failed", error);
		throw new MailError("邮件服务连接失败，请稍后重试", 502);
	}

	const data = await response.json().catch(() => ({}));
	if (!response.ok || data.success === false) {
		console.error("mail rejected", response.status, data);
		throw new MailError("邮件发送失败，请稍后重试", 502);
	}
	return data;
}

// 黑白配色的验证码邮件正文
export function verificationEmailHtml({ code, purpose, ttlMinutes }) {
	const title = purpose === "reset" ? "重置密码验证码" : "注册验证码";
	const action = purpose === "reset" ? "重置密码" : "完成注册";
	const tip =
		purpose === "reset"
			? "如果你没有申请找回密码，请忽略这封邮件，你的密码不会被修改。"
			: "如果你没有注册过闪传，请忽略这封邮件。";

	return `<!doctype html>
<html lang="zh-CN">
	<body style="margin:0;padding:32px 16px;background:#f4f4f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#0b0b0b;">
		<div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e3e3e3;border-radius:24px;padding:32px;">
			<div style="font-size:13px;letter-spacing:0.18em;text-transform:uppercase;color:#757575;">闪传 · FileTransfer</div>
			<h2 style="margin:14px 0 6px;font-size:22px;font-weight:700;">${title}</h2>
			<p style="margin:0 0 22px;font-size:14px;line-height:1.7;color:#404040;">请在页面中输入下面的验证码${action}，验证码 ${ttlMinutes} 分钟内有效。</p>
			<div style="background:#111111;color:#ffffff;border-radius:18px;padding:20px;text-align:center;font-size:32px;font-weight:700;letter-spacing:10px;font-variant-numeric:tabular-nums;">${code}</div>
			<p style="margin:22px 0 0;font-size:13px;line-height:1.7;color:#757575;">${tip}<br />为保障账号安全，请勿把验证码转发给他人。</p>
		</div>
		<p style="max-width:480px;margin:16px auto 0;text-align:center;font-size:12px;color:#9a9a9a;">此邮件由系统自动发送，请勿直接回复。</p>
	</body>
</html>`;
}
