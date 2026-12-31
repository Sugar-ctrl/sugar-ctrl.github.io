import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from './helpers.mjs';
import { CloudSaveService } from '../../cloud-functions/lib/cloud-save/service.js';
import {
  adminCodeForMinute,
  hashPassword,
  verifyPassword
} from '../../cloud-functions/lib/cloud-save/crypto.js';
import { ADMIN_SESSION_TTL_MS, STORE_NAME, resolveStoreName } from '../../cloud-functions/lib/cloud-save/config.js';

const JWT_SECRET = 'test-admin-jwt-secret-0123456789abcdef';
const ENV = {
  QLWQ_ADMIN_MUL: '7',
  QLWQ_ADMIN_ADD: '2',
  QLWQ_ADMIN_JWT_SECRET: JWT_SECRET
};
const BASE_TIME = Date.parse('2026-12-26T10:36:00+08:00');
const MINUTE = 60 * 1000;

function makeService(nowRef, env = ENV) {
  const store = new MemoryStore();
  const service = new CloudSaveService({ store, env, now: () => nowRef.value });
  return { store, service };
}

test('password hash and verify', async () => {
  const encoded = await hashPassword('correct horse battery');
  assert.match(encoded, /^scrypt\$/);
  assert.equal(await verifyPassword('correct horse battery', encoded), true);
  assert.equal(await verifyPassword('wrong password', encoded), false);
});

test('store name defaults safely and supports preview override', () => {
  assert.equal(resolveStoreName({}), STORE_NAME);
  assert.equal(resolveStoreName({ QLWQ_CLOUD_STORE_NAME: '  ' }), STORE_NAME);
  assert.equal(
    resolveStoreName({ QLWQ_CLOUD_STORE_NAME: ' qlwq-cloud-save-preview ' }),
    'qlwq-cloud-save-preview'
  );
  for (const bad of ['../other', 'a/b', '-bad', 'x'.repeat(65)]) {
    assert.throws(
      () => resolveStoreName({ QLWQ_CLOUD_STORE_NAME: bad }),
      err => err.status === 503 && err.code === 'store_misconfigured'
    );
  }
});

test('admin code uses UTC+8 date, hour and minute', () => {
  const time = Date.parse('2025-12-31T16:30:00Z'); // 2026-01-01 00:30 UTC+8
  const minute = Math.floor(time / MINUTE);
  assert.equal(adminCodeForMinute(minute, { mul: 7, add: 2 }), '19');

  const time2 = Date.parse('2026-12-26T10:36:00+08:00');
  const minute2 = Math.floor(time2 / MINUTE);
  assert.equal(adminCodeForMinute(minute2, { mul: 3, add: 1 }), '17');
});

test('admin code is single use and advances with UTC+8 minute', async () => {
  const nowRef = { value: BASE_TIME };
  const { service } = makeService(nowRef);
  const minute = Math.floor(BASE_TIME / MINUTE);
  const code = adminCodeForMinute(minute, { mul: 7, add: 2 });

  await service.verifyAdminCode(code);
  await assert.rejects(() => service.verifyAdminCode(code), /动态码错误或已失效/);

  nowRef.value = BASE_TIME + MINUTE;
  const nextCode = adminCodeForMinute(minute + 1, { mul: 7, add: 2 });
  await service.verifyAdminCode(nextCode);
});

test('admin code with colliding adjacent minutes cannot be replayed into the other window', async () => {
  // 10:59 与 11:00 在 UTC+8 下：(26+10+59)%100=95，(26+11+0)%100=37；
  // 乘数 50 时两者都得到 50。
  const nowRef = { value: Date.parse('2026-12-26T11:00:10+08:00') };
  const { service } = makeService(nowRef, { QLWQ_ADMIN_MUL: '50', QLWQ_ADMIN_ADD: '0' });
  const minute = Math.floor(nowRef.value / MINUTE);
  assert.equal(adminCodeForMinute(minute, { mul: 50, add: 0 }), '50');
  assert.equal(adminCodeForMinute(minute - 1, { mul: 50, add: 0 }), '50');

  await service.verifyAdminCode('50');
  await assert.rejects(() => service.verifyAdminCode('50'), err => err.status === 403);
});

