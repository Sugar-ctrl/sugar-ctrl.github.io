#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const readline = require('node:readline/promises');
const { randomBytes } = require('node:crypto');

const DEFAULT_URL = 'https://e.qlwq.xyz/api/cloud-save-admin';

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
  QLWQ_CLOUD_ADMIN_URL    管理接口地址，默认 ${DEFAULT_URL}
  QLWQ_CLOUD_ADMIN_CODE   可选：当前两位动态码；不设置时交互输入

说明：
  - create / reset-password 未指定 --password-stdin 时会生成随机密码并只显示一次。
  - --password-stdin 从标准输入读取一行作为密码；动态码仍通过交互输入或环境变量提供。
  - 动态码按 UTC+8 的日期、小时、分钟口算，公式为 ((日期 + 小时 + 分钟) % 100 × 乘数 + 加数) % 100。
    服务端接受当前分钟和上一分钟，每个码只能使用一次；连续失败会暂时锁定管理操作。
  - 密码和动态码不会发送到除管理接口之外的地址；请勿把动态码写进命令参数或脚本历史。`);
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

async function requestAdmin(payload, code) {
  const url = process.env.QLWQ_CLOUD_ADMIN_URL || DEFAULT_URL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-QLWQ-Admin-Code': code
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
  } catch (err) {
    clearTimeout(timer);
    if (err && err.name === 'AbortError') fail('请求超时，请检查网络后重试。');
    fail('请求失败：' + (err && err.message || err));
  } finally {
    clearTimeout(timer);
  }

  let data = null;
  try { data = await response.json(); } catch (err) { data = null; }
  if (!response.ok) {
    let message = (data && data.message) || ('请求失败（HTTP ' + response.status + '）');
    if (data && data.retryAfter) message += '，约 ' + data.retryAfter + ' 秒后可重试';
    fail(message);
  }
  return data;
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

  const code = await readAdminCode();
  if (!/^\d{1,2}$/.test(code)) fail('动态码应为 1 到 2 位数字。');

  const result = await requestAdmin({ action, ...payload }, code);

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
