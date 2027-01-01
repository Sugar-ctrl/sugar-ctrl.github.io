-- 棋乐无穷云存档：管理员动态码失败锁定与一次性消费（Cloudflare D1 / SQLite）
--
-- 用法：在 Cloudflare 控制台「存储和数据库 → D1 → qlwq-admin-auth → 控制台」
-- 整段执行一次即可。也可以通过 D1 HTTP API 的 /query 端点执行。
--
-- EdgeOne 云函数环境变量：
--   QLWQ_D1_ACCOUNT_ID
--   QLWQ_D1_DATABASE_ID
--   QLWQ_D1_API_TOKEN      仅授予该账号 D1 Edit 权限的 API Token
--
-- 如果三个变量都未配置，云函数会退回旧的 Blob 实现（并发下不保证原子）。
-- 只配置其中一部分会返回 503 admin_store_misconfigured，不会静默回退。

CREATE TABLE IF NOT EXISTS qlwq_admin_guard (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO qlwq_admin_guard (id) VALUES (1);

CREATE TABLE IF NOT EXISTS qlwq_admin_failures (
  ts INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS qlwq_admin_failures_ts
  ON qlwq_admin_failures (ts);

CREATE TABLE IF NOT EXISTS qlwq_admin_used_codes (
  window_minute INTEGER NOT NULL,
  code_hash TEXT NOT NULL,
  used_at INTEGER NOT NULL,
  claim_id TEXT NOT NULL,
  PRIMARY KEY (window_minute, code_hash)
);

CREATE INDEX IF NOT EXISTS qlwq_admin_used_codes_claim
  ON qlwq_admin_used_codes (claim_id);
