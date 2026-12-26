import { getStore } from '@edgeone/pages-blob';
import { isAllowedOrigin, resolveStoreName } from '../../lib/cloud-save/config.js';
import { handleCloudSaveRequest } from '../../lib/cloud-save/app.js';
import { errorResponse } from '../../lib/cloud-save/http.js';

const stores = new Map();

function getCloudStore(env) {
  const name = resolveStoreName(env);
  let store = stores.get(name);
  if (!store) {
    store = getStore({ name, consistency: 'strong' });
    stores.set(name, store);
  }
  return store;
}

export async function onRequest(context) {
  const request = context.request;
  const env = context.env || {};
  const origin = request.headers.get('origin') || '';
  try {
    return await handleCloudSaveRequest(context, { store: getCloudStore(env) });
  } catch (error) {
    /* 仅 store 初始化等函数外层异常会到达这里，请求处理内部已自行返回错误响应 */
    return errorResponse(error, {
      env,
      origin: origin && isAllowedOrigin(origin, env) ? origin : '',
      requestId: context.uuid || context.requestId || ''
    });
  }
}
