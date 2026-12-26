import { getStore } from '@edgeone/pages-blob';
import { resolveStoreName, isAllowedOrigin } from '../lib/cloud-save/config.js';
import { handleCloudSaveAdminRequest } from '../lib/cloud-save/admin-app.js';
import { errorResponse } from '../lib/cloud-save/http.js';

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
    return await handleCloudSaveAdminRequest(context, { store: getCloudStore(env) });
  } catch (error) {
    return errorResponse(error, {
      env: {},
      headers: origin && isAllowedOrigin(origin, env)
        ? { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin' }
        : {},
      requestId: context.uuid || context.requestId || ''
    });
  }
}
