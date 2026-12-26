import { getStore } from '@edgeone/pages-blob';
import { STORE_NAME } from '../lib/cloud-save/config.js';
import { handleCloudSaveAdminRequest } from '../lib/cloud-save/admin-app.js';
import { errorResponse } from '../lib/cloud-save/http.js';

let store = null;

function getCloudStore() {
  if (!store) store = getStore({ name: STORE_NAME, consistency: 'strong' });
  return store;
}

export async function onRequest(context) {
  try {
    return await handleCloudSaveAdminRequest(context, { store: getCloudStore() });
  } catch (error) {
    return errorResponse(error, {
      env: {},
      requestId: context.uuid || context.requestId || ''
    });
  }
}
