-- 邮箱注册与邮箱找回密码：用户邮箱 + 一次性验证码

ALTER TABLE users ADD COLUMN email TEXT;

-- SQLite 的唯一索引允许多个 NULL，因此没有邮箱的老账号（如管理员）不受影响
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email);

-- 验证码只存 HMAC 摘要，不落明文；attempts 用于限制暴力尝试
CREATE TABLE IF NOT EXISTS email_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_email_codes_lookup ON email_codes(email, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_codes_created ON email_codes(created_at);
