/* 棋乐无穷云存档管理页面（cloud-admin.html）
 *
 * 默认管理接口：qlwq7.qlwq.xyz 使用同源 /api/cloud-save-admin（EdgeOne 预览），
 * 其他域名使用 https://e.qlwq.xyz/api/cloud-save-admin（生产）。
 * 本地调试可在加载本脚本前设置 window.QLWQ_CLOUD_ADMIN_API = 'http://localhost:.../api/cloud-save-admin'。
 * 管理凭证（无状态 JWT）只保存在内存与 sessionStorage，清除后本地不再持有，不会写入 URL 或日志。
 */
(function(){
  'use strict';

  const PREVIEW_HOST = 'qlwq7.qlwq.xyz';
  const DEFAULT_API = String(location.hostname || '').toLowerCase() === PREVIEW_HOST
    ? '/api/cloud-save-admin'
    : 'https://e.qlwq.xyz/api/cloud-save-admin';
  const API_BASE = String(window.QLWQ_CLOUD_ADMIN_API || DEFAULT_API).replace(/\/+$/, '');
  const IS_ABSOLUTE_API = /^https?:\/\//i.test(API_BASE);
  const IS_SAME_ORIGIN_API = API_BASE.startsWith('/') && !API_BASE.startsWith('//');
  const ENABLED = location.protocol !== 'file:' && (IS_ABSOLUTE_API || IS_SAME_ORIGIN_API);
  const STORAGE_KEY = 'qlwq-cloud-admin-session:' + API_BASE;
  const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{1,31}$/;
  const REQUEST_TIMEOUT_MS = 20000;

  let session = null;
  let users = [];
  let busy = false;
  let modalState = null;

  const $ = id => document.getElementById(id);
  const loginPanel = $('loginPanel');
  const loginForm = $('loginForm');
  const codeInput = $('codeInput');
  const loginSubmit = $('loginSubmit');
  const loginError = $('loginError');
  const mainPanel = $('mainPanel');
  const tokenStatus = $('tokenStatus');
  const refreshBtn = $('refreshBtn');
  const logoutBtn = $('logoutBtn');
  const apiHint = $('apiHint');
  const globalMessage = $('globalMessage');
  const resultPanel = $('resultPanel');
  const resultTitle = $('resultTitle');
  const resultUsername = $('resultUsername');
  const resultPasswordWrap = $('resultPasswordWrap');
  const resultPassword = $('resultPassword');
  const copyPasswordBtn = $('copyPasswordBtn');
  const resultDismiss = $('resultDismiss');
  const createForm = $('createForm');
  const createUsername = $('createUsername');
  const createPassword = $('createPassword');
  const createSubmit = $('createSubmit');
  const createError = $('createError');
  const usersBody = $('usersBody');
  const usersEmpty = $('usersEmpty');
  const userSummary = $('userSummary');
  const modalOverlay = $('modalOverlay');
  const modalTitle = $('modalTitle');
  const modalMessage = $('modalMessage');
  const modalField = $('modalField');
  const modalFieldLabel = $('modalFieldLabel');
  const modalInput = $('modalInput');
  const modalError = $('modalError');
  const modalCancel = $('modalCancel');
  const modalConfirm = $('modalConfirm');

  /* ---------- 通用工具 ---------- */

  function formatTime(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return String(value);
    try {
      return date.toLocaleString('zh-CN', {
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
      });
    } catch (err) {
      return date.toISOString();
    }
  }

  function formatRemaining(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const minutes = String(Math.floor(total / 60)).padStart(2, '0');
    const seconds = String(total % 60).padStart(2, '0');
    return minutes + ':' + seconds;
  }

  function byteLength(text) {
    return new TextEncoder().encode(String(text || '')).length;
  }

  function validateUsername(raw) {
    const username = String(raw || '').trim().toLowerCase();
    if (!USERNAME_RE.test(username)) return { error: '用户名只能包含小写字母、数字、_、.、-，长度 2 到 32 位。' };
    return { username };
  }

  function validatePassword(password) {
    const length = byteLength(password);
    if (length < 8 || length > 128) return '密码长度需为 8 到 128 字节（UTF-8）。';
    return '';
  }

  function generatePassword() {
    const bytes = new Uint8Array(12);
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function setError(el, message) {
    if (!message) {
      el.textContent = '';
      el.hidden = true;
      return;
    }
    el.textContent = message;
    el.hidden = false;
  }

  function showBanner(message, type) {
    if (!message) {
      globalMessage.textContent = '';
      globalMessage.hidden = true;
      globalMessage.className = 'admin-banner';
      return;
    }
    globalMessage.textContent = message;
    globalMessage.className = 'admin-banner ' + (type || 'info');
    globalMessage.hidden = false;
  }

  function setBusyClass(flag) {
    document.body.classList.toggle('admin-busy', !!flag);
  }

  async function runExclusive(task) {
    if (busy) return;
    busy = true;
    setBusyClass(true);
    try {
      await task();
    } catch (err) {
      /* 单个流程应当自行处理错误；这里兜底避免未处理的 Promise 拒绝 */
      console.error('[cloud-admin] unexpected error', err && (err.name || err.message) || err);
    } finally {
      busy = false;
      setBusyClass(false);
    }
  }

  /* ---------- 管理凭证 ---------- */

  function readStoredSession() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.token !== 'string' || !parsed.token) return null;
      const expiresAtMs = Date.parse(parsed.expiresAt || '');
      if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
        sessionStorage.removeItem(STORAGE_KEY);
        return null;
      }
      return { token: parsed.token, expiresAt: parsed.expiresAt, expiresAtMs };
    } catch (err) {
      return null;
    }
  }

  function storeSession(value) {
    if (!value) return;
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
        token: value.token,
        expiresAt: value.expiresAt
      }));
    } catch (err) {
      /* sessionStorage 不可用时仍可在当前页面内使用 */
    }
  }

  function setSession(data) {
    const token = data && typeof data.token === 'string' ? data.token : '';
    let expiresAtMs = Date.parse(data && data.expiresAt || '');
    if (!token) throw new Error('管理接口返回了无效的登录响应。');
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
      const fallback = Number(data && data.expiresIn);
      expiresAtMs = Date.now() + (Number.isFinite(fallback) && fallback > 0 ? fallback * 1000 : 600000);
    }
    const expiresAt = data && typeof data.expiresAt === 'string' && Number.isFinite(Date.parse(data.expiresAt))
      ? data.expiresAt
      : new Date(expiresAtMs).toISOString();
    session = { token, expiresAt, expiresAtMs };
    storeSession(session);
  }

  function clearSession() {
    session = null;
    try { sessionStorage.removeItem(STORAGE_KEY); } catch (err) { /* 忽略 */ }
    hideResult();
  }

  function hasValidSession() {
    if (!session) return false;
    if (session.expiresAtMs <= Date.now()) {
      clearSession();
      return false;
    }
    return true;
  }

  function updateTokenStatus() {
    if (!session) return;
    const remaining = session.expiresAtMs - Date.now();
    if (remaining <= 0) return;
    tokenStatus.textContent = '凭证剩余 ' + formatRemaining(remaining);
    tokenStatus.classList.toggle('expiring', remaining <= 60000);
  }

  function tick() {
    if (!session) return;
    if (session.expiresAtMs <= Date.now()) {
      clearSession();
      showLogin('管理凭证已过期，请重新输入动态码。');
      return;
    }
    updateTokenStatus();
  }

  /* ---------- 管理接口 ---------- */

  async function adminApi(action, payload, options) {
    const opts = options || {};
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'X-QLWQ-CSRF': '1'
    };
    if (opts.code != null) headers['X-QLWQ-Admin-Code'] = String(opts.code);
    if (opts.token) headers['X-QLWQ-Admin-Token'] = String(opts.token);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let response;
    try {
      response = await fetch(API_BASE, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action, ...(payload || {}) }),
        cache: 'no-store',
        signal: controller.signal
      });
    } catch (err) {
      if (err && err.name === 'AbortError') throw new Error('请求超时，请检查网络后重试。');
      throw new Error('网络连接失败，请检查网络后重试。');
    } finally {
      clearTimeout(timer);
    }

    let data = null;
    try { data = await response.json(); } catch (err) { data = null; }
    if (!response.ok) {
      let message = data && data.message;
      if (!message) message = '管理请求失败（HTTP ' + response.status + '）';
      if (data && data.retryAfter) message += '（约 ' + data.retryAfter + ' 秒后可重试）';
      const error = new Error(message);
      error.status = response.status;
      error.code = data && data.error;
      error.data = data;
      throw error;
    }
    return data || {};
  }

  async function performAction(action, payload) {
    if (!hasValidSession()) {
      showLogin('管理凭证已过期，请重新输入动态码。');
      return null;
    }
    try {
      const data = await adminApi(action, payload, { token: session.token });
      if (data && typeof data.adminExpiresAt === 'string') {
        const ms = Date.parse(data.adminExpiresAt);
        if (Number.isFinite(ms) && ms > 0) {
          session.expiresAt = data.adminExpiresAt;
          session.expiresAtMs = ms;
          storeSession(session);
          updateTokenStatus();
        }
      }
      return data;
    } catch (err) {
      if (err.status === 401) {
        clearSession();
        showLogin('管理凭证无效或已过期，请重新输入动态码。');
        return null;
      }
      throw err;
    }
  }

  /* ---------- 登录与界面切换 ---------- */

  function hideResult() {
    resultTitle.textContent = '操作成功';
    resultUsername.textContent = '';
    resultPassword.textContent = '';
    resultPasswordWrap.hidden = true;
    resultPanel.hidden = true;
    copyPasswordBtn.textContent = '复制密码';
  }

  function showResult(title, username, password) {
    resultTitle.textContent = title;
    resultUsername.textContent = username;
    resultPassword.textContent = password || '';
    resultPasswordWrap.hidden = !password;
    copyPasswordBtn.textContent = '复制密码';
    resultPanel.hidden = false;
  }

  function showLogin(message) {
    mainPanel.hidden = true;
    loginPanel.hidden = false;
    tokenStatus.hidden = true;
    refreshBtn.hidden = true;
    logoutBtn.hidden = true;
    showBanner('');
    hideResult();
    setError(createError, '');
    users = [];
    usersBody.textContent = '';
    userSummary.textContent = '';
    usersEmpty.hidden = true;
    setError(loginError, message || '');
    if (ENABLED) {
      try { codeInput.focus(); } catch (err) { /* 忽略 */ }
    }
  }

  function showMain() {
    loginPanel.hidden = true;
    mainPanel.hidden = false;
    tokenStatus.hidden = false;
    refreshBtn.hidden = false;
    logoutBtn.hidden = false;
    setError(loginError, '');
    updateTokenStatus();
  }

  async function handleLogin(event) {
    if (event) event.preventDefault();
    if (busy) return;
    const code = String(codeInput.value || '').trim();
    if (!/^\d{1,2}$/.test(code)) {
      setError(loginError, '动态码应为 1 到 2 位数字。');
      codeInput.focus();
      return;
    }
    await runExclusive(async () => {
      setError(loginError, '');
      loginSubmit.disabled = true;
      try {
        const data = await adminApi('auth.login', {}, { code });
        setSession(data);
        codeInput.value = '';
        showMain();
        await loadUsers();
      } catch (err) {
        setError(loginError, err.message || '验证失败，请稍后重试。');
        codeInput.select();
      } finally {
        loginSubmit.disabled = false;
      }
    });
  }

  function handleLogout() {
    if (busy) return;
    clearSession();
    showLogin();
  }

  /* ---------- 账号列表 ---------- */

  function renderLoadingRow(text) {
    usersBody.textContent = '';
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5;
    td.className = 'admin-loading';
    td.textContent = text || '加载中…';
    tr.appendChild(td);
    usersBody.appendChild(tr);
    usersEmpty.hidden = true;
  }

  function addCell(tr, className) {
    const td = document.createElement('td');
    if (className) td.className = className;
    tr.appendChild(td);
    return td;
  }

  function addRowButton(container, label, className, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'admin-btn small' + (className ? ' ' + className : '');
    btn.textContent = label;
    btn.addEventListener('click', () => {
      if (busy) return;
      runExclusive(() => onClick());
    });
    container.appendChild(btn);
  }

  function updateSummary() {
    const now = Date.now();
    const disabled = users.filter(user => user.disabled).length;
    const locked = users.filter(user => {
      const time = Date.parse(user.lockedUntil || '');
      return Number.isFinite(time) && time > now;
    }).length;
    let text = '共 ' + users.length + ' 个账号';
    if (disabled) text += '，已禁用 ' + disabled;
    if (locked) text += '，登录锁定 ' + locked;
    userSummary.textContent = text;
  }

  function renderUsers() {
    usersBody.textContent = '';
    updateSummary();
    if (!users.length) {
      usersEmpty.hidden = false;
      return;
    }
    usersEmpty.hidden = true;

    for (const user of users) {
      const tr = document.createElement('tr');

      const nameTd = addCell(tr);
      const nameEl = document.createElement('span');
      nameEl.className = 'admin-username';
      nameEl.textContent = user.username;
      nameTd.appendChild(nameEl);

      const statusTd = addCell(tr);
      const statusWrap = document.createElement('div');
      statusWrap.className = 'admin-status-cell';
      const stateEl = document.createElement('span');
      stateEl.className = 'admin-status ' + (user.disabled ? 'disabled' : 'normal');
      stateEl.textContent = user.disabled ? '已禁用' : '正常';
      statusWrap.appendChild(stateEl);
      const lockedMs = Date.parse(user.lockedUntil || '');
      if (Number.isFinite(lockedMs) && lockedMs > Date.now()) {
        const lockedEl = document.createElement('span');
        lockedEl.className = 'admin-status locked';
        lockedEl.textContent = '登录锁定至 ' + formatTime(user.lockedUntil);
        statusWrap.appendChild(lockedEl);
      }
      statusTd.appendChild(statusWrap);

      addCell(tr).textContent = formatTime(user.createdAt);
      addCell(tr).textContent = formatTime(user.updatedAt);

      const actionsTd = addCell(tr);
      const actions = document.createElement('div');
      actions.className = 'admin-row-actions';
      actionsTd.appendChild(actions);
      addRowButton(actions, '重置密码', '', () => resetPasswordFlow(user));
      addRowButton(actions, user.disabled ? '启用' : '禁用', '', () => setDisabledFlow(user));
      addRowButton(actions, '清空存档', '', () => clearSavesFlow(user));
      addRowButton(actions, '删除', 'danger', () => deleteFlow(user));

      usersBody.appendChild(tr);
    }
  }

  async function loadUsers() {
    renderLoadingRow('加载账号列表…');
    try {
      const data = await performAction('users.list', {});
      if (!data) return;
      users = Array.isArray(data.users) ? data.users : [];
      renderUsers();
    } catch (err) {
      renderLoadingRow('加载失败');
      showBanner('加载账号列表失败：' + (err.message || '请稍后重试'), 'error');
    }
  }

  /* ---------- 创建、重置密码与账号操作 ---------- */

  async function handleCreate(event) {
    if (event) event.preventDefault();
    if (busy) return;
    const checked = validateUsername(createUsername.value);
    if (checked.error) {
      setError(createError, checked.error);
      createUsername.focus();
      return;
    }
    const username = checked.username;
    let password = createPassword.value;
    const generated = password === '';
    if (!generated) {
      const problem = validatePassword(password);
      if (problem) {
        setError(createError, problem);
        createPassword.focus();
        return;
      }
    } else {
      password = generatePassword();
    }

    await runExclusive(async () => {
      setError(createError, '');
      createSubmit.disabled = true;
      try {
        const data = await performAction('users.create', { username, password });
        if (!data) return;
        createForm.reset();
        showBanner('');
        showResult(
          generated ? '已创建账号并生成随机密码' : '已创建账号',
          username,
          generated ? password : ''
        );
        await loadUsers();
      } catch (err) {
        setError(createError, err.message || '创建账号失败，请稍后重试。');
      } finally {
        createSubmit.disabled = false;
      }
    });
  }

  async function resetPasswordFlow(user) {
    const answer = await openModal({
      title: '重置 ' + user.username + ' 的密码',
      message: '重置后该账号的旧登录会立即失效。留空则自动生成随机密码，新密码只显示一次。',
      confirmText: '重置密码',
      input: {
        label: '新密码（留空自动生成）',
        placeholder: '至少 8 个字符；留空自动生成'
      },
      validate: value => (value ? validatePassword(value) : '')
    });
    if (!answer || !answer.confirmed) return;

    let password = answer.value;
    const generated = password === '';
    if (generated) password = generatePassword();

    try {
      const data = await performAction('users.resetPassword', { username: user.username, password });
      if (!data) return;
      showBanner('');
      showResult(
        generated ? '已重置密码并生成随机密码' : '已重置密码',
        user.username,
        generated ? password : ''
      );
      showBanner('旧登录已失效。', 'success');
      await loadUsers();
    } catch (err) {
      showBanner('重置密码失败：' + (err.message || '请稍后重试'), 'error');
    }
  }

  async function setDisabledFlow(user) {
    const nextDisabled = !user.disabled;
    const answer = await openModal({
      title: nextDisabled ? '禁用账号' : '启用账号',
      message: nextDisabled
        ? '禁用后 ' + user.username + ' 会立即退出登录，且无法继续登录。'
        : '启用后 ' + user.username + ' 可以重新登录。',
      confirmText: nextDisabled ? '禁用' : '启用',
      danger: nextDisabled
    });
    if (!answer || !answer.confirmed) return;

    try {
      const data = await performAction('users.setDisabled', {
        username: user.username,
        disabled: nextDisabled
      });
      if (!data) return;
      showBanner(
        user.username + ' 已' + (nextDisabled ? '禁用' : '启用') + '，旧登录已失效。',
        'success'
      );
      await loadUsers();
    } catch (err) {
      showBanner((nextDisabled ? '禁用' : '启用') + '账号失败：' + (err.message || '请稍后重试'), 'error');
    }
  }

  async function clearSavesFlow(user) {
    const answer = await openModal({
      title: '清空云存档',
      message: '将删除 ' + user.username + ' 的全部云存档，账号会保留。此操作无法撤销。',
      confirmText: '清空存档',
      danger: true
    });
    if (!answer || !answer.confirmed) return;

    try {
      const data = await performAction('users.clearSaves', { username: user.username });
      if (!data) return;
      showBanner('已清理 ' + user.username + ' 的 ' + (data.deletedSaves || 0) + ' 份云存档。', 'success');
    } catch (err) {
      showBanner('清空存档失败：' + (err.message || '请稍后重试'), 'error');
    }
  }

  async function deleteFlow(user) {
    const answer = await openModal({
      title: '删除账号',
      message: '将永久删除账号 ' + user.username + '、全部云存档和登录会话，无法恢复。',
      confirmText: '删除账号',
      danger: true
    });
    if (!answer || !answer.confirmed) return;

    try {
      const data = await performAction('users.delete', { username: user.username });
      if (!data) return;
      hideResult();
      showBanner(
        '已删除账号 ' + user.username + '（同时清理了 ' + (data.deletedSaves || 0) + ' 份云存档）。',
        'success'
      );
      await loadUsers();
    } catch (err) {
      showBanner('删除账号失败：' + (err.message || '请稍后重试'), 'error');
    }
  }

  /* ---------- 确认弹窗 ---------- */

  function setModalError(message) {
    setError(modalError, message || '');
  }

  function openModal(options) {
    return new Promise(resolve => {
      if (modalState) {
        const previous = modalState;
        modalState = null;
        previous.resolve({ confirmed: false, value: '' });
      }
      modalState = { resolve, options };
      modalTitle.textContent = options.title || '';
      modalMessage.textContent = options.message || '';
      modalConfirm.textContent = options.confirmText || '确定';
      modalConfirm.className = 'admin-btn ' + (options.danger ? 'danger' : 'primary');
      setModalError('');
      if (options.input) {
        modalField.hidden = false;
        modalFieldLabel.textContent = options.input.label || '';
        modalInput.placeholder = options.input.placeholder || '';
        modalInput.value = '';
        modalInput.type = 'password';
      } else {
        modalField.hidden = true;
        modalInput.value = '';
      }
      modalOverlay.hidden = false;
      try {
        (options.input ? modalInput : modalConfirm).focus();
      } catch (err) { /* 忽略 */ }
    });
  }

  function closeModal(result) {
    if (!modalState) return;
    const state = modalState;
    modalState = null;
    modalOverlay.hidden = true;
    modalInput.value = '';
    setModalError('');
    state.resolve(result || { confirmed: false, value: '' });
  }

  function confirmModal() {
    if (!modalState) return;
    const options = modalState.options;
    const value = options.input ? modalInput.value : '';
    if (typeof options.validate === 'function') {
      const problem = options.validate(value);
      if (problem) {
        setModalError(problem);
        if (options.input) modalInput.focus();
        return;
      }
    }
    closeModal({ confirmed: true, value });
  }

  /* ---------- 事件绑定与初始化 ---------- */

  function bindEvents() {
    loginForm.addEventListener('submit', handleLogin);
    codeInput.addEventListener('input', () => {
      codeInput.value = codeInput.value.replace(/\D+/g, '').slice(0, 2);
    });

    logoutBtn.addEventListener('click', handleLogout);

    refreshBtn.addEventListener('click', () => {
      if (busy) return;
      runExclusive(async () => {
        refreshBtn.disabled = true;
        try {
          showBanner('');
          await loadUsers();
        } finally {
          refreshBtn.disabled = false;
        }
      });
    });

    createForm.addEventListener('submit', handleCreate);

    resultDismiss.addEventListener('click', hideResult);
    copyPasswordBtn.addEventListener('click', async () => {
      const password = resultPassword.textContent || '';
      if (!password) return;
      try {
        await navigator.clipboard.writeText(password);
        copyPasswordBtn.textContent = '已复制';
      } catch (err) {
        copyPasswordBtn.textContent = '复制失败，请手动复制';
      }
      setTimeout(() => {
        if (!resultPasswordWrap.hidden) copyPasswordBtn.textContent = '复制密码';
      }, 2000);
    });

    modalCancel.addEventListener('click', () => closeModal({ confirmed: false, value: '' }));
    modalConfirm.addEventListener('click', confirmModal);
    modalOverlay.addEventListener('click', event => {
      if (event.target === modalOverlay) closeModal({ confirmed: false, value: '' });
    });
    modalInput.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        confirmModal();
      }
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && modalState) {
        event.preventDefault();
        closeModal({ confirmed: false, value: '' });
      }
    });
  }

  function init() {
    apiHint.textContent = '管理接口：' + API_BASE;
    if (!ENABLED) {
      showLogin('当前页面无法调用管理接口。请通过部署后的 https 页面访问，或在加载脚本前设置 window.QLWQ_CLOUD_ADMIN_API。');
      loginSubmit.disabled = true;
      return;
    }
    bindEvents();
    session = readStoredSession();
    if (session && hasValidSession()) {
      showMain();
      runExclusive(() => loadUsers());
    } else {
      session = null;
      showLogin();
    }
    setInterval(tick, 1000);
  }

  init();
})();
