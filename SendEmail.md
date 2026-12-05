## 接口

### 1) POST /email/send （JSON，推荐）

```bash
curl -X POST http://localhost:8080/email/send \
  -H "Content-Type: application/json" \
  -d '{
    "key": "你的发信密钥",
    "username": "someone@qq.com",
    "password": "你的授权码",
    "host": "smtp.qq.com",
    "port": "465",
    "ssl": true,
    "nickname": "通知小助手",
    "to": ["a@example.com", "b@example.com"],
    "cc": "c@example.com",
    "bcc": ["d@example.com"],
    "subject": "测试邮件",
    "content": "<h3>你好</h3><p>来自 email-sender</p>",
    "html": true,
    "attachments": ["D:/tmp/report.pdf"]
  }'
```

成功：

```json
{
  "success": true,
  "message": "发送成功",
  "subject": "测试邮件",
  "to": ["a@example.com", "b@example.com"],
  "cc": ["c@example.com"],
  "bcc": ["d@example.com"],
  "host": "smtp.qq.com",
  "port": "465",
  "costMs": 1284
}
```

失败（HTTP 状态同时为 4xx/5xx）：

```json
{
  "success": false,
  "code": 401,
  "message": "发信密钥 key 不正确",
  "timestamp": "2026-11-29T10:12:33.123"
}
```

### 2) POST /email/send/form （表单 / URL 参数）

```bash
curl -X POST http://localhost:8080/email/send/form \
  -d "key=你的发信密钥" \
  -d "username=someone@163.com" \
  -d "password=授权码" \
  -d "host=smtp.163.com" \
  -d "port=465" -d "ssl=true" \
  -d "to=a@example.com,b@example.com" \
  -d "subject=表单测试" \
  -d "content=纯文本内容"
```

多个收件人用逗号 / 分号 / 空格分隔；`html=true` 或 `type=html` 表示正文是 HTML。

### 3) POST /email/send/files （multipart，带上传附件）

```bash
curl -X POST http://localhost:8080/email/send/files \
  -F "key=你的发信密钥" \
  -F "username=someone@qq.com" \
  -F "password=授权码" \
  -F "host=smtp.qq.com" -F "port=465" -F "ssl=true" \
  -F "to=a@example.com" \
  -F "subject=带附件的邮件" \
  -F "content=见附件" \
  -F "files=@D:/tmp/report.pdf" \
  -F "files=@D:/tmp/logo.png"
```

上传的附件会先落到系统临时目录，发送完成后立即删除。单文件上限 25MB、总请求 30MB（`application.yml` 可调）。

### 4) GET /email/health

```json
{ "status": "UP", "defaultMailConfigured": false, "sendKeyConfigured": true }
```

## 发信密钥（必填）

每次发信都必须带 `key` 参数，否则直接 401，不会去连 SMTP。密钥本身**不以明文存储**：`application.yml` 里只放它的 SHA-256，服务端收到明文后现算哈希，再做常量时间比较。

```yaml
email:
  # 64 位小写十六进制；明文密钥不落配置文件
  send-key-sha256: "64af07801c47e0bc276ada926a4617c9c918cc8485689d8b961195f802b48f58"
```

生成/替换密钥：

```bash
printf '%s' '你的新密钥' | sha256sum        # 注意不能带换行，用 printf 而不是 echo
# 取第一列 64 位十六进制填到 email.send-key-sha256，重启服务生效
```

要点：

- 三个发信接口都要 `key`：JSON 字段 `key`、表单参数 `key`、multipart 字段 `key`（与 `files` 同级）。
- 只支持请求参数传入，不接受 Header；`/email/health` 不需要密钥。
- 密钥缺失、错误，或服务端没配哈希（`sendKeyConfigured=false`），统一返回 401。
- 想换密钥只需改哈希并重启；明文请通过你自己的渠道分发给调用方，别写进仓库。
- 若同时配置了可选的 `email.api-key`，两道校验都要过：Header 一道、请求体一道。

## 参数说明

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| key | 是 | 发信密钥明文，服务端比对 SHA-256 |
| username | 是 | 发件人邮箱，同时是 SMTP 登录账号 |
| password | 是 | 密码或**授权码**（QQ/163 必须用授权码） |
| host | 是 | SMTP 服务器，如 `smtp.qq.com` |
| port | 否 | 不传则按 ssl/tls 推断：ssl→465、tls→587、否则 25 |
| ssl | 否 | 465 端口填 true |
| tls | 否 | 587 端口填 true（STARTTLS） |
| nickname | 否 | 发件人显示名，不传用邮箱 |
| to | 是 | 收件人，数组或逗号分隔字符串 |
| cc / bcc | 否 | 抄送 / 密送 |
| subject | 否 | 主题 |
| content | 否 | 正文，支持 HTML |
| html | 否 | 正文是否为 HTML，默认 false |
| attachments | 否 | 服务器本地绝对路径，仅 `/email/send` 用 |

`username / password / host / port / ssl / tls / nickname` 都可以省略，改由 `application.yml` 的 `mail.default.*` 提供（适合固定发件账号的场景）：

```yaml
mail:
  default:
    host: smtp.qq.com
    port: 465
    username: someone@qq.com
    password: 授权码
    nickname: 通知小助手
    ssl: true
```

## 常见邮箱服务器

| 邮箱 | host | port | 加密 |
| --- | --- | --- | --- |
| QQ 邮箱 | smtp.qq.com | 465 | ssl=true |
| 163 邮箱 | smtp.163.com | 465 | ssl=true |
| 126 邮箱 | smtp.126.com | 465 | ssl=true |
| 腾讯企业邮 | smtp.exmail.qq.com | 465 | ssl=true |
| 阿里企业邮 | smtp.qiye.aliyun.com | 465 | ssl=true |
| Gmail | smtp.gmail.com | 587 | tls=true |

## 错误码

| code | 含义 |
| --- | --- |
| 400 | 参数缺失 / 邮箱格式错误 / 附件不存在 / JSON 不合法 |
| 401 | 发信密钥缺失或错误；或发件账号/授权码错误（`AuthenticationFailedException`） |
| 413 | 上传附件超限 |
| 502 | 连接或投递失败：域名解析失败、端口不通、SSL 与端口不匹配、被服务器拒收 |

