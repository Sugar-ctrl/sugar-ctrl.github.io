import { HttpError, MAX_ADMIN_BODY_BYTES, isAllowedOrigin } from './config.js';
import {
  adminCorsHeaders,
  adminPreflightHeaders,
  errorResponse,
  jsonResponse,
  readJsonBody
} from './http.js';
import { CloudSaveService } from './service.js';

const ACTIONS = new Set([
  'auth.login',
  'users.list',
  'users.create',
  'users.resetPassword',
  'users.setDisabled',
  'users.clearSaves',
  'users.delete'
]);

export async function handleCloudSaveAdminRequest(context, options = {}) {
  let requestId = '';
  let origin = '';
  let env = {};
  try {
    const request = context.request;
    env = context.env || process.env || {};
    requestId = context.uuid || context.requestId || '';
    origin = request.headers.get('origin') || '';
    const cors = adminCorsHeaders(origin, env);

    if (origin && !isAllowedOrigin(origin, env)) {
      throw new HttpError(403, 'origin_forbidden', '来源不被允许');
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...adminPreflightHeaders(origin, env),
          'Cache-Control': 'no-store'
        }
      });
    }

    if (request.method !== 'POST') {
      throw new HttpError(405, 'method_not_allowed', '请求方法不支持');
    }

    /* 管理接口不使用 Cookie；浏览器调用仍要求显式标记，配合来源白名单和自定义头预检。 */
    if (origin && request.headers.get('x-qlwq-csrf') !== '1') {
      throw new HttpError(403, 'csrf_required', '请求缺少必要标记');
    }

    const body = await readJsonBody(request, MAX_ADMIN_BODY_BYTES);
    const action = body && body.action;
    if (typeof action !== 'string' || !ACTIONS.has(action)) {
      throw new HttpError(400, 'invalid_action', '未知的管理操作');
    }

    const service = new CloudSaveService({
      store: options.store,
      env,
      now: options.now
    });

    if (action === 'auth.login') {
      const code = request.headers.get('x-qlwq-admin-code') || (body && body.code);
      const session = await service.issueAdminSession(code);
      return jsonResponse({
        ok: true,
        token: session.token,
        expiresAt: session.expiresAt,
        expiresIn: session.expiresIn
      }, 200, { headers: cors });
    }

    const session = await service.authenticateAdmin(request.headers.get('x-qlwq-admin-token'));
    if (!session) {
      throw new HttpError(401, 'admin_auth_required', '管理凭证无效或已过期，请重新验证动态码');
    }

    let result;
    if (action === 'users.list') {
      result = { users: await service.adminListUsers() };
    } else if (action === 'users.create') {
      result = { user: await service.adminCreateUser(body) };
    } else if (action === 'users.resetPassword') {
      result = { user: await service.adminResetPassword(body) };
    } else if (action === 'users.setDisabled') {
      result = { user: await service.adminSetDisabled(body) };
    } else if (action === 'users.clearSaves') {
      result = await service.adminClearSaves(body);
    } else if (action === 'users.delete') {
      result = await service.adminDeleteUser(body);
    }

    return jsonResponse({ ok: true, ...result, adminExpiresAt: session.expiresAt }, 200, { headers: cors });
  } catch (error) {
    return errorResponse(error, {
      requestId,
      headers: adminCorsHeaders(origin, env)
    });
  }
}
