import { HttpError, MAX_ADMIN_BODY_BYTES } from './config.js';
import { errorResponse, jsonResponse, readJsonBody } from './http.js';
import { CloudSaveService } from './service.js';

const ACTIONS = new Set([
  'users.list',
  'users.create',
  'users.resetPassword',
  'users.setDisabled',
  'users.clearSaves',
  'users.delete'
]);

export async function handleCloudSaveAdminRequest(context, options = {}) {
  let requestId = '';
  try {
    const request = context.request;
    const env = context.env || process.env || {};
    requestId = context.uuid || context.requestId || '';

    if (request.headers.get('origin')) {
      throw new HttpError(403, 'origin_forbidden', '管理接口不接受浏览器请求');
    }
    if (request.method !== 'POST') {
      throw new HttpError(405, 'method_not_allowed', '请求方法不支持');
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
    await service.verifyAdminCode(request.headers.get('x-qlwq-admin-code'));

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

    return jsonResponse({ ok: true, ...result }, 200, { env });
  } catch (error) {
    return errorResponse(error, { env: {}, requestId });
  }
}
