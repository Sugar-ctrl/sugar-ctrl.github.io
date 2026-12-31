import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);
const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const UTC8_OFFSET_MS = 8 * 60 * 60 * 1000;

let dummyHashPromise = null;

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function newOpaqueToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function normalizeUsername(value) {
  if (typeof value !== 'string') return null;
  const username = value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_.-]{1,31}$/.test(username)) return null;
  return username;
}

export function isAcceptablePassword(value) {
  if (typeof value !== 'string') return false;
  const bytes = Buffer.byteLength(value, 'utf8');
  return bytes >= 8 && bytes <= 128;
}

export function isValidSlot(value) {
  return typeof value === 'string' && /^[a-z0-9_-]{1,32}$/.test(value);
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM
  });
  return [
    'scrypt',
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    salt.toString('base64url'),
    derived.toString('base64url')
  ].join('$');
}

export async function verifyPassword(password, encoded) {
  try {
    const parts = String(encoded || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    if (r < 1 || p < 1 || N < 1024 || N > 1048576) return false;
    const salt = Buffer.from(parts[4], 'base64url');
    const expected = Buffer.from(parts[5], 'base64url');
    if (!salt.length || !expected.length) return false;
    const maxmem = Math.max(SCRYPT_MAXMEM, 128 * N * r * 2);
    const actual = await scryptAsync(password, salt, expected.length, { N, r, p, maxmem });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch (err) {
    return false;
  }
}

export async function verifyAgainstDummy(password) {
  const value = typeof password === 'string' ? password : '';
  if (!dummyHashPromise) dummyHashPromise = hashPassword('qlwq-dummy-password');
  const dummy = await dummyHashPromise;
  await verifyPassword(value, dummy);
}

export function normalizeAdminCode(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return null;
  return trimmed.padStart(2, '0');
}

export function timePartsUtc8(ms) {
  const date = new Date(ms + UTC8_OFFSET_MS);
  return {
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes()
  };
}

export function adminCodeForMinute(minuteEpoch, config) {
  if (!config) return null;
  const { day, hour, minute } = timePartsUtc8(minuteEpoch * 60 * 1000);
  const sum = (day + hour + minute) % 100;
  return String((sum * config.mul + config.add) % 100).padStart(2, '0');
}

export function safeCodeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  return crypto.timingSafeEqual(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'));
}

function base64urlJson(value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function signAdminJwtData(secret, data) {
  return crypto.createHmac('sha256', secret).update(data).digest('base64url');
}

export function signAdminJwt(secret, payload) {
  const header = base64urlJson({ alg: 'HS256', typ: 'JWT' });
  const body = base64urlJson(payload);
  const data = `${header}.${body}`;
  return `${data}.${signAdminJwtData(secret, data)}`;
}

export function verifyAdminJwt(token, secret) {
  if (typeof token !== 'string' || !secret) return null;
  if (token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  for (const part of parts) {
    if (!part || !/^[A-Za-z0-9_-]+$/.test(part)) return null;
  }

  let header;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch (err) {
    return null;
  }
  if (!header || typeof header !== 'object' || Array.isArray(header) || header.alg !== 'HS256') {
    return null;
  }

  const expected = crypto.createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest();
  let actual;
  try {
    actual = Buffer.from(parts[2], 'base64url');
  } catch (err) {
    return null;
  }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;

  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch (err) {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null;
  return payload;
}
