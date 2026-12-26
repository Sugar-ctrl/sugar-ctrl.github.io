import { HttpError, isAllowedOrigin } from './config.js';

export function corsHeaders(origin, env) {
  if (!origin || !isAllowedOrigin(origin, env)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Vary': 'Origin'
  };
}

export function adminCorsHeaders(origin, env) {
  if (!origin || !isAllowedOrigin(origin, env)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Vary': 'Origin'
  };
}

export function adminPreflightHeaders(origin, env) {
  if (!origin || !isAllowedOrigin(origin, env)) return {};
  return {
    ...adminCorsHeaders(origin, env),
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-QLWQ-CSRF, X-QLWQ-Admin-Code, X-QLWQ-Admin-Token',
    'Access-Control-Max-Age': '600'
  };
}

export function preflightHeaders(origin, env) {
  if (!origin || !isAllowedOrigin(origin, env)) return {};
  return {
    ...corsHeaders(origin, env),
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-QLWQ-CSRF',
    'Access-Control-Max-Age': '600'
  };
}

export function jsonResponse(data, status = 200, { origin = '', env = {}, headers = {} } = {}) {
  return new Response(data === undefined ? null : JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders(origin, env),
      ...headers
    }
  });
}

export function errorResponse(error, { origin = '', env = {}, requestId = '', headers: extraHeaders = {} } = {}) {
  if (error instanceof HttpError) {
    const body = {
      error: error.code,
      message: error.message
    };
    if (error.meta !== undefined) body.meta = error.meta;
    if (error.retryAfter) body.retryAfter = error.retryAfter;
    const headers = { ...extraHeaders };
    if (error.retryAfter) headers['Retry-After'] = String(error.retryAfter);
    return jsonResponse(body, error.status, { origin, env, headers });
  }

  console.error('[cloud-save] unexpected error', requestId || '-', error && (error.code || error.name) || 'Error');
  return jsonResponse({
    error: 'internal_error',
    message: '云端存档暂时不可用，请稍后再试'
  }, 503, { origin, env, headers: extraHeaders });
}

export function getCookie(request, name) {
  const raw = request.headers.get('cookie') || '';
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) {
      return part.slice(index + 1).trim() || null;
    }
  }
  return null;
}

export async function readJsonBody(request, maxBytes) {
  const lengthHeader = request.headers.get('content-length');
  if (lengthHeader && /^\d+$/.test(lengthHeader) && Number(lengthHeader) > maxBytes) {
    throw new HttpError(413, 'body_too_large', '请求内容过大');
  }
  let text;
  try {
    text = await request.text();
  } catch (err) {
    throw new HttpError(400, 'invalid_body', '无法读取请求内容');
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new HttpError(413, 'body_too_large', '请求内容过大');
  }
  if (!text.trim()) throw new HttpError(400, 'invalid_json', '请求内容不能为空');
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new HttpError(400, 'invalid_json', '请求内容不是有效的 JSON');
  }
}

export function isMutation(method) {
  return method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
}
