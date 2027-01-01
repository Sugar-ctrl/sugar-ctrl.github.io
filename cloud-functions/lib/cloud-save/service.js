import { HttpError, parseAdminConfig, parseAdminJwtSecret } from './config.js';
import { createAdminD1Client, parseAdminD1Config } from './admin-d1.js';
import {
  ADMIN_FAILURE_WINDOW_MS,
  ADMIN_LOCK_MS,
  ADMIN_MAX_FAILURES,
  ADMIN_SESSION_TTL_MS,
  LOGIN_LOCK_MS,
  LOGIN_MAX_FAILURES,
  MAX_STATE_BYTES,
  SESSION_TTL_MS
} from './config.js';
import {
  adminCodeForMinute,
  hashPassword,
  isAcceptablePassword,
  isValidSlot,
  newOpaqueToken,
  normalizeAdminCode,
  normalizeUsername,
  safeCodeEqual,
  sha256Hex,
  signAdminJwt,
  verifyAdminJwt,
  verifyAgainstDummy,
  verifyPassword
} from './crypto.js';

const USER_PREFIX = 'v1/users/';
const LOGIN_GUARD_PREFIX = 'v1/login-guards/';
const SESSION_PREFIX = 'v1/sessions/';
const SAVE_PREFIX = 'v1/saves/';
const ADMIN_GUARD_KEY = 'v1/admin/guard.json';
const ADMIN_USED_PREFIX = 'v1/admin/used/';

const userKey = username => `${USER_PREFIX}${username}.json`;
const loginGuardKey = username => `${LOGIN_GUARD_PREFIX}${username}.json`;
const sessionKey = token => `${SESSION_PREFIX}${sha256Hex(token)}.json`;
const saveKey = (username, slot) => `${SAVE_PREFIX}${username}/${slot}.json`;
const userSavesPrefix = username => `${SAVE_PREFIX}${username}/`;
const adminUsedKey = (windowMinute, code) => `${ADMIN_USED_PREFIX}${windowMinute}/${sha256Hex(code)}`;

function iso(ms) {
  return new Date(ms).toISOString();
}

function parseTime(value) {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? time : 0;
}

function publicMeta(record) {
  if (!record || typeof record !== 'object') return null;
  return {
    slot: record.slot,
    rev: record.rev,
    updatedAt: record.updatedAt,
    game: record.state && typeof record.state === 'object' ? record.state.game : undefined,
    size: record.size
  };
}

function publicUser(user, lockedUntil = null) {
  return {
    username: user.username,
    disabled: !!user.disabled,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    lockedUntil
  };
}

function validateState(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    throw new HttpError(400, 'invalid_state', '存档必须是 JSON 对象');
  }
  if (typeof state.game !== 'string' || !state.game.trim() || state.game.length > 100) {
    throw new HttpError(400, 'invalid_state', '存档缺少有效的 game 字段');
  }
  let serialized;
  try {
    serialized = JSON.stringify(state);
  } catch (err) {
    throw new HttpError(400, 'invalid_state', '存档无法序列化');
  }
  if (!serialized) throw new HttpError(400, 'invalid_state', '存档无法序列化');
  const size = Buffer.byteLength(serialized, 'utf8');
  if (size > MAX_STATE_BYTES) {
    throw new HttpError(413, 'state_too_large', '存档超过 512 KiB 限制');
  }
  return { size };
}

function stateGame(state) {
  return state && typeof state.game === 'string' ? state.game : '';
}

export class CloudSaveService {
  constructor({ store, env = {}, now = Date.now, adminD1 } = {}) {
    if (!store) throw new Error('CloudSaveService requires a store');
    this.store = store;
    this.env = env;
    this.now = now;
    this._adminD1 = adminD1;
  }

  getAdminD1() {
    if (this._adminD1 === undefined) {
      const config = parseAdminD1Config(this.env);
      this._adminD1 = config ? createAdminD1Client(config) : null;
    }
    return this._adminD1;
  }

  async getUser(username) {
    if (!username) return null;
    const record = await this.store.get(userKey(username), { type: 'json', consistency: 'strong' });
    return record && typeof record === 'object' ? record : null;
  }