test('admin code failure locks all verification temporarily', async () => {
  const nowRef = { value: BASE_TIME };
  const { service } = makeService(nowRef);
  for (let i = 0; i < 5; i += 1) {
    await assert.rejects(() => service.verifyAdminCode('00'), err => err.status === 403);
  }
  const currentCode = adminCodeForMinute(Math.floor(nowRef.value / MINUTE), { mul: 7, add: 2 });
  await assert.rejects(() => service.verifyAdminCode(currentCode), err => {
    assert.equal(err.status, 429);
    assert.ok(err.retryAfter > 0);
    return true;
  });

  nowRef.value += 30 * MINUTE;
  const afterLock = adminCodeForMinute(Math.floor(nowRef.value / MINUTE), { mul: 7, add: 2 });
  await service.verifyAdminCode(afterLock);
});

test('admin auth is disabled without configured multiplier and addend', async () => {
  const nowRef = { value: BASE_TIME };
  const { service } = makeService(nowRef, {});
  await assert.rejects(() => service.verifyAdminCode('17'), err => err.status === 503);
});

test('admin credential lasts 10 minutes and cannot be renewed', async () => {
  const nowRef = { value: BASE_TIME };
  const { store, service } = makeService(nowRef);
  const code = adminCodeForMinute(Math.floor(BASE_TIME / MINUTE), { mul: 7, add: 2 });
  const session = await service.issueAdminSession(code);

  assert.equal(ADMIN_SESSION_TTL_MS, 10 * MINUTE);
  assert.equal(session.expiresIn, 10 * 60);
  assert.equal(session.expiresAt, new Date(BASE_TIME + 10 * MINUTE).toISOString());
  assert.match(session.token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  // 无状态 JWT：不写入服务端会话记录，也不把原始凭证写入 Blob
  const keys = Array.from(store.map.keys());
  assert.ok(!keys.some(key => key.startsWith('v1/admin/sessions/')));
  assert.ok(!keys.some(key => key.includes(session.token)));
  const payload = JSON.parse(Buffer.from(session.token.split('.')[1], 'base64url').toString('utf8'));
  assert.equal(payload.exp, Math.floor(BASE_TIME / 1000) + 600);
  assert.equal(payload.iat, Math.floor(BASE_TIME / 1000));

  const first = await service.authenticateAdmin(session.token);
  assert.equal(first.expiresAt, session.expiresAt);

  // 多次使用都不续期
  nowRef.value = BASE_TIME + 5 * MINUTE;
  const midway = await service.authenticateAdmin(session.token);
  assert.equal(midway.expiresAt, session.expiresAt);
  assert.equal(midway.expiresIn, 5 * 60);

  nowRef.value = BASE_TIME + 10 * MINUTE - 1;
  const lastMoment = await service.authenticateAdmin(session.token);
  assert.equal(lastMoment.expiresAt, session.expiresAt);

  nowRef.value = BASE_TIME + 10 * MINUTE;
  assert.equal(await service.authenticateAdmin(session.token), null);

  assert.equal(await service.authenticateAdmin('short'), null);
  assert.equal(await service.authenticateAdmin(undefined), null);
});

test('admin JWT rejects tampering, wrong secrets, missing secret and non-HS256 headers', async () => {
  const nowRef = { value: BASE_TIME };
  const { service } = makeService(nowRef);
  const code = adminCodeForMinute(Math.floor(BASE_TIME / MINUTE), { mul: 7, add: 2 });
  const session = await service.issueAdminSession(code);
  const [header, payload, signature] = session.token.split('.');

  const forgedPayload = Buffer.from(JSON.stringify({
    iat: Math.floor(BASE_TIME / 1000),
    exp: Math.floor(BASE_TIME / 1000) + 3600
  })).toString('base64url');
  assert.equal(await service.authenticateAdmin(`${header}.${forgedPayload}.${signature}`), null);

  const forgedHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  assert.equal(await service.authenticateAdmin(`${forgedHeader}.${payload}.${signature}`), null);
  assert.equal(await service.authenticateAdmin(`${header}.${payload}.`), null);

  const other = makeService(nowRef, {
    QLWQ_ADMIN_MUL: '7',
    QLWQ_ADMIN_ADD: '2',
    QLWQ_ADMIN_JWT_SECRET: 'another-admin-jwt-secret-0123456789abcdef'
  });
  assert.equal(await other.service.authenticateAdmin(session.token), null);

  const missingSecret = makeService(nowRef, { QLWQ_ADMIN_MUL: '7', QLWQ_ADMIN_ADD: '2' });
  await assert.rejects(
    () => missingSecret.service.issueAdminSession(
      adminCodeForMinute(Math.floor(BASE_TIME / MINUTE), { mul: 7, add: 2 })
    ),
    err => err.status === 503 && err.code === 'admin_not_configured'
  );
  await assert.rejects(
    () => missingSecret.service.authenticateAdmin(session.token),
    err => err.status === 503 && err.code === 'admin_not_configured'
  );
  const shortSecret = makeService(nowRef, {
    QLWQ_ADMIN_MUL: '7',
    QLWQ_ADMIN_ADD: '2',
    QLWQ_ADMIN_JWT_SECRET: 'too-short'
  });
  await assert.rejects(
    () => shortSecret.service.issueAdminSession(
      adminCodeForMinute(Math.floor(BASE_TIME / MINUTE), { mul: 7, add: 2 })
    ),
    err => err.status === 503 && err.code === 'admin_not_configured'
  );
});

test('issuing an admin credential consumes the dynamic code once', async () => {
  const nowRef = { value: BASE_TIME };
  const { service } = makeService(nowRef);
  const code = adminCodeForMinute(Math.floor(BASE_TIME / MINUTE), { mul: 7, add: 2 });
  const session = await service.issueAdminSession(code);
  assert.ok(await service.authenticateAdmin(session.token));
  await assert.rejects(() => service.issueAdminSession(code), err => err.status === 403);
});

test('login, sessions, password reset and disabling', async () => {
  const nowRef = { value: BASE_TIME };
  const { service } = makeService(nowRef);
  await service.adminCreateUser({ username: 'Alice', password: 'alice-password' });
  await assert.rejects(
    () => service.adminCreateUser({ username: 'alice', password: 'another-password' }),
    err => err.status === 409
  );

  await assert.rejects(() => service.login('alice', 'bad-password'), err => err.status === 401);
  const login = await service.login('ALICE', 'alice-password');
  assert.equal(login.username, 'alice');
  const session = await service.authenticate(login.token);
  assert.equal(session.username, 'alice');

  await service.adminResetPassword({ username: 'alice', password: 'new-password-123' });
  assert.equal(await service.authenticate(login.token), null);
  await assert.rejects(() => service.login('alice', 'alice-password'), err => err.status === 401);
  const second = await service.login('alice', 'new-password-123');
  assert.ok(await service.authenticate(second.token));

  await service.adminSetDisabled({ username: 'alice', disabled: true });
  assert.equal(await service.authenticate(second.token), null);
  await assert.rejects(() => service.login('alice', 'new-password-123'), err => err.status === 401);
});

test('save revision conflict, metadata, slots and deletion', async () => {
  const nowRef = { value: BASE_TIME };
  const { service } = makeService(nowRef);
  await service.adminCreateUser({ username: 'bob', password: 'bob-password' });

  assert.equal(await service.getSave('bob', 'main', true), null);
  const first = await service.putSave('bob', 'main', { game: 'chess', moves: [] }, 0);
  assert.equal(first.rev, 1);
  assert.equal(first.game, 'chess');

  await assert.rejects(
    () => service.putSave('bob', 'main', { game: 'chess', moves: ['e4'] }, 0),
    err => {
      assert.equal(err.status, 409);
      assert.equal(err.meta.rev, 1);
      return true;
    }
  );

  const second = await service.putSave('bob', 'main', { game: 'chess', moves: ['e4'] }, 1);
  assert.equal(second.rev, 2);
  const full = await service.getSave('bob', 'main');
  assert.deepEqual(full.state, { game: 'chess', moves: ['e4'] });
  assert.equal(full.meta.rev, 2);

  await service.putSave('bob', 'side-slot', { game: 'go', board: [] }, 0);
  const listed = await service.listSaves('bob');
  assert.deepEqual(listed.map(item => item.slot).sort(), ['main', 'side-slot']);

  await assert.rejects(
    () => service.putSave('bob', 'bad/slot', { game: 'go' }, 0),
    err => err.status === 400
  );
  await assert.rejects(
    () => service.putSave('bob', 'main', { game: 'go', blob: 'x'.repeat(513 * 1024) }, 2),
    err => err.status === 413
  );
  await assert.rejects(
    () => service.putSave('bob', 'main', { moves: [] }, 2),
    err => err.status === 400
  );

  await service.deleteSave('bob', 'main');
  assert.equal(await service.getSave('bob', 'main'), null);
  await assert.rejects(
    () => service.putSave('bob', 'main', { game: 'chess' }, 2),
    err => {
      assert.equal(err.status, 409);
      assert.equal(err.meta, null);
      return true;
    }
  );
});

test('login locks after repeated failures and unlocks after the lock window', async () => {
  const nowRef = { value: BASE_TIME };
  const { service } = makeService(nowRef);
  await service.adminCreateUser({ username: 'frank', password: 'frank-password' });

  for (let i = 0; i < 8; i += 1) {
    await assert.rejects(() => service.login('frank', 'wrong-password'), err => err.status === 401);
  }
  await assert.rejects(() => service.login('frank', 'frank-password'), err => {
    assert.equal(err.status, 429);
    assert.ok(err.retryAfter > 0 && err.retryAfter <= 300);
    return true;
  });

  nowRef.value += 5 * MINUTE;
  const login = await service.login('frank', 'frank-password');
  assert.ok(await service.authenticate(login.token));
});

test('failed login does not rewrite the user record', async () => {
  const nowRef = { value: BASE_TIME };
  const { store, service } = makeService(nowRef);
  await service.adminCreateUser({ username: 'dave', password: 'dave-password' });
  const userKey = 'v1/users/dave.json';
  const before = await store.get(userKey, { type: 'json' });

  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(() => service.login('dave', 'wrong-password'), err => err.status === 401);
  }
  const after = await store.get(userKey, { type: 'json' });
  assert.deepEqual(after, before);
  const guard = await store.get('v1/login-guards/dave.json', { type: 'json' });
  assert.equal(guard.failedAttempts, 3);

  const ok = await service.login('dave', 'dave-password');
  assert.ok(ok.token);
  assert.equal(await store.get('v1/login-guards/dave.json', { type: 'json' }), null);
});

