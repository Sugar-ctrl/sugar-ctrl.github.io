import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../../cloud-save.js', import.meta.url), 'utf8');

// 测试专用：把脚本内部的 API_BASE 暴露到返回对象上，不改动生产文件。
const TEST_SOURCE = SOURCE.replace(
  'window.QlwqCloudSave = {',
  'window.QlwqCloudSave = { apiBase: API_BASE,'
);

function loadClient({ hostname, protocol = 'https:', override }) {
  const context = {
    location: { hostname, protocol },
    document: { addEventListener() {} },
    setTimeout,
    clearTimeout,
    AbortController,
    alert() {}
  };
  context.window = context;
  if (override !== undefined) context.QLWQ_CLOUD_API = override;
  vm.runInNewContext(TEST_SOURCE, context, { filename: 'cloud-save.js' });
  return context.QlwqCloudSave;
}

test('cloud-save client uses same-origin API on qlwq7 preview host', () => {
  const client = loadClient({ hostname: 'qlwq7.qlwq.xyz' });
  assert.equal(client.apiBase, '/api/cloud-save');
  assert.equal(client.isEnabled(), true);
});

test('cloud-save client keeps e.qlwq.xyz API on other production hosts', () => {
  for (const hostname of ['qlwq.xyz', 'www.qlwq.xyz', 'e.qlwq.xyz']) {
    const client = loadClient({ hostname });
    assert.equal(client.apiBase, 'https://e.qlwq.xyz/api/cloud-save');
    assert.equal(client.isEnabled(), true);
  }
});

test('cloud-save client supports explicit overrides and rejects invalid bases', () => {
  const local = loadClient({
    hostname: 'qlwq7.qlwq.xyz',
    protocol: 'http:',
    override: 'http://localhost:8787/api/cloud-save/'
  });
  assert.equal(local.apiBase, 'http://localhost:8787/api/cloud-save');
  assert.equal(local.isEnabled(), true);

  const file = loadClient({ hostname: 'qlwq7.qlwq.xyz', protocol: 'file:' });
  assert.equal(file.isEnabled(), false);

  const protocolRelative = loadClient({
    hostname: 'qlwq.xyz',
    override: '//evil.example/api/cloud-save'
  });
  assert.equal(protocolRelative.isEnabled(), false);
});
