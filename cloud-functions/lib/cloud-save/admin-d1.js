import {
  ADMIN_FAILURE_WINDOW_MS,
  ADMIN_LOCK_MS,
  ADMIN_MAX_FAILURES,
  HttpError
} from './config.js';
import { newOpaqueToken } from './crypto.js';

const D1_ACCOUNT_ENV = 'QLWQ_D1_ACCOUNT_ID';
const D1_DATABASE_ENV = 'QLWQ_D1_DATABASE_ID';
const D1_TOKEN_ENV = 'QLWQ_D1_API_TOKEN';
const DEFAULT_API_BASE = 'https://api.cloudflare.com/client/v4';
const DEFAULT_TIMEOUT_MS = 8000;
const USED_CODE_RETENTION_MINUTES = 24 * 60;
const ACCOUNT_ID_RE = /^[0-9a-f]{32}$/i;
const DATABASE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function unavailable() {
  return new HttpError(503, 'admin_store_unavailable', '管理员校验存储暂时不可用');
}

export function parseAdminD1Config(env = {}) {
  const accountId = String((env && env[D1_ACCOUNT_ENV]) ?? '').trim();
  const databaseId = String((env && env[D1_DATABASE_ENV]) ?? '').trim();
  const apiToken = String((env && env[D1_TOKEN_ENV]) ?? '').trim();
  if (!accountId && !databaseId && !apiToken) return null;
  if (
    !ACCOUNT_ID_RE.test(accountId) ||
    !DATABASE_ID_RE.test(databaseId) ||
    apiToken.length < 20 ||
    /\s/.test(apiToken)
  ) {
    throw new HttpError(503, 'admin_store_misconfigured', '管理员数据库配置不合法');
  }
  return { accountId, databaseId, apiToken };
}

/*
 * 一次 D1 batch 会被 Cloudflare 放在同一个 SQLite 事务中按顺序执行。
 * 所有“是否锁定 / 动态码能否消费 / 失败计数”的读写都在这个 batch 里完成，
 * 不需要在 Node 侧读改写，也不依赖瞬时时间之外的共享内存。
 */
export function buildAdminD1Batch({
  nowMs,
  matchedMinute = null,
  codeHash = null,
  claimId
}) {
  if (!Number.isSafeInteger(nowMs)) {
    throw new Error('buildAdminD1Batch requires an integer nowMs');
  }
  const matched =
    Number.isSafeInteger(matchedMinute) &&
    typeof codeHash === 'string' &&
    codeHash.length > 0;
  const windowMinute = matched ? matchedMinute : null;
  const hash = matched ? codeHash : null;
  const auditClaimId = typeof claimId === 'string' && claimId ? claimId : newOpaqueToken();
  const currentMinute = Math.floor(nowMs / 60000);
  const failureCutoff = nowMs - ADMIN_FAILURE_WINDOW_MS;
  const lockUntil = nowMs + ADMIN_LOCK_MS;
  const usedCutoffMinute = currentMinute - USED_CODE_RETENTION_MINUTES;

  const statements = [
    {
      // 只有“动态码匹配 + 未被锁定”才尝试占位；主键冲突时自动忽略，保证一码一次。
      sql: `INSERT OR IGNORE INTO qlwq_admin_used_codes
              (window_minute, code_hash, used_at, claim_id)
            SELECT ?, ?, ?, ?
            WHERE ? = 1
              AND NOT EXISTS (
                SELECT 1 FROM qlwq_admin_guard
                WHERE id = 1 AND locked_until > ?
              )`,
      params: [windowMinute, hash, nowMs, auditClaimId, matched ? 1 : 0, nowMs]
    },
    {
      // 本次请求成功占位时清掉遗留锁定。
      sql: `UPDATE qlwq_admin_guard
            SET locked_until = 0, updated_at = ?
            WHERE id = 1
              AND EXISTS (
                SELECT 1 FROM qlwq_admin_used_codes WHERE claim_id = ?
              )`,
      params: [nowMs, auditClaimId]
    },
    {
      // 清理 10 分钟前的失败；成功请求会顺带清空全部失败记录。
      sql: `DELETE FROM qlwq_admin_failures
            WHERE ts <= ?
               OR EXISTS (
                 SELECT 1 FROM qlwq_admin_used_codes WHERE claim_id = ?
               )`,
      params: [failureCutoff, auditClaimId]
    },
    {
      // 动态码错误、已使用或格式错误，且当前未锁定时，记一次失败。
      sql: `INSERT INTO qlwq_admin_failures (ts)
            SELECT ?
            WHERE NOT EXISTS (
                SELECT 1 FROM qlwq_admin_used_codes WHERE claim_id = ?
              )
              AND NOT EXISTS (
                SELECT 1 FROM qlwq_admin_guard
                WHERE id = 1 AND locked_until > ?
              )`,
      params: [nowMs, auditClaimId, nowMs]
    },
    {
      // 10 分钟内累计失败达到阈值后锁定 30 分钟。
      sql: `UPDATE qlwq_admin_guard
            SET locked_until = ?, updated_at = ?
            WHERE id = 1
              AND locked_until <= ?
              AND (SELECT COUNT(*) FROM qlwq_admin_failures) >= ${ADMIN_MAX_FAILURES}`,
      params: [lockUntil, nowMs, nowMs]
    },
    {
      // 已用动态码记录只保留最近 24 小时。
      sql: `DELETE FROM qlwq_admin_used_codes WHERE window_minute < ?`,
      params: [usedCutoffMinute]
    },
    {
      // 返回本次请求的结果，供 Node 映射为 ok / locked / invalid。
      sql: `SELECT
              CASE
                WHEN EXISTS (
                  SELECT 1 FROM qlwq_admin_used_codes WHERE claim_id = ?
                ) THEN 'ok'
                WHEN g.locked_until > ? THEN 'locked'
                ELSE 'invalid'
              END AS status,
              CASE
                WHEN g.locked_until > ? THEN MAX(1, (g.locked_until - ? + 999) / 1000)
                ELSE 0
              END AS retry_after
            FROM qlwq_admin_guard g
            WHERE g.id = 1`,
      params: [auditClaimId, nowMs, nowMs, nowMs]
    }
  ];

  return { statements, resultIndex: statements.length - 1 };
}

