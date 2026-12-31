import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from './helpers.mjs';
import { handleCloudSaveRequest } from '../../cloud-functions/lib/cloud-save/app.js';
import { handleCloudSaveAdminRequest } from '../../cloud-functions/lib/cloud-save/admin-app.js';
import { adminCodeForMinute } from '../../cloud-functions/lib/cloud-save/crypto.js';

const ENV = {
  QLWQ_ADMIN_MUL: '7',
  QLWQ_ADMIN_ADD: '2',
  QLWQ_ADMIN_JWT_SECRET: 'test-admin-jwt-secret-0123456789abcdef',
  QLWQ_CLOUD_ALLOWED_ORIGINS: 'http://localhost:8000'
};
const MINUTE = 60 * 1000;
const START = Date.parse('2026-12-26T10:36:00+08:00');

function createClient(env = ENV) {
  const store = new MemoryStore();
  const nowRef = { value: START };
  const options = { store, now: () => nowRef.value };

  async function api(method, path, { body, cookie, origin, csrf = true } = {}) {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = cookie;
    if (origin) headers.origin = origin;
    if (csrf && method !== 'GET' && method !== 'OPTIONS') headers['x-qlwq-csrf'] = '1';
    const request = new Request('https://e.qlwq.xyz' + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const response = await handleCloudSaveRequest({ request, env, uuid: 'test' }, options);
    let data = null;
    if ((response.headers.get('content-type') || '').includes('application/json')) {
      data = await response.json();
    }
    return { response, data };
  }

  async function admin(action, payload = {}, { code, token, origin, csrf = true } = {}) {
    const headers = { 'content-type': 'application/json' };
    if (code !== undefined) headers['x-qlwq-admin-code'] = code;
    if (token !== undefined) headers['x-qlwq-admin-token'] = token;
    if (origin) headers.origin = origin;
    if (origin && csrf) headers['x-qlwq-csrf'] = '1';
    const request = new Request('https://e.qlwq.xyz/api/cloud-save-admin', {
      method: 'POST',
      headers,
      body: JSON.stringify({ action, ...payload })
    });
    const response = await handleCloudSaveAdminRequest({ request, env, uuid: 'admin-test' }, options);
    let data = null;
    if ((response.headers.get('content-type') || '').includes('application/json')) {
      data = await response.json();
    }
    return { response, data };
  }

  async function adminOptions(origin, method = 'POST') {
    const headers = { origin };
    if (method !== 'OPTIONS') headers['x-qlwq-csrf'] = '1';
    const request = new Request('https://e.qlwq.xyz/api/cloud-save-admin', {
      method: 'OPTIONS',
      headers
    });
    const response = await handleCloudSaveAdminRequest({ request, env, uuid: 'admin-test' }, options);
    return { response };
  }

  return { store, nowRef, api, admin, adminOptions };
}

function currentAdminCode(nowRef, config = { mul: 7, add: 2 }) {
  return adminCodeForMinute(Math.floor(nowRef.value / MINUTE), config);
}

function cookieFrom(response) {
  const raw = response.headers.get('set-cookie') || '';
  const match = /qlwq_cloud_sid=([^;]+)/.exec(raw);
  return match ? `qlwq_cloud_sid=${match[1]}` : '';
}

async function loginAdmin(client, options = {}) {
  const code = options.code || currentAdminCode(client.nowRef);
  const login = await client.admin('auth.login', {}, { ...options, code });
  assert.equal(login.response.status, 200);
  assert.equal(login.data.ok, true);
  assert.equal(login.data.expiresIn, 600);
  return login;
}

test('admin login exchanges the dynamic code for a 10 minute non-renewable credential', async () => {
  const client = createClient();
  const { admin, nowRef } = client;

  const missing = await admin('users.list');
  assert.equal(missing.response.status, 401);
  assert.equal(missing.data.error, 'admin_auth_required');

  const code = currentAdminCode(nowRef);
  const login = await loginAdmin(client, { code });
  const token = login.data.token;
  assert.ok(token.length >= 32);
  assert.equal(login.data.expiresAt, new Date(START + 10 * MINUTE).toISOString());

  // 动态码换到凭证后立即被消费，不能再次登录
  const replay = await admin('auth.login', {}, { code });
  assert.equal(replay.response.status, 403);
  assert.equal(replay.data.error, 'invalid_admin_code');

  // 正常操作只带凭证，不再需要动态码
  const list = await admin('users.list', {}, { token });
  assert.equal(list.response.status, 200);
  assert.deepEqual(list.data.users, []);
  assert.equal(list.data.adminExpiresAt, login.data.expiresAt);

  // 不带凭证、带旧动态码或伪造凭证都不能操作
  const noToken = await admin('users.list', {}, { code });
  assert.equal(noToken.response.status, 401);
  const badToken = await admin('users.list', {}, { token: 'x'.repeat(43) });
  assert.equal(badToken.response.status, 401);

  // 多次使用不续期：中途成功使用后过期时间保持不变
  nowRef.value = START + 5 * MINUTE;
  const midway = await admin('users.list', {}, { token });
  assert.equal(midway.response.status, 200);
  assert.equal(midway.data.adminExpiresAt, login.data.expiresAt);

  nowRef.value = START + 10 * MINUTE - 1;
  const almostExpired = await admin('users.list', {}, { token });
  assert.equal(almostExpired.response.status, 200);
  assert.equal(almostExpired.data.adminExpiresAt, login.data.expiresAt);

  nowRef.value = START + 10 * MINUTE;
  const expired = await admin('users.list', {}, { token });
  assert.equal(expired.response.status, 401);
  assert.equal(expired.data.error, 'admin_auth_required');

  // 过期后必须用新的动态码重新验证，获得新的 10 分钟凭证
  const next = await loginAdmin(client);
  assert.notEqual(next.data.token, token);
  assert.equal(next.data.expiresAt, new Date(nowRef.value + 10 * MINUTE).toISOString());
  const afterRelogin = await admin('users.list', {}, { token: next.data.token });
  assert.equal(afterRelogin.response.status, 200);
});

test('admin endpoint allows allowlisted browser origins with CORS and CSRF checks', async () => {
  const client = createClient();
  const { admin, adminOptions, nowRef } = client;

  const preflight = await adminOptions('https://qlwq.xyz');
  assert.equal(preflight.response.status, 204);
  assert.equal(preflight.response.headers.get('access-control-allow-origin'), 'https://qlwq.xyz');
  assert.equal(preflight.response.headers.get('access-control-allow-credentials'), null);
  assert.match(preflight.response.headers.get('access-control-allow-methods'), /POST/);
  const allowHeaders = preflight.response.headers.get('access-control-allow-headers');
  assert.match(allowHeaders, /X-QLWQ-CSRF/);
  assert.match(allowHeaders, /X-QLWQ-Admin-Code/);
  assert.match(allowHeaders, /X-QLWQ-Admin-Token/);
  assert.match(preflight.response.headers.get('vary'), /Origin/);

  const deniedPreflight = await adminOptions('https://evil.example');
  assert.equal(deniedPreflight.response.status, 403);
  assert.equal(deniedPreflight.response.headers.get('access-control-allow-origin'), null);

  const denied = await admin('auth.login', {}, {
    code: currentAdminCode(nowRef),
    origin: 'https://evil.example'
  });
  assert.equal(denied.response.status, 403);
  assert.equal(denied.response.headers.get('access-control-allow-origin'), null);

  const noCsrf = await admin('auth.login', {}, {
    code: currentAdminCode(nowRef),
    origin: 'https://qlwq.xyz',
    csrf: false
  });
  assert.equal(noCsrf.response.status, 403);
  assert.equal(noCsrf.response.headers.get('access-control-allow-origin'), 'https://qlwq.xyz');

  const login = await admin('auth.login', {}, {
    code: currentAdminCode(nowRef),
    origin: 'https://qlwq.xyz'
  });
  assert.equal(login.response.status, 200);
  assert.equal(login.response.headers.get('access-control-allow-origin'), 'https://qlwq.xyz');
  assert.equal(login.response.headers.get('access-control-allow-credentials'), null);

  const token = login.data.token;
  const deniedOperation = await admin('users.list', {}, {
    token,
    origin: 'https://evil.example'
  });
  assert.equal(deniedOperation.response.status, 403);

  const operation = await admin('users.list', {}, {
    token,
    origin: 'https://qlwq.xyz'
  });
  assert.equal(operation.response.status, 200);
  assert.equal(operation.response.headers.get('access-control-allow-origin'), 'https://qlwq.xyz');
});

test('public API CSRF, CORS and session cookie flow', async () => {
  const client = createClient();
  const { api, admin, nowRef } = client;
  nowRef.value += 5 * MINUTE; // 重置管理员动态码失败计数与已使用窗口
  const login = await loginAdmin(client);
  const created = await admin('users.create', {
    username: 'alice',
    password: 'alice-password'
  }, { token: login.data.token });
  assert.equal(created.response.status, 200);

  const preflight = await api('OPTIONS', '/api/cloud-save/auth/login', { origin: 'https://qlwq.xyz' });
  assert.equal(preflight.response.status, 204);
  assert.equal(preflight.response.headers.get('access-control-allow-origin'), 'https://qlwq.xyz');
  assert.equal(preflight.response.headers.get('access-control-allow-credentials'), 'true');
  assert.match(preflight.response.headers.get('access-control-allow-headers'), /X-QLWQ-CSRF/);

  const badOrigin = await api('GET', '/api/cloud-save/auth/me', { origin: 'https://evil.example' });
  assert.equal(badOrigin.response.status, 403);
  assert.equal(badOrigin.response.headers.get('access-control-allow-origin'), null);

  const noCsrf = await api('POST', '/api/cloud-save/auth/login', {
    origin: 'https://qlwq.xyz',
    body: { username: 'alice', password: 'alice-password' },
    csrf: false
  });
  assert.equal(noCsrf.response.status, 403);

  const badLogin = await api('POST', '/api/cloud-save/auth/login', {
    origin: 'https://qlwq.xyz',
    body: { username: 'alice', password: 'wrong-password' }
  });
  assert.equal(badLogin.response.status, 401);
  assert.equal(badLogin.response.headers.get('cache-control'), 'no-store');

  const userLogin = await api('POST', '/api/cloud-save/auth/login', {
    origin: 'https://qlwq.xyz',
    body: { username: 'alice', password: 'alice-password' }
  });
  assert.equal(userLogin.response.status, 200);
  assert.equal(userLogin.response.headers.get('access-control-allow-origin'), 'https://qlwq.xyz');
  assert.equal(userLogin.response.headers.get('access-control-allow-credentials'), 'true');
  assert.equal(userLogin.response.headers.get('cache-control'), 'no-store');
  const rawCookie = userLogin.response.headers.get('set-cookie');
  assert.match(rawCookie, /HttpOnly/);
  assert.match(rawCookie, /SameSite=Lax/);
  assert.match(rawCookie, /Secure/);
  assert.match(rawCookie, /Path=\/api\/cloud-save/);
  const cookie = cookieFrom(userLogin.response);
  assert.ok(cookie);

  const me = await api('GET', '/api/cloud-save/auth/me', { cookie });
  assert.equal(me.response.status, 200);
  assert.equal(me.data.username, 'alice');

  const saveBody = { state: { game: 'chess', moves: ['e4', 'e5'] }, baseRev: 0 };
  const put = await api('PUT', '/api/cloud-save/saves/main', {
    cookie,
    origin: 'https://www.qlwq.xyz',
    body: saveBody
  });
  assert.equal(put.response.status, 200);
  assert.equal(put.data.meta.rev, 1);
  assert.equal(put.data.meta.game, 'chess');

  const conflict = await api('PUT', '/api/cloud-save/saves/main', {
    cookie,
    body: saveBody
  });
  assert.equal(conflict.response.status, 409);
  assert.equal(conflict.data.error, 'conflict');
  assert.equal(conflict.data.meta.rev, 1);

  const meta = await api('GET', '/api/cloud-save/saves/main?meta=1', { cookie });
  assert.equal(meta.data.exists, true);
  assert.equal(meta.data.meta.rev, 1);
  assert.equal(meta.data.state, undefined);

  const full = await api('GET', '/api/cloud-save/saves/main', { cookie });
  assert.equal(full.data.exists, true);
  assert.deepEqual(full.data.state, saveBody.state);

  const badSlot = await api('GET', '/api/cloud-save/saves/%E0%A4%A', { cookie });
  assert.equal(badSlot.response.status, 400);
  assert.equal(badSlot.data.error, 'invalid_slot');

  const listed = await api('GET', '/api/cloud-save/saves', { cookie });
  assert.equal(listed.data.saves.length, 1);

  const tooLarge = await api('PUT', '/api/cloud-save/saves/main', {
    cookie,
    body: { state: { game: 'chess', text: 'x'.repeat(520 * 1024) }, baseRev: 1 }
  });
  assert.equal(tooLarge.response.status, 413);

  const logout = await api('POST', '/api/cloud-save/auth/logout', { cookie, origin: 'https://e.qlwq.xyz' });
  assert.equal(logout.response.status, 200);
  assert.match(logout.response.headers.get('set-cookie'), /Max-Age=0/);

  const afterLogout = await api('GET', '/api/cloud-save/auth/me', { cookie });
  assert.equal(afterLogout.response.status, 401);
});

test('local development origin must be explicitly configured', async () => {
  const { api } = createClient();
  const allowed = await api('OPTIONS', '/api/cloud-save/auth/login', { origin: 'http://localhost:8000' });
  assert.equal(allowed.response.headers.get('access-control-allow-origin'), 'http://localhost:8000');
  const other = await api('OPTIONS', '/api/cloud-save/auth/login', { origin: 'http://localhost:8001' });
  assert.equal(other.response.status, 403);
});

test('preview custom domain origin can be explicitly allowlisted', async () => {
  const defaultClient = createClient();
  const denied = await defaultClient.api('OPTIONS', '/api/cloud-save/auth/login', {
    origin: 'https://qlwq7.qlwq.xyz'
  });
  assert.equal(denied.response.status, 403);

  const previewClient = createClient({
    QLWQ_ADMIN_MUL: '7',
    QLWQ_ADMIN_ADD: '2',
    QLWQ_CLOUD_ALLOWED_ORIGINS: 'https://qlwq7.qlwq.xyz'
  });
  const preflight = await previewClient.api('OPTIONS', '/api/cloud-save/auth/login', {
    origin: 'https://qlwq7.qlwq.xyz'
  });
  assert.equal(preflight.response.status, 204);
  assert.equal(
    preflight.response.headers.get('access-control-allow-origin'),
    'https://qlwq7.qlwq.xyz'
  );
  assert.equal(preflight.response.headers.get('access-control-allow-credentials'), 'true');

  const adminPreflight = await previewClient.adminOptions('https://qlwq7.qlwq.xyz');
  assert.equal(adminPreflight.response.status, 204);
  assert.equal(
    adminPreflight.response.headers.get('access-control-allow-origin'),
    'https://qlwq7.qlwq.xyz'
  );
});
