#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline/promises');
const { randomBytes } = require('node:crypto');

const DEFAULT_URL = 'https://qlwq7.qlwq.xyz/api/cloud-save-admin';
const TOKEN_FILE = path.join(os.homedir(), '.qlwq-cloud-admin-token.json');

function usage() {
  console.log(`云存档管理工具

用法：
  node tools/cloud-save-admin.js list
  node tools/cloud-save-admin.js create <用户名> [--password-stdin]
  node tools/cloud-save-admin.js reset-password <用户名> [--password-stdin]
  node tools/cloud-save-admin.js disable <用户名>
  node tools/cloud-save-admin.js enable <用户名>
  node tools/cloud-save-admin.js clear-saves <用户名>
  node tools/cloud-save-admin.js delete <用户名>

环境变量：
  QLWQ_CLOUD_ADMIN_URL         管理接口地址，默认 ${DEFAULT_URL}
  QLWQ_CLOUD_ADMIN_CODE        可选：验证动态码时使用；不设置时交互输入
  QLWQ_CLOUD_ADMIN_TOKEN       可选：直接使用已有管理凭证，跳过动态码
  QLWQ_CLOUD_ADMIN_TOKEN_FILE  可选：本地凭证缓存路径，默认 ${TOKEN_FILE}

说明：
  - create / reset-password 未指定 --password-stdin 时会生成随机密码并只显示一次。
  - --password-stdin 从标准输入读取一行作为密码；动态码仍通过交互输入或环境变量提供。
  - 第一次操作验证一次动态码，服务端发放 10 分钟管理凭证；期间命令自动复用，过期后需重新验证。
    凭证不可续期，每次使用不会延长有效期。
  - 动态码按 UTC+8 的日期、小时、分钟口算，公式为 ((日期 + 小时 + 分钟) % 100 × 乘数 + 加数) % 100。
    服务端接受当前分钟和上一分钟，每个码只能使用一次；连续失败会暂时锁定管理操作。
  - 密码、动态码和管理凭证不会发送到除管理接口之外的地址；请勿写进命令参数或脚本历史。`);
}

function fail(message, code = 1) {
  console.error(message);
  process.exit(code);
}

function parseArgs(argv) {
  const args = argv.slice(2);
  const command = args.shift();
  const positional = [];
  const flags = new Set();
  for (const arg of args) {
    if (arg.startsWith('--')) flags.add(arg.slice(2));
    else positional.push(arg);
  }
  return { command, positional, flags };
}

function generatePassword() {
  return randomBytes(12).toString('base64url');
}

function readPasswordFromStdin() {
  let text = '';
  try {
    text = fs.readFileSync(0, 'utf8');
  } catch (err) {
    fail('无法读取标准输入：' + err.message);
  }
  return text.replace(/\r?\n$/, '');
}

async function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return String(await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

function askOnTty(question) {
  return new Promise((resolve, reject) => {
    let stream;
    try {
      stream = fs.createReadStream('/dev/tty');
    } catch (err) {
      reject(err);
      return;
    }
    let settled = false;
    let rl;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      try { if (rl) rl.close(); } catch (err) { /* 忽略 */ }
      try { stream.destroy(); } catch (err) { /* 忽略 */ }
      fn(value);
    };
    try {
      rl = readline.createInterface({ input: stream, output: process.stdout });
    } catch (err) {
      finish(reject, err);
      return;
    }
    stream.once('error', err => finish(reject, err));
    rl.once('SIGINT', () => finish(reject, new Error('cancelled')));
    rl.question(question).then(
      answer => finish(resolve, String(answer).trim()),
      err => finish(reject, err)
    );
  });
}

function tokenFilePath() {
  return process.env.QLWQ_CLOUD_ADMIN_TOKEN_FILE || TOKEN_FILE;
}

function readCachedToken(url) {
  try {
    const cached = JSON.parse(fs.readFileSync(tokenFilePath(), 'utf8'));
    if (!cached || typeof cached.token !== 'string' || !cached.token) return null;
    if (cached.url !== url) return null;
    const expiresAt = Date.parse(cached.expiresAt || '');
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
    return { token: cached.token, expiresAt: cached.expiresAt };
  } catch (err) {
    return null;
  }
}

function saveCachedToken(url, token, expiresAt) {
  const file = tokenFilePath();
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ url, token, expiresAt }) + '\n', { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (cleanupErr) { /* 忽略 */ }
    /* 缓存写不进去时仍可继续使用本次刚获取的凭证 */
  }
}

function clearCachedToken() {
  try {
    fs.unlinkSync(tokenFilePath());
  } catch (err) {
    if (err && err.code !== 'ENOENT') { /* 忽略清理失败 */ }
  }
}

async function readAdminCode() {
  const fromEnv = process.env.QLWQ_CLOUD_ADMIN_CODE;
  if (fromEnv != null && String(fromEnv).trim()) return String(fromEnv).trim();

  if (process.stdin.isTTY) {
    return ask('请输入当前两位动态码：');
  }

  try {
    return await askOnTty('请输入当前两位动态码：');
  } catch (err) {
    fail('当前不是交互终端，请通过环境变量 QLWQ_CLOUD_ADMIN_CODE 提供当前动态码。');
  }
}