export function createAdminD1Client(
  config,
  { fetchImpl = globalThis.fetch, apiBase = DEFAULT_API_BASE, timeoutMs = DEFAULT_TIMEOUT_MS } = {}
) {
  if (!config || !config.accountId || !config.databaseId || !config.apiToken) {
    throw new Error('createAdminD1Client requires accountId, databaseId and apiToken');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('createAdminD1Client requires fetch');
  }
  const base = String(apiBase || DEFAULT_API_BASE).replace(/\/+$/, '');
  const endpoint = `${base}/accounts/${encodeURIComponent(config.accountId)}/d1/database/${encodeURIComponent(config.databaseId)}/query`;

  return {
    async verifyCode({ nowMs, matchedMinute = null, codeHash = null }) {
      const { statements, resultIndex } = buildAdminD1Batch({
        nowMs,
        matchedMinute,
        codeHash,
        claimId: newOpaqueToken()
      });

      let response;
      try {
        const signal =
          typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(timeoutMs)
            : undefined;
        response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.apiToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ batch: statements }),
          signal
        });
      } catch (err) {
        console.error('[cloud-save] admin d1 request failed', err && err.name ? err.name : 'Error');
        throw unavailable();
      }

      let payload;
      try {
        payload = await response.json();
      } catch (err) {
        console.error('[cloud-save] admin d1 response was not JSON');
        throw unavailable();
      }

      if (
        !response.ok ||
        !payload ||
        payload.success !== true ||
        !Array.isArray(payload.result) ||
        payload.result.length !== statements.length
      ) {
        const code = payload && Array.isArray(payload.errors) && payload.errors[0] ? payload.errors[0].code : response.status;
        console.error('[cloud-save] admin d1 query failed', code || 'Error');
        throw unavailable();
      }

      for (const item of payload.result) {
        if (!item || item.success !== true) {
          console.error('[cloud-save] admin d1 batch statement failed');
          throw unavailable();
        }
      }

      const row = payload.result[resultIndex] && payload.result[resultIndex].results
        ? payload.result[resultIndex].results[0]
        : null;
      if (
        !row ||
        typeof row !== 'object' ||
        !['ok', 'locked', 'invalid'].includes(row.status)
      ) {
        console.error('[cloud-save] admin d1 batch returned an unexpected result');
        throw unavailable();
      }

      return {
        status: row.status,
        retryAfter: row.status === 'locked' ? Math.max(1, Math.ceil(Number(row.retry_after) || 0)) : 0
      };
    }
  };
}
