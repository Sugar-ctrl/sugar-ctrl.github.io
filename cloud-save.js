/* 棋乐无穷云存档客户端 v1（经典脚本，根壳与 neo 共用）
 *
 * 使用：
 *   QlwqCloudSave.isEnabled()
 *   QlwqCloudSave.saveFlow({ getState: async () => state })
 *   QlwqCloudSave.loadFlow({ applyState: async state => { ... } })
 *
 * 默认 API 地址：qlwq7.qlwq.xyz 使用同源 /api/cloud-save（EdgeOne 预览），
 * 其他域名使用 https://e.qlwq.xyz/api/cloud-save（生产）。
 * 本地调试可在加载本脚本前设置 window.QLWQ_CLOUD_API = 'http://localhost:.../api/cloud-save'。
 */
(function(){
  'use strict';

  const SLOT = 'main';
  const PREVIEW_HOST = 'qlwq7.qlwq.xyz';
  const DEFAULT_API = String(location.hostname || '').toLowerCase() === PREVIEW_HOST
    ? '/api/cloud-save'
    : 'https://e.qlwq.xyz/api/cloud-save';
  const API_BASE = String(window.QLWQ_CLOUD_API || DEFAULT_API).replace(/\/+$/, '');
  const IS_ABSOLUTE_API = /^https?:\/\//i.test(API_BASE);
  const IS_SAME_ORIGIN_API = API_BASE.startsWith('/') && !API_BASE.startsWith('//');
  const ENABLED = location.protocol !== 'file:' && (IS_ABSOLUTE_API || IS_SAME_ORIGIN_API);

  let currentUser;
  let dialog = null;
  let dialogSeq = 0;

  function isEnabled(){
    return ENABLED;
  }

  function escapeHtml(value){
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function describeGame(gameId){
    const id = String(gameId || '');
    const raw = id.replace(/^dlc_/, '');
    try {
      const base = (window.QileRegistry && window.QileRegistry.base) || [];
      const foundBase = base.find(g => g.id === raw);
      if (foundBase) return foundBase.name || raw;
      const list = (window.QileDLC && window.QileDLC.list) || [];
      const foundDlc = list.find(g => g.id === raw);
      if (foundDlc) return foundDlc.name || raw;
    } catch (err) {}
    return raw || '未知游戏';
  }

  function formatTime(value){
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return String(value || '未知时间');
    try {
      return date.toLocaleString('zh-CN', {
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
      });
    } catch (err) {
      return date.toISOString();
    }
  }

  function metaHtml(meta){
    const data = meta || {};
    return '<div class="qlwc-info"><dl>' +
      '<dt>游戏</dt><dd>' + escapeHtml(describeGame(data.game)) + '</dd>' +
      '<dt>保存时间</dt><dd>' + escapeHtml(formatTime(data.updatedAt)) + '</dd>' +
      '<dt>云端版本</dt><dd>第 ' + escapeHtml(data.rev) + ' 版</dd>' +
      '</dl></div>';
  }

  async function api(path, options){
    const opts = options || {};
    const method = opts.method || 'GET';
    const headers = { 'Accept': 'application/json' };
    let body;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    }
    if (method !== 'GET' && method !== 'HEAD') headers['X-QLWQ-CSRF'] = '1';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    let response;
    try {
      response = await fetch(API_BASE + path, {
        method,
        headers,
        body,
        credentials: 'include',
        cache: 'no-store',
        signal: controller.signal
      });
    } catch (err) {
      clearTimeout(timer);
      if (err && err.name === 'AbortError') throw new Error('请求超时，请检查网络后重试');
      throw new Error('网络连接失败，请检查网络后重试');
    }
    clearTimeout(timer);

    let data = null;
    try { data = await response.json(); } catch (err) { data = null; }
    if (!response.ok) {
      let message = data && data.message;
      if (!message) message = response.status === 401 ? '请先登录' : '云端存档请求失败（HTTP ' + response.status + '）';
      if (data && data.retryAfter) message += '（约 ' + data.retryAfter + ' 秒后可重试）';
      const error = new Error(message);
      error.status = response.status;
      error.code = data && data.error;
      error.data = data;
      throw error;
    }
    return data || {};
  }

  function cancelledError(){
    const err = new Error('cancelled');
    err.cancelled = true;
    return err;
  }

  function isActive(seq){
    return !!(dialog && dialog.seq === seq);
  }

  function updateAccountBar(){
    if (!dialog) return;
    const name = typeof currentUser === 'string' ? currentUser : '';
    dialog.accountEl.hidden = !name;
    dialog.accountNameEl.textContent = name;
    dialog.logoutBtn.disabled = false;
  }

  function closeDialog(target){
    const d = target || dialog;
    if (!d || dialog !== d) return;
    const onClose = d.onClose;
    d.onClose = null;
    dialog = null;
    d.overlay.remove();
    if (typeof onClose === 'function') {
      try { onClose(); } catch (err) {}
    }
  }

  async function handleLogout(){
    const d = dialog;
    if (!d || d.logoutBtn.disabled) return;
    d.logoutBtn.disabled = true;
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch (err) {
      d.logoutBtn.disabled = false;
      alert('退出登录失败：' + err.message);
      return;
    }
    currentUser = null;
    closeDialog(d);
  }

  function ensureDialog(title){
    if (dialog) closeDialog(dialog);
    const overlay = document.createElement('div');
    overlay.className = 'qlwc-overlay';
    overlay.innerHTML =
      '<div class="qlwc-dialog" role="dialog" aria-modal="true" aria-labelledby="qlwcTitle">' +
        '<div class="qlwc-head">' +
          '<div class="qlwc-title" id="qlwcTitle"></div>' +
          '<button type="button" class="qlwc-close" aria-label="关闭云存档窗口">×</button>' +
        '</div>' +
        '<div class="qlwc-body"></div>' +
        '<div class="qlwc-account" hidden>' +
          '<div>云存档账号：<strong></strong></div>' +
          '<button type="button">退出登录</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);

    const d = {
      seq: ++dialogSeq,
      overlay,
      titleEl: overlay.querySelector('.qlwc-title'),
      bodyEl: overlay.querySelector('.qlwc-body'),
      accountEl: overlay.querySelector('.qlwc-account'),
      accountNameEl: overlay.querySelector('.qlwc-account strong'),
      logoutBtn: overlay.querySelector('.qlwc-account button'),
      closeBtn: overlay.querySelector('.qlwc-close'),
      onClose: null
    };
    dialog = d;
    d.titleEl.textContent = title || '云存档';
    d.closeBtn.addEventListener('click', () => closeDialog(d));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeDialog(d);
    });
    d.logoutBtn.addEventListener('click', handleLogout);
    updateAccountBar();
    return d;
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dialog) closeDialog(dialog);
  });

  function setTitle(seq, title){
    if (!isActive(seq)) return;
    dialog.titleEl.textContent = title;
  }

  function setBody(seq, html){
    if (!isActive(seq)) return false;
    dialog.bodyEl.innerHTML = html;
    dialog.bodyEl.scrollTop = 0;
    return true;
  }

  function setLoading(seq, text){
    if (!isActive(seq)) return false;
    setBody(seq, '<p class="qlwc-muted"><span class="qlwc-spinner"></span>' + escapeHtml(text || '处理中…') + '</p>');
    return true;
  }

  function waitChoice(seq, bind){
    return new Promise(resolve => {
      if (!isActive(seq)) { resolve(null); return; }
      const d = dialog;
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (d.onClose === onClose) d.onClose = null;
        resolve(value);
      };
      const onClose = () => finish(null);
      d.onClose = onClose;
      try { bind(finish, d); } catch (err) { finish(null); }
    });
  }

  function retryScreen(seq, err){
    if (!isActive(seq)) return Promise.resolve(null);
    setTitle(seq, '云存档');
    const message = (err && err.message) || '操作失败，请稍后重试';
    const html =
      '<p>这次操作没有完成：</p>' +
      '<div class="qlwc-error">' + escapeHtml(message) + '</div>' +
      '<div class="qlwc-actions">' +
        '<button type="button" class="qlwc-btn" data-action="cancel">关闭</button>' +
        '<button type="button" class="qlwc-btn primary" data-action="retry">重试</button>' +
      '</div>';
    if (!setBody(seq, html)) return Promise.resolve(null);
    return waitChoice(seq, (finish) => {
      dialog.bodyEl.querySelector('[data-action="cancel"]').addEventListener('click', () => finish(null));
      dialog.bodyEl.querySelector('[data-action="retry"]').addEventListener('click', () => finish('retry'));
      dialog.bodyEl.querySelector('[data-action="retry"]').focus();
    });
  }

  function loginScreen(seq, hint){
    if (!isActive(seq)) return Promise.resolve(null);
    setTitle(seq, '登录云存档');
    setBody(seq,
      '<p>' + escapeHtml(hint || '登录后即可使用云存档。') + '</p>' +
      '<form id="qlwcLoginForm" novalidate>' +
        '<label class="qlwc-field"><span>用户名</span><input id="qlwcUsername" name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="32"></label>' +
        '<label class="qlwc-field"><span>密码</span><input id="qlwcPassword" name="password" type="password" autocomplete="current-password" maxlength="128"></label>' +
        '<div class="qlwc-error" id="qlwcLoginError" hidden></div>' +
        '<div class="qlwc-actions"><button type="submit" class="qlwc-btn primary" id="qlwcLoginSubmit">登录</button></div>' +
      '</form>' +
      '<p class="qlwc-muted">账号由站长开通。忘记密码请联系站长重置，没有自助注册或找回入口。</p>'
    );
    updateAccountBar();

    return new Promise(resolve => {
      const d = dialog;
      let settled = false;
      let busy = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (d.onClose === onClose) d.onClose = null;
        resolve(value);
      };
      const onClose = () => finish(null);
      d.onClose = onClose;

      const form = d.bodyEl.querySelector('#qlwcLoginForm');
      const usernameInput = d.bodyEl.querySelector('#qlwcUsername');
      const passwordInput = d.bodyEl.querySelector('#qlwcPassword');
      const submitBtn = d.bodyEl.querySelector('#qlwcLoginSubmit');
      const errorEl = d.bodyEl.querySelector('#qlwcLoginError');

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (busy || !isActive(seq)) return;
        const username = usernameInput.value.trim();
        const password = passwordInput.value;
        if (!username || !password) {
          errorEl.textContent = '请输入用户名和密码';
          errorEl.hidden = false;
          return;
        }
        busy = true;
        submitBtn.disabled = true;
        usernameInput.disabled = true;
        passwordInput.disabled = true;
        errorEl.hidden = true;
        try {
          const result = await api('/auth/login', {
            method: 'POST',
            json: { username, password }
          });
          currentUser = result.username;
          if (!isActive(seq)) { finish(null); return; }
          updateAccountBar();
          finish(currentUser);
        } catch (err) {
          busy = false;
          if (!isActive(seq)) { finish(null); return; }
          submitBtn.disabled = false;
          usernameInput.disabled = false;
          passwordInput.disabled = false;
          errorEl.textContent = err.message || '登录失败';
          errorEl.hidden = false;
          passwordInput.focus();
          passwordInput.select();
        }
      });
      setTimeout(() => {
        if (isActive(seq) && !busy) {
          (usernameInput.value ? passwordInput : usernameInput).focus();
        }
      }, 0);
    });
  }

  async function ensureLogin(seq, hint){
    if (currentUser) return currentUser;
    if (currentUser === undefined) {
      while (isActive(seq)) {
        setLoading(seq, '正在检查登录状态…');
        try {
          const me = await api('/auth/me');
          currentUser = me.username;
          break;
        } catch (err) {
          if (err.status === 401) {
            currentUser = null;
            break;
          }
          if (!isActive(seq)) return null;
          const retry = await retryScreen(seq, err);
          if (retry !== 'retry') return null;
        }
      }
    }
    if (!isActive(seq)) return null;
    if (currentUser) {
      updateAccountBar();
      return currentUser;
    }
    const user = await loginScreen(seq, hint || '登录后即可使用云存档。');
    return user || null;
  }

  async function authCall(seq, hint, fn){
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const user = await ensureLogin(seq, hint);
      if (!user || !isActive(seq)) throw cancelledError();
      try {
        return await fn();
      } catch (err) {
        if (err && err.status === 401 && attempt === 0) {
          currentUser = null;
          updateAccountBar();
          if (!isActive(seq)) throw cancelledError();
          const relogin = await loginScreen(seq, '登录已过期，请重新登录后继续。');
          if (!relogin || !isActive(seq)) throw cancelledError();
          setLoading(seq, '登录成功，正在继续…');
          continue;
        }
        throw err;
      }
    }
    throw new Error('登录失败，请重试');
  }

  function confirmOverwrite(seq, meta){
    setTitle(seq, '覆盖云端存档？');
    setBody(seq,
      '<p>云端已经有一份存档：</p>' +
      metaHtml(meta) +
      '<p>继续会把这份存档替换成你当前的棋局，旧存档无法恢复。</p>' +
      '<div class="qlwc-actions">' +
        '<button type="button" class="qlwc-btn" data-action="cancel">取消</button>' +
        '<button type="button" class="qlwc-btn primary" data-action="ok">覆盖云端</button>' +
      '</div>'
    );
    return waitChoice(seq, (finish) => {
      dialog.bodyEl.querySelector('[data-action="cancel"]').addEventListener('click', () => finish(false));
      dialog.bodyEl.querySelector('[data-action="ok"]').addEventListener('click', () => finish(true));
      dialog.bodyEl.querySelector('[data-action="cancel"]').focus();
    }).then(value => value === true);
  }

  function conflictScreen(seq, meta){
    setTitle(seq, '云端存档已更新');
    setBody(seq,
      '<p>云端存档刚刚被其他设备更新过：</p>' +
      metaHtml(meta) +
      '<p>如果仍然继续，会用你当前的棋局覆盖这份最新存档。</p>' +
      '<div class="qlwc-actions">' +
        '<button type="button" class="qlwc-btn" data-action="cancel">取消</button>' +
        '<button type="button" class="qlwc-btn danger" data-action="ok">仍然覆盖</button>' +
      '</div>'
    );
    return waitChoice(seq, (finish) => {
      dialog.bodyEl.querySelector('[data-action="cancel"]').addEventListener('click', () => finish(false));
      dialog.bodyEl.querySelector('[data-action="ok"]').addEventListener('click', () => finish(true));
      dialog.bodyEl.querySelector('[data-action="cancel"]').focus();
    }).then(value => value === true);
  }

  function saveSuccessScreen(seq, meta){
    setTitle(seq, '保存成功');
    const changed = meta && meta.game ? '<p>已保存到云端：</p>' + metaHtml(meta) : '<div class="qlwc-success">已保存到云端。</div>';
    setBody(seq,
      changed +
      '<div class="qlwc-actions"><button type="button" class="qlwc-btn primary" data-action="ok">完成</button></div>'
    );
    return waitChoice(seq, (finish) => {
      const button = dialog.bodyEl.querySelector('[data-action="ok"]');
      button.addEventListener('click', () => { closeDialog(); finish(true); });
      button.focus();
    });
  }

  function confirmLoad(seq, meta){
    setTitle(seq, '读取云端存档？');
    const current = typeof currentUser === 'string' ? '<p class="qlwc-muted">读取后会切换到对应游戏并恢复这份棋局。</p>' : '';
    setBody(seq,
      '<p>云端存档内容：</p>' +
      metaHtml(meta) +
      current +
      '<div class="qlwc-actions">' +
        '<button type="button" class="qlwc-btn" data-action="cancel">取消</button>' +
        '<button type="button" class="qlwc-btn primary" data-action="ok">读取这份存档</button>' +
      '</div>'
    );
    return waitChoice(seq, (finish) => {
      dialog.bodyEl.querySelector('[data-action="cancel"]').addEventListener('click', () => finish(false));
      dialog.bodyEl.querySelector('[data-action="ok"]').addEventListener('click', () => finish(true));
      dialog.bodyEl.querySelector('[data-action="cancel"]').focus();
    }).then(value => value === true);
  }

  function emptyCloudScreen(seq){
    setTitle(seq, '从云端读取');
    setBody(seq,
      '<div class="qlwc-info">云端还没有存档。请先在游戏中保存到云端。</div>' +
      '<div class="qlwc-actions"><button type="button" class="qlwc-btn primary" data-action="ok">知道了</button></div>'
    );
    return waitChoice(seq, (finish) => {
      const button = dialog.bodyEl.querySelector('[data-action="ok"]');
      button.addEventListener('click', () => { closeDialog(); finish(true); });
      button.focus();
    });
  }

  async function saveOnce(options){
    ensureDialog('保存到云端');
    const seq = dialog.seq;
    try {
      const metaResult = await authCall(seq, '登录后即可把当前棋局保存到云端。', () => api('/saves/' + SLOT + '?meta=1'));
      let currentMeta = metaResult.exists ? metaResult.meta : null;
      if (!isActive(seq)) return { done: true };

      if (currentMeta) {
        const overwrite = await confirmOverwrite(seq, currentMeta);
        if (!isActive(seq)) return { done: true };
        if (!overwrite) { closeDialog(); return { done: true }; }
      }

      if (!setLoading(seq, '正在读取当前棋局…')) return { done: true };
      const state = await options.getState();
      if (!isActive(seq)) return { done: true };
      if (!state) { closeDialog(); return { done: true }; }

      while (true) {
        if (!setLoading(seq, '正在保存到云端…')) return { done: true };
        try {
          const result = await authCall(seq, '登录已过期，请重新登录后保存。', () => api('/saves/' + SLOT, {
            method: 'PUT',
            json: { state, baseRev: currentMeta ? currentMeta.rev : 0 }
          }));
          if (!isActive(seq)) return { done: true };
          await saveSuccessScreen(seq, result.meta);
          return { done: true };
        } catch (err) {
          if (err && err.cancelled) throw err;
          if (err && err.status === 409) {
            const latest = err.data && err.data.meta;
            if (!isActive(seq)) return { done: true };
            if (!latest) throw err;
            currentMeta = latest;
            const force = await conflictScreen(seq, latest);
            if (!isActive(seq)) return { done: true };
            if (!force) { closeDialog(); return { done: true }; }
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      if (err && err.cancelled) { closeDialog(); return { done: true }; }
      if (!isActive(seq)) return { done: true };
      const retry = await retryScreen(seq, err);
      return { retry: retry === 'retry' };
    }
  }

  async function loadOnce(options){
    ensureDialog('从云端读取');
    const seq = dialog.seq;
    try {
      const metaResult = await authCall(seq, '登录后即可读取云端存档。', () => api('/saves/' + SLOT + '?meta=1'));
      if (!isActive(seq)) return { done: true };
      if (!metaResult.exists) {
        await emptyCloudScreen(seq);
        return { done: true };
      }

      const confirmed = await confirmLoad(seq, metaResult.meta);
      if (!isActive(seq)) return { done: true };
      if (!confirmed) { closeDialog(); return { done: true }; }

      if (!setLoading(seq, '正在读取云端存档…')) return { done: true };
      const result = await authCall(seq, '登录已过期，请重新登录后读取。', () => api('/saves/' + SLOT));
      if (!isActive(seq)) return { done: true };
      if (!result.exists || !result.state || typeof result.state !== 'object') {
        throw new Error('云端存档内容无效');
      }

      closeDialog();
      try {
        await options.applyState(result.state);
      } catch (err) {
        alert('无法读取云端存档：' + (err && err.message || err));
      }
      return { done: true };
    } catch (err) {
      if (err && err.cancelled) { closeDialog(); return { done: true }; }
      if (!isActive(seq)) return { done: true };
      const retry = await retryScreen(seq, err);
      return { retry: retry === 'retry' };
    }
  }

  function ensureEnabled(){
    if (ENABLED) return true;
    alert('云存档仅在线上版本可用');
    return false;
  }

  async function saveFlow(options){
    if (!ensureEnabled()) return;
    const opts = options || {};
    if (typeof opts.getState !== 'function') throw new Error('saveFlow 需要 getState');
    while (true) {
      const outcome = await saveOnce(opts);
      if (!outcome || !outcome.retry) return;
    }
  }

  async function loadFlow(options){
    if (!ensureEnabled()) return;
    const opts = options || {};
    if (typeof opts.applyState !== 'function') throw new Error('loadFlow 需要 applyState');
    while (true) {
      const outcome = await loadOnce(opts);
      if (!outcome || !outcome.retry) return;
    }
  }

  window.QlwqCloudSave = {
    isEnabled,
    saveFlow,
    loadFlow
  };
})();
