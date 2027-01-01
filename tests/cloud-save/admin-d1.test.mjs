import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { MemoryStore } from './helpers.mjs';
import { CloudSaveService } from '../../cloud-functions/lib/cloud-save/service.js';
import {
  buildAdminD1Batch,
  createAdminD1Client,
  parseAdminD1Config
} from '../../cloud-functions/lib/cloud-save/admin-d1.js';
import {
  adminCodeForMinute,
  sha256Hex
} from '../../cloud-functions/lib/cloud-save/crypto.js';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch (err) {
  DatabaseSync = null;
}

const SCHEMA_SQL = fs.readFileSync(
  new URL('../../cloud-functions/sql/admin-d1.sql', import.meta.url),
  'utf8'
);
const BASE_TIME = Date.parse('2026-12-26T10:36:00+08:00');
const MINUTE = 60 * 1000;
const CODE_CONFIG = { mul: 7, add: 2 };
const ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
const DATABASE_ID = '11111111-2222-3333-4444-555555555555';
const API_TOKEN = 'd1-test-token-0123456789abcdef';
const JWT_SECRET = 'test-admin-jwt-secret-0123456789abcdef';

function wrongCodeFor(nowMs) {
  const minute = Math.floor(nowMs / MINUTE);
  const forbidden = new Set([
    adminCodeForMinute(minute, CODE_CONFIG),
    adminCodeForMinute(minute - 1, CODE_CONFIG)
  ]);
  for (let i = 0; i < 100; i += 1) {
    const candidate = String(i).padStart(2, '0');
    if (!forbidden.has(candidate)) return candidate;
  }
  throw new Error('no wrong code available');
}

function executeBatch(db, statements) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const results = statements.map(({ sql, params = [] }) => {
      const statement = db.prepare(sql);
      if (/^\s*SELECT\b/i.test(sql)) {
        const rows = statement.all(...params).map(row => ({ ...row }));
        return { success: true, results: rows, meta: { changes: 0 } };
      }
      const info = statement.run(...params);
      return { success: true, results: [], meta: { changes: Number(info.changes) } };
    });
    db.exec('COMMIT');
    return results;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

