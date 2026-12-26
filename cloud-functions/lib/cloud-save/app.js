import {
  HttpError,
  MAX_LOGIN_BODY_BYTES,
  MAX_SAVE_BODY_BYTES,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  isAllowedOrigin
} from './config.js';
import {
  errorResponse,
  getCookie,
  isMutation,
  jsonResponse,
  preflightHeaders,
  readJsonBody
} from './http.js';
import { CloudSaveService } from './service.js';

const API_BASE = '/api/cloud-save';

function sessionCookie(token, maxAgeSeconds, secure) {
  return `${SESSION_COOKIE}=${token}; Path=${API_BASE}; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

function clearSessionCookie(secure) {
  return `${SESSION_COOKIE}=; Path=${API_BASE}; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secure ? '; Secure' : ''}`;
}

function parseSubPath(pathname) {
  if (pathname === API_BASE) return '/';
  if (!pathname.startsWith(API_BASE + '/')) return null;
  let sub = pathname.slice(API_BASE.length);
  if (sub.length > 1) sub = sub.replace(/\/+$/, '');
  return sub || '/';
}

function readRequestContext(context) {
  const request = context.request;
  const env = context.env || process.env || {};
  const requestId = context.uuid || context.requestId || '';
  let url;
  try {
    url = new URL(request.url);
  } catch (err) {
    throw new HttpError(400, 'invalid_request', '请求地址不合法');
  }
  const origin = request.headers.get('origin') || '';
  return { request, env, requestId, url, origin };
}

async function authenticate(service, request) {
  const token = getCookie(request, SESSION_COOKIE);
  const session = await service.authenticate(token);
  if (!session) throw new HttpError(401, 'unauthorized', '请先登录云存档账号');
  return { ...session, token };
}

export async function handleCloudSaveRequest(context, options = {}) {
  let env = {};
  let origin = '';
  let requestId = '';

  try {
    const parsed = readRequestContext(context);
    const { request, url } = parsed;
    env = parsed.env;
    origin = parsed.origin;
    requestId = parsed.requestId;

    if (origin && !isAllowedOrigin(origin, env)) {
      return jsonResponse({ error: 'origin_forbidden', message: '来源不被允许' }, 403);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...preflightHeaders(origin, env),
          'Cache-Control': 'no-store'
        }
      });
    }

    if (isMutation(request.method) && request.headers.get('x-qlwq-csrf') !== '1') {
      throw new HttpError(403, 'csrf_required', '请求缺少必要标记');
    }

    const sub = parseSubPath(url.pathname);
    if (sub == null) throw new HttpError(404, 'not_found', '接口不存在');

    const service = new CloudSaveService({
      store: options.store,
      env,
      now: options.now
    });
    const secure = url.protocol === 'https:';
    const responseHeaders = {};

    if (sub === '/auth/login') {
      if (request.method !== 'POST') throw new HttpError(405, 'method_not_allowed', '请求方法不支持');
      const body = await readJsonBody(request, MAX_LOGIN_BODY_BYTES);
      const result = await service.login(body && body.username, body && body.password);
      const maxAge = Math.max(0, Math.floor(SESSION_TTL_MS / 1000));
      responseHeaders['Set-Cookie'] = sessionCookie(result.token, maxAge, secure);
      return jsonResponse({ username: result.username, expiresAt: result.expiresAt }, 200, {
        origin, env, headers: responseHeaders
      });
    }

    if (sub === '/auth/logout') {
      if (request.method !== 'POST') throw new HttpError(405, 'method_not_allowed', '请求方法不支持');
      const token = getCookie(request, SESSION_COOKIE);
      await service.logout(token);
      responseHeaders['Set-Cookie'] = clearSessionCookie(secure);
      return jsonResponse({ ok: true }, 200, { origin, env, headers: responseHeaders });
    }

    if (sub === '/auth/me') {
      if (request.method !== 'GET') throw new HttpError(405, 'method_not_allowed', '请求方法不支持');
      const user = await authenticate(service, request);
      return jsonResponse({ username: user.username }, 200, { origin, env });
    }

    if (sub === '/saves') {
      if (request.method !== 'GET') throw new HttpError(405, 'method_not_allowed', '请求方法不支持');
      const user = await authenticate(service, request);
      const saves = await service.listSaves(user.username);
      return jsonResponse({ saves }, 200, { origin, env });
    }

    const saveMatch = /^\/saves\/([^/]+)$/.exec(sub);
    if (saveMatch) {
      let slot;
      try {
        slot = decodeURIComponent(saveMatch[1]);
      } catch (err) {
        throw new HttpError(400, 'invalid_slot', '槽位名称不合法');
      }
      const user = await authenticate(service, request);

      if (request.method === 'GET') {
        const metaOnly = url.searchParams.get('meta') === '1';
        const result = await service.getSave(user.username, slot, metaOnly);
        if (!result) {
          return jsonResponse({ exists: false, slot }, 200, { origin, env });
        }
        if (metaOnly) {
          return jsonResponse({ exists: true, meta: result }, 200, { origin, env });
        }
        return jsonResponse({ exists: true, meta: result.meta, state: result.state }, 200, { origin, env });
      }

      if (request.method === 'PUT') {
        const body = await readJsonBody(request, MAX_SAVE_BODY_BYTES);
        const meta = await service.putSave(user.username, slot, body && body.state, body && body.baseRev);
        return jsonResponse({ meta }, 200, { origin, env });
      }

      if (request.method === 'DELETE') {
        await service.deleteSave(user.username, slot);
        return jsonResponse({ ok: true }, 200, { origin, env });
      }

      throw new HttpError(405, 'method_not_allowed', '请求方法不支持');
    }

    throw new HttpError(404, 'not_found', '接口不存在');
  } catch (error) {
    return errorResponse(error, { origin, env, requestId });
  }
}