test('admin clear saves keeps the account', async () => {
  const nowRef = { value: BASE_TIME };
  const { service } = makeService(nowRef);
  await service.adminCreateUser({ username: 'erin', password: 'erin-password' });
  const login = await service.login('erin', 'erin-password');
  await service.putSave('erin', 'main', { game: 'chess' }, 0);
  await service.putSave('erin', 'side', { game: 'go' }, 0);

  const result = await service.adminClearSaves({ username: 'erin' });
  assert.equal(result.deletedSaves, 2);
  assert.deepEqual(await service.listSaves('erin'), []);
  assert.ok(await service.authenticate(login.token));
});

test('admin delete purges saves, sessions and login guards', async () => {
  const nowRef = { value: BASE_TIME };
  const { store, service } = makeService(nowRef);
  await service.adminCreateUser({ username: 'carol', password: 'carol-password' });
  const login = await service.login('carol', 'carol-password');
  await service.putSave('carol', 'main', { game: 'gomoku' }, 0);
  await assert.rejects(() => service.login('carol', 'wrong-password'), err => err.status === 401);
  assert.ok(await store.get('v1/login-guards/carol.json', { type: 'json' }));

  const deleted = await service.adminDeleteUser({ username: 'carol' });
  assert.equal(deleted.deletedSaves, 1);
  assert.equal(await service.authenticate(login.token), null);
  assert.equal(await service.getUser('carol'), null);
  assert.equal(await service.getSave('carol', 'main', true), null);
  assert.equal(await store.get('v1/login-guards/carol.json', { type: 'json' }), null);
  const users = await service.adminListUsers();
  assert.deepEqual(users, []);
});