async function startFakeD1Api(db) {
  const calls = [];
  const state = { responder: null };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch (err) { body = raw; }
    const call = {
      method: req.method,
      url: req.url,
      authorization: req.headers.authorization,
      body
    };
    calls.push(call);

    let reply;
    if (state.responder) {
      reply = state.responder(call);
    } else {
      const results = executeBatch(db, body.batch);
      reply = {
        status: 200,
        body: { success: true, errors: [], messages: [], result: results }
      };
    }
    res.statusCode = reply.status || 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(reply.body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    calls,
    state,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

function makeService(api, nowRef, extraEnv = {}) {
  const store = new MemoryStore();
  const adminD1 = createAdminD1Client(
    { accountId: ACCOUNT_ID, databaseId: DATABASE_ID, apiToken: API_TOKEN },
    { apiBase: api.url }
  );
  const env = {
    QLWQ_ADMIN_MUL: '7',
    QLWQ_ADMIN_ADD: '2',
    QLWQ_ADMIN_JWT_SECRET: JWT_SECRET,
    QLWQ_D1_ACCOUNT_ID: ACCOUNT_ID,
    QLWQ_D1_DATABASE_ID: DATABASE_ID,
    QLWQ_D1_API_TOKEN: API_TOKEN,
    ...extraEnv
  };
  return {
    store,
    service: new CloudSaveService({ store, env, now: () => nowRef.value, adminD1 })
  };
}

function failureCount(db) {
  return db.prepare('SELECT COUNT(*) AS count FROM qlwq_admin_failures').get().count;
}

function usedCodeCount(db) {
  return db.prepare('SELECT COUNT(*) AS count FROM qlwq_admin_used_codes').get().count;
}

test('admin verify uses D1 batch atomically and maps ok/locked/invalid', { skip: !DatabaseSync }, async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  const api = await startFakeD1Api(db);
  const nowRef = { value: BASE_TIME };
  const { store, service } = makeService(api, nowRef);
  const minute = Math.floor(BASE_TIME / MINUTE);
  const code = adminCodeForMinute(minute, CODE_CONFIG);

  try {
    // 预置一条 24 小时前的旧记录，确认成功路径会自动清理
    db.prepare(
      'INSERT INTO qlwq_admin_used_codes (window_minute, code_hash, used_at, claim_id) VALUES (?, ?, ?, ?)'
    ).run(minute - 1441, 'old-hash', 0, 'old-claim');

    assert.equal(await service.verifyAdminCode(code), true);
    assert.equal(api.calls.length, 1);
    const first = api.calls[0];
    assert.equal(first.method, 'POST');
    assert.equal(first.url, `/accounts/${ACCOUNT_ID}/d1/database/${DATABASE_ID}/query`);
    assert.equal(first.authorization, `Bearer ${API_TOKEN}`);
    assert.equal(first.body.batch.length, 7);
    assert.ok(!Array.from(store.map.keys()).some(key => key.startsWith('v1/admin/')));
    assert.equal(usedCodeCount(db), 1);
    const used = db.prepare('SELECT * FROM qlwq_admin_used_codes').get();
    assert.equal(used.window_minute, minute);
    assert.equal(used.code_hash, sha256Hex(code));
    assert.equal(failureCount(db), 0);

    // 同一动态码重放失败，并计一次失败
    await assert.rejects(() => service.verifyAdminCode(code), err => {
      assert.equal(err.status, 403);
      assert.equal(err.code, 'invalid_admin_code');
      return true;
    });
    assert.equal(usedCodeCount(db), 1);
    assert.equal(failureCount(db), 1);

    // 下一分钟的码成功，会清空失败记录
    nowRef.value = BASE_TIME + MINUTE;
    const nextCode = adminCodeForMinute(minute + 1, CODE_CONFIG);
    assert.equal(await service.verifyAdminCode(nextCode), true);
    assert.equal(failureCount(db), 0);
    assert.equal(usedCodeCount(db), 2);

    // 连续错误 5 次触发 30 分钟锁定；第 5 次起返回 429
    const bad = wrongCodeFor(nowRef.value);
    for (let i = 0; i < 4; i += 1) {
      await assert.rejects(() => service.verifyAdminCode(bad), err => err.status === 403);
    }
    await assert.rejects(() => service.verifyAdminCode(bad), err => {
      assert.equal(err.status, 429);
      assert.equal(err.code, 'admin_locked');
      assert.ok(err.retryAfter > 0);
      return true;
    });
    const locked = db.prepare('SELECT locked_until FROM qlwq_admin_guard WHERE id = 1').get();
    assert.ok(locked.locked_until > nowRef.value);

    // 锁定期间正确码也拒绝，且不会写入已用记录
    const currentCode = adminCodeForMinute(Math.floor(nowRef.value / MINUTE), CODE_CONFIG);
    await assert.rejects(() => service.verifyAdminCode(currentCode), err => {
      assert.equal(err.status, 429);
      assert.ok(err.retryAfter > 0);
      return true;
    });
    assert.equal(usedCodeCount(db), 2);

    // 锁定到期后，旧的失败记录已超出 10 分钟窗口，可以重新成功
    nowRef.value += 30 * MINUTE;
    const afterCode = adminCodeForMinute(Math.floor(nowRef.value / MINUTE), CODE_CONFIG);
    assert.equal(await service.verifyAdminCode(afterCode), true);
    assert.equal(failureCount(db), 0);
  } finally {
    await api.close();
    db.close();
  }
});

test('concurrent D1 admin failures cannot bypass the 5 attempt lock', { skip: !DatabaseSync }, async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  const api = await startFakeD1Api(db);
  const nowRef = { value: BASE_TIME };
  const { service } = makeService(api, nowRef);
  const bad = wrongCodeFor(nowRef.value);

  try {
    const settled = await Promise.allSettled(
      Array.from({ length: 20 }, () => service.verifyAdminCode(bad))
    );
    const invalid = settled.filter(item => item.status === 'rejected' && item.reason.status === 403);
    const locked = settled.filter(item => item.status === 'rejected' && item.reason.status === 429);
    assert.equal(invalid.length, 4);
    assert.equal(locked.length, 16);
    assert.equal(failureCount(db), 5);
    const guard = db.prepare('SELECT locked_until FROM qlwq_admin_guard WHERE id = 1').get();
    assert.ok(guard.locked_until > nowRef.value);
  } finally {
    await api.close();
    db.close();
  }
});

test('concurrent D1 requests consume the same admin code once', { skip: !DatabaseSync }, async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  const api = await startFakeD1Api(db);
  const nowRef = { value: BASE_TIME };
  const { service } = makeService(api, nowRef);
  const code = adminCodeForMinute(Math.floor(BASE_TIME / MINUTE), CODE_CONFIG);

  try {
    const settled = await Promise.allSettled([
      service.verifyAdminCode(code),
      service.verifyAdminCode(code),
      service.verifyAdminCode(code)
    ]);
    const ok = settled.filter(item => item.status === 'fulfilled');
    const invalid = settled.filter(item => item.status === 'rejected' && item.reason.status === 403);
    assert.equal(ok.length, 1);
    assert.equal(invalid.length, 2);
    assert.equal(usedCodeCount(db), 1);
  } finally {
    await api.close();
    db.close();
  }
});

