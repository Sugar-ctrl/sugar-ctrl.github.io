import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { MemoryStore } from './helpers.mjs';
import { handleCloudSaveAdminRequest } from '../../cloud-functions/lib/cloud-save/admin-app.js';
import { adminCodeForMinute } from '../../cloud-functions/lib/cloud-save/crypto.js';

const ENV = {
  QLWQ_ADMIN_MUL: '7',
  QLWQ_ADMIN_ADD: '2',
  QLWQ_ADMIN_JWT_SECRET: 'test-admin-jwt-secret-0123456789abcdef'
};
const MINUTE = 60 * 1000;

async function startAdminServer() {
  const store = new MemoryStore();
  const seen = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (Array.isArray(value)) value.forEach(item => headers.append(key, item));
      else if (value !== undefined) headers.set(key, value);
    }
    const request = new Request(`http://127.0.0.1${req.url}`, {
      method: req.method,
      headers,
      body: req.method === 'POST' ? body : undefined
    });
    const response = await handleCloudSaveAdminRequest({ request, env: ENV, uuid: 'cli-test' }, { store });
    seen.push({
      action: body ? JSON.parse(body).action : '',
      code: req.headers['x-qlwq-admin-code'] || '',
      token: req.headers['x-qlwq-admin-token'] || ''
    });
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    res.end(await response.text());
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, seen, url: `http://127.0.0.1:${server.address().port}/api/cloud-save-admin` };
}

function runCli(args, { url, tokenFile, code }) {
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      QLWQ_CLOUD_ADMIN_URL: url,
      QLWQ_CLOUD_ADMIN_TOKEN_FILE: tokenFile,
      QLWQ_CLOUD_ADMIN_CODE: code || ''
    };
    delete env.QLWQ_CLOUD_ADMIN_TOKEN;
    const child = spawn(process.execPath, ['tools/cloud-save-admin.js', ...args], {
      cwd: process.cwd(),
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
}

function currentCode() {
  return adminCodeForMinute(Math.floor(Date.now() / MINUTE), { mul: 7, add: 2 });
}

test('admin CLI caches the 10 minute credential and reuses it without the dynamic code', async () => {
  const { server, seen, url } = await startAdminServer();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'qlwq-cli-'));
  const tokenFile = path.join(dir, 'token.json');
  try {
    const firstCode = currentCode();
    const first = await runCli(['create', 'alice'], { url, tokenFile, code: firstCode });
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /账号：alice/);
    assert.match(first.stderr, /已获取 10 分钟管理凭证/);

    const cached = JSON.parse(readFileSync(tokenFile, 'utf8'));
    assert.equal(cached.url, url);
    assert.ok(cached.token && Date.parse(cached.expiresAt) > Date.now());
    assert.equal(statSync(tokenFile).mode & 0o777, 0o600);

    // 第二次不带动态码，应直接复用缓存凭证
    const second = await runCli(['list'], { url, tokenFile });
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /alice/);
    assert.doesNotMatch(second.stderr, /管理凭证/);

    assert.deepEqual(seen.map(item => item.action), ['auth.login', 'users.create', 'users.list']);
    assert.equal(seen[0].code, firstCode);
    assert.equal(seen[0].token, '');
    assert.equal(seen[1].token, cached.token);
    assert.equal(seen[2].token, cached.token);
  } finally {
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('admin CLI re-authenticates when the cached credential is rejected', async () => {
  const { server, seen, url } = await startAdminServer();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'qlwq-cli-'));
  const tokenFile = path.join(dir, 'token.json');
  try {
    writeFileSync(tokenFile, JSON.stringify({
      url,
      token: 'x'.repeat(43),
      expiresAt: new Date(Date.now() + 5 * MINUTE).toISOString()
    }), { mode: 0o600 });

    const result = await runCli(['list'], { url, tokenFile, code: currentCode() });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /已获取 10 分钟管理凭证/);
    assert.deepEqual(seen.map(item => item.action), ['users.list', 'auth.login', 'users.list']);
    assert.equal(seen[0].token, 'x'.repeat(43));
    assert.notEqual(seen[2].token, 'x'.repeat(43));
    assert.equal(JSON.parse(readFileSync(tokenFile, 'utf8')).token, seen[2].token);
  } finally {
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