  async readLoginGuard(username) {
    const guard = await this.store.get(loginGuardKey(username), { type: 'json', consistency: 'strong' });
    if (!guard || typeof guard !== 'object') return { failedAttempts: 0, lockedUntil: 0 };
    return {
      failedAttempts: Number(guard.failedAttempts) || 0,
      lockedUntil: Number(guard.lockedUntil) || 0
    };
  }

  async clearLoginGuard(username) {
    try {
      await this.store.delete(loginGuardKey(username));
    } catch (err) {
      /* 清理失败不阻止登录或管理操作 */
    }
  }

  async createUserRecord({ username, password, nowMs = this.now() }) {
    if (!username) throw new HttpError(400, 'invalid_username', '用户名格式不合法');
    if (!isAcceptablePassword(password)) {
      throw new HttpError(400, 'invalid_password', '密码长度需为 8 到 128 字节');
    }
    const existing = await this.getUser(username);
    if (existing) throw new HttpError(409, 'user_exists', '账号已存在');
    const passwordHash = await hashPassword(password);
    const timestamp = iso(nowMs);
    const user = {
      v: 1,
      username,
      passwordHash,
      disabled: false,
      sessionVersion: 1,
      createdAt: timestamp,
      updatedAt: timestamp
    };
    await this.store.setJSON(userKey(username), user);
    return user;
  }

  async login(usernameRaw, password) {
    const username = normalizeUsername(usernameRaw);
    if (!username || typeof password !== 'string' || !password) {
      await verifyAgainstDummy(typeof password === 'string' ? password : '');
      throw new HttpError(401, 'invalid_credentials', '用户名或密码错误');
    }

    const user = await this.getUser(username);
    if (!user) {
      await verifyAgainstDummy(password);
      throw new HttpError(401, 'invalid_credentials', '用户名或密码错误');
    }

    const nowMs = this.now();
    const guard = await this.readLoginGuard(username);
    if (guard.lockedUntil && guard.lockedUntil > nowMs) {
      const retryAfter = Math.max(1, Math.ceil((guard.lockedUntil - nowMs) / 1000));
      throw new HttpError(429, 'login_locked', '登录尝试过多，请稍后再试', { retryAfter });
    }

    const ok = await verifyPassword(password, user.passwordHash);
    if (!ok || user.disabled) {
      if (!user.disabled) {
        /* 失败计数单独存放，避免失败登录回写用户记录时覆盖并发的改密/禁用 */
        let attempts = guard.failedAttempts + 1;
        let lockedUntil = guard.lockedUntil > nowMs ? guard.lockedUntil : 0;
        if (attempts >= LOGIN_MAX_FAILURES) {
          attempts = 0;
          lockedUntil = nowMs + LOGIN_LOCK_MS;
        }
        try {
          await this.store.setJSON(loginGuardKey(username), {
            v: 1,
            failedAttempts: attempts,
            lockedUntil,
            updatedAt: iso(nowMs)
          });
        } catch (err) {
          /* 计数失败不改变本次拒绝结果 */
        }
      }
      throw new HttpError(401, 'invalid_credentials', '用户名或密码错误');
    }

    const token = newOpaqueToken();
    const expiresAtMs = nowMs + SESSION_TTL_MS;
    await this.store.setJSON(sessionKey(token), {
      v: 1,
      username,
      sessionVersion: user.sessionVersion,
      createdAt: iso(nowMs),
      expiresAt: iso(expiresAtMs),
      expiresAtMs
    });

    if (guard.failedAttempts || guard.lockedUntil) {
      await this.clearLoginGuard(username);
    }

    return { username, token, expiresAt: iso(expiresAtMs), expiresAtMs };
  }