test('admin D1 errors surface as 503 without using Blob fallback', { skip: !DatabaseSync }, async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  const api = await startFakeD1Api(db);
  const nowRef = { value: BASE_TIME };
  const { store, service } = makeService(api, nowRef);
  const code = adminCodeForMinute(Math.floor(BASE_TIME / MINUTE), CODE_CONFIG);
  const replies = [
    { status: 500, body: { success: false, errors: [{ code: 7403, message: 'down' }] } },
    { status: 200, body: { success: false, errors: [{ code: 7500, message: 'bad sql' }] } },
    { status: 200, body: { success: true, result: [] } },
    {
      status: 200,
      body: {
        success: true,
        result: Array.from({ length: 7 }, () => ({ success: true, results: [] }))
      }
    }
  ];
  api.state.responder = () => replies.shift();

  try {
    for (let i = 0; i < 4; i += 1) {
      await assert.rejects(() => service.verifyAdminCode(code), err => {
        assert.equal(err.status, 503);
        assert.equal(err.code, 'admin_store_unavailable');
        return true;
      });
    }
    assert.equal(api.calls.length, 4);
    assert.equal(store.map.size, 0);
    assert.equal(usedCodeCount(db), 0);
  } finally {
    await api.close();
    db.close();
  }
});

test('admin D1 network failure and partial config are rejected', async () => {
  assert.equal(parseAdminD1Config({}), null);
  assert.deepEqual(
    parseAdminD1Config({
      QLWQ_D1_ACCOUNT_ID: ACCOUNT_ID,
      QLWQ_D1_DATABASE_ID: DATABASE_ID,
      QLWQ_D1_API_TOKEN: API_TOKEN
    }),
    { accountId: ACCOUNT_ID, databaseId: DATABASE_ID, apiToken: API_TOKEN }
  );
  assert.throws(
    () => parseAdminD1Config({ QLWQ_D1_ACCOUNT_ID: ACCOUNT_ID }),
    err => err.status === 503 && err.code === 'admin_store_misconfigured'
  );
  assert.throws(
    () => parseAdminD1Config({
      QLWQ_D1_ACCOUNT_ID: ACCOUNT_ID,
      QLWQ_D1_DATABASE_ID: 'not-a-uuid',
      QLWQ_D1_API_TOKEN: API_TOKEN
    }),
    err => err.status === 503 && err.code === 'admin_store_misconfigured'
  );

  const nowRef = { value: BASE_TIME };
  const store = new MemoryStore();
  const partialService = new CloudSaveService({
    store,
    env: { QLWQ_ADMIN_MUL: '7', QLWQ_ADMIN_ADD: '2', QLWQ_D1_ACCOUNT_ID: ACCOUNT_ID },
    now: () => nowRef.value
  });
  const code = adminCodeForMinute(Math.floor(BASE_TIME / MINUTE), CODE_CONFIG);
  await assert.rejects(() => partialService.verifyAdminCode(code), err => {
    assert.equal(err.status, 503);
    assert.equal(err.code, 'admin_store_misconfigured');
    return true;
  });
  assert.equal(store.map.size, 0);

  const failing = new CloudSaveService({
    store: new MemoryStore(),
    env: { QLWQ_ADMIN_MUL: '7', QLWQ_ADMIN_ADD: '2' },
    now: () => nowRef.value,
    adminD1: createAdminD1Client(
      { accountId: ACCOUNT_ID, databaseId: DATABASE_ID, apiToken: API_TOKEN },
      { fetchImpl: async () => { throw new Error('network down'); } }
    )
  });
  await assert.rejects(() => failing.verifyAdminCode(code), err => {
    assert.equal(err.status, 503);
    assert.equal(err.code, 'admin_store_unavailable');
    return true;
  });
});

test('buildAdminD1Batch sends null code fields when code did not match', () => {
  const batch = buildAdminD1Batch({
    nowMs: BASE_TIME,
    matchedMinute: null,
    codeHash: null,
    claimId: 'claim-1'
  });
  assert.equal(batch.statements.length, 7);
  assert.deepEqual(batch.statements[0].params.slice(0, 2), [null, null]);
  assert.equal(batch.statements[0].params[4], 0);
  assert.equal(batch.resultIndex, 6);
});