async function postAdmin(url, payload, headers) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
  } catch (err) {
    clearTimeout(timer);
    if (err && err.name === 'AbortError') throw new Error('请求超时，请检查网络后重试。');
    throw new Error('请求失败：' + (err && err.message || err));
  } finally {
    clearTimeout(timer);
  }

  let data = null;
  try { data = await response.json(); } catch (err) { data = null; }
  return { ok: response.ok, status: response.status, data };
}

function resultMessage(result) {
  let message = (result.data && result.data.message) || ('请求失败（HTTP ' + result.status + '）');
  if (result.data && result.data.retryAfter) message += '，约 ' + result.data.retryAfter + ' 秒后可重试';
  return message;
}

async function loginAdmin(url) {
  const code = await readAdminCode();
  if (!/^\d{1,2}$/.test(code)) fail('动态码应为 1 到 2 位数字。');

  const result = await postAdmin(url, { action: 'auth.login' }, { 'X-QLWQ-Admin-Code': code });
  if (!result.ok) fail(resultMessage(result));

  const token = result.data && result.data.token;
  const expiresAt = result.data && result.data.expiresAt;
  if (typeof token !== 'string' || !token || typeof expiresAt !== 'string') {
    fail('管理接口返回了无效的登录响应。');
  }
  saveCachedToken(url, token, expiresAt);
  console.error('已获取 10 分钟管理凭证（不可续期），过期前无需再次输入动态码。');
  return token;
}

async function runAction(url, payload) {
  const explicitToken = process.env.QLWQ_CLOUD_ADMIN_TOKEN;
  if (explicitToken != null && String(explicitToken).trim()) {
    const result = await postAdmin(url, payload, { 'X-QLWQ-Admin-Token': String(explicitToken).trim() });
    if (!result.ok) fail(resultMessage(result));
    return result.data;
  }

  const cached = readCachedToken(url);
  if (cached) {
    const result = await postAdmin(url, payload, { 'X-QLWQ-Admin-Token': cached.token });
    if (result.ok) return result.data;
    if (result.status !== 401) fail(resultMessage(result));
    clearCachedToken();
  }

  const token = await loginAdmin(url);
  const result = await postAdmin(url, payload, { 'X-QLWQ-Admin-Token': token });
  if (!result.ok) {
    if (result.status === 401) {
      clearCachedToken();
      fail('新获取的管理凭证未被接受，请重试。');
    }
    fail(resultMessage(result));
  }
  return result.data;
}

function requireUsername(positional) {
  const username = positional[0];
  if (!username) fail('缺少用户名。');
  return username;
}

async function main() {
  const { command, positional, flags } = parseArgs(process.argv);
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    usage();
    return;
  }

  let action;
  let payload = {};
  let passwordToPrint = '';

  if (command === 'list') {
    action = 'users.list';
  } else if (command === 'create') {
    const username = requireUsername(positional);
    let password;
    if (flags.has('password-stdin')) password = readPasswordFromStdin();
    else {
      password = generatePassword();
      passwordToPrint = password;
    }
    action = 'users.create';
    payload = { username, password };
  } else if (command === 'reset-password') {
    const username = requireUsername(positional);
    let password;
    if (flags.has('password-stdin')) password = readPasswordFromStdin();
    else {
      password = generatePassword();
      passwordToPrint = password;
    }
    action = 'users.resetPassword';
    payload = { username, password };
  } else if (command === 'disable' || command === 'enable') {
    action = 'users.setDisabled';
    payload = { username: requireUsername(positional), disabled: command === 'disable' };
  } else if (command === 'clear-saves') {
    action = 'users.clearSaves';
    payload = { username: requireUsername(positional) };
  } else if (command === 'delete') {
    action = 'users.delete';
    payload = { username: requireUsername(positional) };
  } else {
    fail('未知命令：' + command + '\n');
    usage();
    process.exitCode = 1;
    return;
  }

  const url = process.env.QLWQ_CLOUD_ADMIN_URL || DEFAULT_URL;
  const result = await runAction(url, { action, ...payload });

  if (action === 'users.list') {
    const users = result.users || [];
    if (!users.length) {
      console.log('还没有云存档账号。');
      return;
    }
    for (const user of users) {
      const state = user.disabled ? '已禁用' : '正常';
      const locked = user.lockedUntil ? `\t登录锁定至 ${user.lockedUntil}` : '';
      console.log(`${user.username}\t${state}${locked}\t创建于 ${user.createdAt}`);
    }
    return;
  }

  if (passwordToPrint) {
    console.log(`账号：${payload.username}`);
    console.log(`新密码：${passwordToPrint}`);
    console.log('密码只显示这一次，请立即转交用户；忘记后重新执行 reset-password。');
    return;
  }

  if (action === 'users.create') console.log(`已创建账号：${payload.username}`);
  else if (action === 'users.resetPassword') console.log(`已重置密码并让 ${payload.username} 的旧登录失效`);
  else if (action === 'users.setDisabled') console.log(`${payload.username} 已${payload.disabled ? '禁用' : '启用'}，旧登录已失效`);
  else if (action === 'users.clearSaves') console.log(`已清理 ${payload.username} 的 ${result.deletedSaves || 0} 份云存档`);
  else if (action === 'users.delete') {
    console.log(`已删除账号：${payload.username}（同时清理了 ${result.deletedSaves || 0} 份云存档）`);
  }
}

main().catch(err => {
  console.error(err && err.message || err);
  process.exitCode = 1;
});