  async authenticate(token) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{20,128}$/.test(token)) return null;
    const key = sessionKey(token);
    const session = await this.store.get(key, { type: 'json', consistency: 'strong' });
    if (!session || typeof session !== 'object') return null;

    const nowMs = this.now();
    const expiresAtMs = Number(session.expiresAtMs) || parseTime(session.expiresAt);
    if (!expiresAtMs || expiresAtMs <= nowMs) {
      try { await this.store.delete(key); } catch (err) { /* 过期清理失败不影响拒绝 */ }
      return null;
    }

    const user = await this.getUser(session.username);
    if (!user || user.disabled || user.sessionVersion !== session.sessionVersion) {
      try { await this.store.delete(key); } catch (err) { /* 失效会话清理失败不影响拒绝 */ }
      return null;
    }

    return { username: session.username, sessionKey: key, session, user };
  }

  async logout(token) {
    if (typeof token !== 'string' || !token) return;
    try { await this.store.delete(sessionKey(token)); } catch (err) { /* 忽略 */ }
  }

  async getSave(username, slot, metaOnly = false) {
    if (!isValidSlot(slot)) throw new HttpError(400, 'invalid_slot', '槽位名称不合法');
    const record = await this.store.get(saveKey(username, slot), { type: 'json', consistency: 'strong' });
    if (!record || typeof record !== 'object') return null;
    if (metaOnly) return publicMeta(record);
    return { meta: publicMeta(record), state: record.state };
  }

  async listSaves(username) {
    const { blobs } = await this.store.list({
      prefix: userSavesPrefix(username),
      consistency: 'strong'
    });
    const saves = [];
    for (const blob of blobs || []) {
      const record = await this.store.get(blob.key, { type: 'json', consistency: 'strong' });
      if (record && typeof record === 'object' && isValidSlot(record.slot)) saves.push(publicMeta(record));
    }
    saves.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return saves;
  }

  async putSave(username, slot, state, baseRev) {
    if (!isValidSlot(slot)) throw new HttpError(400, 'invalid_slot', '槽位名称不合法');
    if (!Number.isInteger(baseRev) || baseRev < 0) {
      throw new HttpError(400, 'invalid_revision', 'baseRev 必须是非负整数');
    }
    const { size } = validateState(state);
    const key = saveKey(username, slot);
    const existing = await this.store.get(key, { type: 'json', consistency: 'strong' });
    const currentRev = existing && Number.isInteger(existing.rev) ? existing.rev : 0;
    if (currentRev !== baseRev) {
      throw new HttpError(409, 'conflict', '云端存档已被其他设备更新', { meta: publicMeta(existing) });
    }

    const nowMs = this.now();
    const record = {
      v: 1,
      slot,
      rev: baseRev + 1,
      updatedAt: iso(nowMs),
      size,
      state
    };
    await this.store.setJSON(key, record);
    return publicMeta(record);
  }

  async deleteSave(username, slot) {
    if (!isValidSlot(slot)) throw new HttpError(400, 'invalid_slot', '槽位名称不合法');
    await this.store.delete(saveKey(username, slot));
  }

  async purgeUserSaves(username) {
    const { blobs } = await this.store.list({
      prefix: userSavesPrefix(username),
      consistency: 'strong'
    });
    let deleted = 0;
    for (const blob of blobs || []) {
      await this.store.delete(blob.key);
      deleted += 1;
    }
    return deleted;
  }

  async readAdminGuard() {
    const guard = await this.store.get(ADMIN_GUARD_KEY, { type: 'json', consistency: 'strong' });
    if (!guard || typeof guard !== 'object') return { failures: [], lockedUntil: 0 };
    return {
      failures: Array.isArray(guard.failures) ? guard.failures.filter(n => Number.isFinite(n)) : [],
      lockedUntil: Number(guard.lockedUntil) || 0
    };
  }

  async recordAdminFailure() {
    const nowMs = this.now();
    const guard = await this.readAdminGuard();
    const failures = guard.failures.filter(t => nowMs - t < ADMIN_FAILURE_WINDOW_MS);
    failures.push(nowMs);
    let lockedUntil = 0;
    if (failures.length >= ADMIN_MAX_FAILURES) {
      failures.length = 0;
      lockedUntil = nowMs + ADMIN_LOCK_MS;
    }
    await this.store.setJSON(ADMIN_GUARD_KEY, {
      v: 1,
      failures,
      lockedUntil,
      updatedAt: iso(nowMs)
    });
  }

  async clearAdminGuard() {
    const guard = await this.readAdminGuard();
    if (guard.failures.length || guard.lockedUntil) {
      await this.store.setJSON(ADMIN_GUARD_KEY, { v: 1, failures: [], lockedUntil: 0, updatedAt: iso(this.now()) });
    }
  }

  async consumeAdminCode(windowMinute, code) {
    /*
     * 当前 Blob SDK 的 onlyIfNew 不被底层可靠执行，不能依赖它做一次性消费。
     * 这里用强一致读取 + 唯一 nonce 回读确认：顺序重放一定失败；并发请求仍存在极小竞态。
     */
    const key = adminUsedKey(windowMinute, code);
    const existing = await this.store.get(key, { type: 'json', consistency: 'strong' });
    if (existing != null) return false;
    const nonce = newOpaqueToken();
    await this.store.setJSON(key, {
      v: 1,
      nonce,
      usedAt: iso(this.now())
    });
    const confirm = await this.store.get(key, { type: 'json', consistency: 'strong' });
    return !!(confirm && typeof confirm === 'object' && confirm.nonce === nonce);
  }

  async verifyAdminCode(codeRaw) {
    const config = parseAdminConfig(this.env);
    if (!config) {
      throw new HttpError(503, 'admin_not_configured', '管理员校验未配置');
    }

    const nowMs = this.now();
    const code = normalizeAdminCode(codeRaw);
    const currentMinute = Math.floor(nowMs / 60000);
    let matchedMinute = null;
    if (code) {
      for (const minute of [currentMinute, currentMinute - 1]) {
        const expected = adminCodeForMinute(minute, config);
        if (expected && safeCodeEqual(code, expected)) {
          matchedMinute = minute;
          break;
        }
      }
    }

    const adminD1 = this.getAdminD1();
    if (adminD1) {
      const result = await adminD1.verifyCode({
        nowMs,
        matchedMinute,
        codeHash: matchedMinute == null ? null : sha256Hex(code)
      });
      if (result && result.status === 'ok') return true;
      if (result && result.status === 'locked') {
        const retryAfter = Math.max(1, Number(result.retryAfter) || 1);
        throw new HttpError(429, 'admin_locked', '动态码失败次数过多，请稍后再试', { retryAfter });
      }
      if (result && result.status === 'invalid') {
        throw new HttpError(403, 'invalid_admin_code', '动态码错误或已失效');
      }
      throw new HttpError(503, 'admin_store_unavailable', '管理员校验存储暂时不可用');
    }

    const guard = await this.readAdminGuard();
    if (guard.lockedUntil && guard.lockedUntil > nowMs) {
      const retryAfter = Math.max(1, Math.ceil((guard.lockedUntil - nowMs) / 1000));
      throw new HttpError(429, 'admin_locked', '动态码失败次数过多，请稍后再试', { retryAfter });
    }

    if (!code) {
      await this.recordAdminFailure();
      throw new HttpError(403, 'invalid_admin_code', '动态码错误或已失效');
    }

    for (const minute of [currentMinute, currentMinute - 1]) {
      const expected = adminCodeForMinute(minute, config);
      if (!expected || !safeCodeEqual(code, expected)) continue;
      const fresh = await this.consumeAdminCode(minute, code);
      if (!fresh) break;
      await this.clearAdminGuard();
      return true;
    }

    await this.recordAdminFailure();
    throw new HttpError(403, 'invalid_admin_code', '动态码错误或已失效');
  }

  async issueAdminSession(codeRaw) {
    await this.verifyAdminCode(codeRaw);
    const secret = parseAdminJwtSecret(this.env);
    if (!secret) {
      throw new HttpError(503, 'admin_not_configured', '管理员凭证签名密钥未配置');
    }
    const nowMs = this.now();
    const issuedAt = Math.floor(nowMs / 1000);
    const expiresAtSeconds = issuedAt + Math.floor(ADMIN_SESSION_TTL_MS / 1000);
    const token = signAdminJwt(secret, { iat: issuedAt, exp: expiresAtSeconds });
    const expiresAtMs = expiresAtSeconds * 1000;
    return {
      token,
      expiresAt: iso(expiresAtMs),
      expiresIn: Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000))
    };
  }

  async authenticateAdmin(tokenRaw) {
    if (typeof tokenRaw !== 'string') return null;
    const token = tokenRaw.trim();
    if (!token || token.length > 2048) return null;
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return null;

    const secret = parseAdminJwtSecret(this.env);
    if (!secret) {
      throw new HttpError(503, 'admin_not_configured', '管理员校验未配置');
    }

    /* 无状态 HS256 JWT：不写服务端会话，exp 固定为签发时间 + 10 分钟，校验绝不刷新或延长。 */
    const payload = verifyAdminJwt(token, secret);
    if (!payload) return null;
    const nowMs = this.now();
    const expiresAtMs = payload.exp * 1000;
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) return null;
    return {
      expiresAt: iso(expiresAtMs),
      expiresIn: Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000))
    };
  }

  async adminListUsers() {
    const { blobs } = await this.store.list({ prefix: USER_PREFIX, consistency: 'strong' });
    const users = [];
    const nowMs = this.now();
    for (const blob of blobs || []) {
      if (!/\.json$/.test(blob.key)) continue;
      const user = await this.store.get(blob.key, { type: 'json', consistency: 'strong' });
      if (!user || typeof user !== 'object' || !user.username) continue;
      const guard = await this.readLoginGuard(user.username);
      const lockedUntil = guard.lockedUntil > nowMs ? iso(guard.lockedUntil) : null;
      users.push(publicUser(user, lockedUntil));
    }
    users.sort((a, b) => a.username.localeCompare(b.username));
    return users;
  }

  async adminCreateUser(body = {}) {
    const username = normalizeUsername(body.username);
    if (!username) throw new HttpError(400, 'invalid_username', '用户名只能包含小写字母、数字、_、.、-，长度 2 到 32');
    const user = await this.createUserRecord({ username, password: body.password });
    return publicUser(user);
  }

  async adminResetPassword(body = {}) {
    const username = normalizeUsername(body.username);
    const user = await this.getUser(username);
    if (!user) throw new HttpError(404, 'user_not_found', '账号不存在');
    if (!isAcceptablePassword(body.password)) {
      throw new HttpError(400, 'invalid_password', '密码长度需为 8 到 128 字节');
    }
    const nowMs = this.now();
    const passwordHash = await hashPassword(body.password);
    const updated = {
      ...user,
      passwordHash,
      sessionVersion: (Number(user.sessionVersion) || 1) + 1,
      updatedAt: iso(nowMs)
    };
    await this.store.setJSON(userKey(username), updated);
    await this.clearLoginGuard(username);
    return publicUser(updated);
  }

  async adminSetDisabled(body = {}) {
    const username = normalizeUsername(body.username);
    const user = await this.getUser(username);
    if (!user) throw new HttpError(404, 'user_not_found', '账号不存在');
    if (typeof body.disabled !== 'boolean') {
      throw new HttpError(400, 'invalid_disabled', 'disabled 必须是布尔值');
    }
    const nowMs = this.now();
    const updated = {
      ...user,
      disabled: body.disabled,
      sessionVersion: (Number(user.sessionVersion) || 1) + 1,
      updatedAt: iso(nowMs)
    };
    await this.store.setJSON(userKey(username), updated);
    await this.clearLoginGuard(username);
    return publicUser(updated);
  }

  async adminClearSaves(body = {}) {
    const username = normalizeUsername(body.username);
    const user = await this.getUser(username);
    if (!user) throw new HttpError(404, 'user_not_found', '账号不存在');
    const deletedSaves = await this.purgeUserSaves(username);
    return { username, deletedSaves };
  }

  async adminDeleteUser(body = {}) {
    const username = normalizeUsername(body.username);
    const user = await this.getUser(username);
    if (!user) throw new HttpError(404, 'user_not_found', '账号不存在');

    /* 删除账号时总是同时清理云存档，避免同名账号重新创建后读到旧存档 */
    const deletedSaves = await this.purgeUserSaves(username);

    const { blobs: sessions } = await this.store.list({
      prefix: SESSION_PREFIX,
      consistency: 'strong'
    });
    for (const blob of sessions || []) {
      const session = await this.store.get(blob.key, { type: 'json', consistency: 'strong' });
      if (session && session.username === username) {
        try { await this.store.delete(blob.key); } catch (err) { /* 旧会话可稍后过期 */ }
      }
    }

    await this.store.delete(userKey(username));
    await this.clearLoginGuard(username);
    return { username, deletedSaves };
  }
}

export { publicMeta, validateState, stateGame };
