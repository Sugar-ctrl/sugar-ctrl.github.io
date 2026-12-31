function parseInteger(value, min, max) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!/^-?\d+$/.test(text)) return null;
  const number = Number(text);
  if (!Number.isInteger(number) || number < min || number > max) return null;
  return number;
}

export class HttpError extends Error {
  constructor(status, code, message, options = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.meta = options.meta;
    this.retryAfter = options.retryAfter;
  }
}

export const STORE_NAME = 'qlwq-cloud-save';
export const SLOT_DEFAULT = 'main';
export const SESSION_COOKIE = 'qlwq_cloud_sid';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const MAX_STATE_BYTES = 512 * 1024;
export const MAX_LOGIN_BODY_BYTES = 8 * 1024;
export const MAX_SAVE_BODY_BYTES = MAX_STATE_BYTES + 64 * 1024;
export const MAX_ADMIN_BODY_BYTES = 8 * 1024;

export const LOGIN_MAX_FAILURES = 8;
export const LOGIN_LOCK_MS = 5 * 60 * 1000;
export const ADMIN_MAX_FAILURES = 5;
export const ADMIN_FAILURE_WINDOW_MS = 10 * 60 * 1000;
export const ADMIN_LOCK_MS = 30 * 60 * 1000;
export const ADMIN_SESSION_TTL_MS = 10 * 60 * 1000;

const DEFAULT_ALLOWED_ORIGINS = [
  'https://qlwq.xyz',
  'https://www.qlwq.xyz',
  'https://e.qlwq.xyz'
];

export function resolveStoreName(env = {}) {
  const raw = env && env.QLWQ_CLOUD_STORE_NAME;
  if (raw == null || String(raw).trim() === '') return STORE_NAME;
  const name = String(raw).trim();
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/i.test(name)) {
    throw new HttpError(503, 'store_misconfigured', '云存档存储配置不合法');
  }
  return name;
}

export function parseAdminConfig(env = {}) {
  const mul = parseInteger(env.QLWQ_ADMIN_MUL, 1, 99);
  const add = parseInteger(env.QLWQ_ADMIN_ADD, 0, 99);
  if (mul == null || add == null) return null;
  return { mul, add };
}

export function parseAdminJwtSecret(env = {}) {
  const raw = env && env.QLWQ_ADMIN_JWT_SECRET;
  if (raw == null) return null;
  const secret = String(raw).trim();
  if (Buffer.byteLength(secret, 'utf8') < 32) return null;
  return secret;
}

export function isAllowedOrigin(origin, env = {}) {
  if (!origin) return false;
  if (DEFAULT_ALLOWED_ORIGINS.includes(origin)) return true;
  const raw = env.QLWQ_CLOUD_ALLOWED_ORIGINS;
  if (!raw) return false;
  return String(raw)
    .split(',')
    .map(item => item.trim().replace(/\/+$/, ''))
    .filter(Boolean)
    .includes(origin);
}
