/* 棋乐无穷 5.5 · 壳逻辑（经典脚本，支持 file://） */
(function(){
  const BASE = window.QileRegistry.base;
  const DLC = window.QileDLC;

  const hall = document.getElementById('hall');
  const container = document.getElementById('gameContainer');
  const homeBtn = document.getElementById('homeBtn');
  const openFrameBtn = document.getElementById('openFrameBtn');
  const saveDropdown = document.getElementById('saveDropdown');
  const loadDropdown = document.getElementById('loadDropdown');
  const entriesBox = document.getElementById('entries');
  const dlcContainer = document.getElementById('dlcContainer');
  const bgmAudio = document.getElementById('bgmAudio');
  const bgmBtn = document.getElementById('bgmBtn');
  const saveCloudBtn = document.getElementById('saveCloud');
  const loadCloudBtn = document.getElementById('loadCloud');
  const cloudSave = (window.QlwqCloudSave && typeof window.QlwqCloudSave.isEnabled === 'function' && window.QlwqCloudSave.isEnabled())
    ? window.QlwqCloudSave
    : null;
  if (!cloudSave) {
    if (saveCloudBtn) saveCloudBtn.style.display = 'none';
    if (loadCloudBtn) loadCloudBtn.style.display = 'none';
  }

  let currentRouteId = null;
  let currentGame = null;
  let currentInstance = null;
  let loadToken = 0;
  let loading = false;
  let bgmPlaying = false;
  let serverDlcsLoaded = false;
  const loadedScripts = new Set();
  const loadedStyles = new Set();

  /* iframe 存档桥 */
  const FRAME_CHANNEL = 'qlwq-save';
  const FRAME_VERSION = 1;
  const FRAME_TIMEOUT = 8000;
  let currentFrame = null;
  let frameReqSeq = 0;

  /* ---------- 路由 ---------- */
  function getRoute(){ return location.hash.replace('#/','').replace('#','') || ''; }
  function goHome(){ location.hash = ''; }
  function goGame(id){ location.hash = '/' + id; }
  function closeDropdowns(){ saveDropdown.classList.remove('open'); loadDropdown.classList.remove('open'); }

  function findBase(id){ return BASE.find(g => g.id === id) || null; }
  function findDlc(id){ return DLC.find(id); }

  /* ---------- 按需加载 ---------- */
  function loadScript(src){
    if (loadedScripts.has(src)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => { loadedScripts.add(src); resolve(); };
      s.onerror = () => reject(new Error('脚本加载失败：' + src));
      document.head.appendChild(s);
    });
  }

  function loadStyle(href){
    if (loadedStyles.has(href)) return Promise.resolve();
    return new Promise(resolve => {
      const l = document.createElement('link');
      l.rel = 'stylesheet';
      l.href = href;
      l.onload = () => { loadedStyles.add(href); resolve(); };
      l.onerror = () => { loadedStyles.add(href); resolve(); };
      document.head.appendChild(l);
    });
  }

  function runInlineScript(code, key){
    if (loadedScripts.has(key)) return;
    const s = document.createElement('script');
    s.setAttribute('data-dlc', key);
    s.textContent = code;
    document.body.appendChild(s);
    loadedScripts.add(key);
  }

  /* 首次进入包内游戏前执行包级公共脚本（同步注册，异步加载） */
  async function ensurePackCommon(pack){
    if (!pack || !Array.isArray(pack.common) || !pack.common.length) return;
    if (pack.commonLoaded) return;
    if (!pack.commonPromise) {
      pack.commonPromise = (async () => {
        for (const c of pack.common) {
          if (c.text != null) {
            runInlineScript(c.text, 'vfs-common:' + pack.id + ':' + c.rel);
          } else if (c.url) {
            await loadScript(c.url);
          }
        }
        pack.commonLoaded = true;
      })();
    }
    try {
      await pack.commonPromise;
    } catch (err) {
      pack.commonPromise = null;
      throw err;
    }
  }

  function scriptPath(g){
    if (g.script) return g.script;
    if (g.dir) return g.dir + '/main.js';
    return null;
  }

  function stylePath(g, isDlc){
    if (g.style) return g.style.indexOf('/') >= 0 ? g.style : (g.dir ? g.dir + '/' + g.style : g.style);
    if (isDlc && g.dir) return g.dir + '/style.css';
    return null;
  }

  function iconHtml(icon){
    if (icon === 'icon-circle-x') return '<div class="icon-circle-x">✕</div>';
    if (icon === 'icon-othello') return '<div class="icon-othello"></div>';
    return icon;
  }

  /* ---------- 大厅渲染 ---------- */
  function renderEntries(){
    entriesBox.innerHTML = '';
    BASE.forEach(g => {
      const d = document.createElement('div');
      d.className = 'entry' + (currentRouteId === g.id ? ' active' : '');
      d.innerHTML = '<div class="ico">' + iconHtml(g.icon) + '</div><div><div class="nm">' + g.name + '</div></div><div class="sub">' + g.sub + '</div>';
      d.onclick = () => goGame(g.id);
      entriesBox.appendChild(d);
    });
  }

  function renderDlcRows(){
    if (!dlcContainer) return;
    dlcContainer.innerHTML = '';
    DLC.rows.forEach(row => {
      const section = document.createElement('div');
      section.className = 'dlc-section';

      const title = document.createElement('div');
      title.className = 'hall-title';
      title.style.marginTop = '6px';
      title.textContent = '✨ ' + row.title;
      section.appendChild(title);

      const rowEl = document.createElement('div');
      rowEl.className = 'dlc-row';

      row.games.forEach(g => {
        const d = document.createElement('div');
        d.className = 'dlc-entry' + (currentRouteId === 'dlc_' + g.id ? ' active' : '');
        d.innerHTML = '<div class="ico">' + iconHtml(g.icon) + '</div><div><div class="nm">' + g.name + '</div></div><div class="sub">' + g.sub + '</div>';
        d.onclick = () => goGame('dlc_' + g.id);
        rowEl.appendChild(d);
      });

      if (row.games.length === 0) {
        const add = document.createElement('div');
        add.className = 'dlc-placeholder';
        add.innerHTML = '<div class="plus-icon">+</div><div class="dlc-hint">导入 DLC</div>';
        add.onclick = () => {
          DLC.currentRow = row;
          document.getElementById('dlcFileInput').click();
        };
        rowEl.appendChild(add);
      }

      section.appendChild(rowEl);
      dlcContainer.appendChild(section);
    });
  }

  function ensureDlcTrailingRow(){
    const rows = DLC.rows;
    while (rows.length > 1 && rows[rows.length - 1].games.length === 0 && rows[rows.length - 2].games.length === 0) {
      rows.pop();
    }
    const last = rows[rows.length - 1];
    if (!last || last.games.length > 0) rows.push({ title: 'DLC 扩展', games: [] });
  }

  /* ---------- 显示/隐藏 ---------- */
  function showHall(){
    loadToken++;
    destroyFrameSession();
    loading = false;
    currentRouteId = null;
    currentGame = null;
    currentInstance = null;
    hall.style.display = 'flex';
    container.innerHTML = '';
    homeBtn.style.display = 'none';
    if (openFrameBtn) openFrameBtn.style.display = 'none';
    saveDropdown.style.display = 'none';
    loadDropdown.style.display = 'inline-block';
    renderEntries();
    renderDlcRows();
    closeDropdowns();
  }

  function showGame(g){
    hall.style.display = 'none';
    homeBtn.style.display = 'inline-block';
    const frame = g && g.frame;
    const saveable = !g || g.saveable !== false;
    /* frame 游戏等握手成功后再由 updateSaveControls 显示保存按钮 */
    saveDropdown.style.display = (saveable && !frame) ? 'inline-block' : 'none';
    loadDropdown.style.display = 'none';
    if (openFrameBtn) {
      if (frame) {
        openFrameBtn.style.display = 'inline-block';
        openFrameBtn.href = frame.src;
        openFrameBtn.title = '在新标签页打开：' + frame.src;
      } else {
        openFrameBtn.style.display = 'none';
        openFrameBtn.removeAttribute('href');
        openFrameBtn.removeAttribute('title');
      }
    }
    closeDropdowns();
  }

  /* ---------- 游戏加载 ---------- */
  async function loadBaseGame(g){
    const token = ++loadToken;
    destroyFrameSession();
    loading = true;
    currentRouteId = g.id;
    currentGame = g;
    currentInstance = null;
    container.innerHTML = '';
    renderEntries();
    try {
      const style = stylePath(g, false);
      if (style) await loadStyle(style);
      const script = scriptPath(g);
      if (script) await loadScript(script);
      if (token !== loadToken) return;
      const mod = window.__games && window.__games[g.id];
      if (!mod || typeof mod.init !== 'function') throw new Error('游戏未注册：' + g.id);
      currentInstance = mod.init(container) || null;
    } catch (err) {
      console.error(err);
      container.innerHTML = '<div class="panel">游戏加载失败：' + err.message + '</div>';
    } finally {
      if (token === loadToken) loading = false;
    }
  }

  async function loadDlcGame(g){
    const token = ++loadToken;
    destroyFrameSession();
    loading = true;
    currentRouteId = 'dlc_' + g.id;
    currentGame = g;
    currentInstance = null;
    container.innerHTML = '';
    renderEntries();
    renderDlcRows();
    try {
      const pack = g.packId ? DLC.getPack(g.packId) : null;
      const packName = pack ? pack.name : 'DLC';

      if (pack) await ensurePackCommon(pack);

      if (g.styleText != null) {
        const css = DLC.resolveCssUrls(g.packId, g.styleRel, g.styleText);
        injectScopedDlcStyle(css, packName, 'vfs-style:' + g.packId + ':' + g.styleRel);
      } else if (g.styleUrl) {
        await loadStyle(g.styleUrl);
      } else if (!g.noStyle) {
        const style = stylePath(g, true);
        if (style) await loadStyle(style);
      }

      if (g.scriptText != null) {
        runInlineScript(g.scriptText, 'vfs-script:' + g.packId + ':' + g.scriptRel);
      } else if (g.scriptUrl) {
        await loadScript(g.scriptUrl);
      } else {
        const script = scriptPath(g);
        if (script) await loadScript(script);
      }

      if (token !== loadToken) return;
      container.dataset.gameId = g.id;
      container.dataset.packId = g.packId || '';

      const mod = window.__games && window.__games[g.id];
      let inst = null;
      if (mod && typeof mod.init === 'function') inst = mod.init(container);
      else if (g.loader && typeof window[g.loader] === 'function') inst = window[g.loader](container);
      else throw new Error('DLC 初始化函数未找到：' + (g.loader || g.id));
      currentInstance = (inst && typeof inst === 'object') ? inst : null;
    } catch (err) {
      console.error(err);
      container.innerHTML = '<div class="panel">DLC 加载失败：' + err.message + '</div>';
    } finally {
      if (token === loadToken) loading = false;
    }
  }

  /* ---------- iframe 外链游戏 ---------- */
  function frameOrigin(src){
    try {
      const url = new URL(src, location.href);
      return url.protocol === 'file:' ? 'null' : url.origin;
    } catch (err) {
      return 'null';
    }
  }

  function frameTargetOrigin(origin){
    return (!origin || origin === 'null') ? '*' : origin;
  }

  function createFrameSession(g, iframe, frame){
    return {
      g, iframe, frame,
      origin: frameOrigin(frame.src),
      ready: false,
      caps: {},
      pending: new Map(),
      readyWaiters: [],
      dead: false
    };
  }

  function destroyFrameSession(){
    const session = currentFrame;
    if (!session) return;
    currentFrame = null;
    session.dead = true;
    const err = new Error('游戏已关闭');
    session.pending.forEach(p => p.reject(err));
    session.pending.clear();
    session.readyWaiters.splice(0).forEach(w => w.reject(err));
  }

  function postToFrame(session, msg){
    if (!session || session.dead) return false;
    const win = session.iframe && session.iframe.contentWindow;
    if (!win) return false;
    try {
      win.postMessage(Object.assign({
        channel: FRAME_CHANNEL,
        version: FRAME_VERSION
      }, msg), frameTargetOrigin(session.origin));
      return true;
    } catch (err) {
      return false;
    }
  }

  function sendFrameHello(session){
    postToFrame(session, { type: 'hello' });
  }

  function frameCanSave(session){
    return !!(session && !session.dead && session.ready &&
      session.caps.getState && session.caps.setState &&
      (!session.g || session.g.saveable !== false));
  }

  function updateSaveControls(){
    const frame = currentGame && currentGame.frame;
    const saveable = currentGame && currentGame.saveable !== false;
    const visible = !!(currentGame && saveable && (!frame || frameCanSave(currentFrame)));
    saveDropdown.style.display = visible ? 'inline-block' : 'none';
  }

  function handleFrameReady(session, msg){
    if (session.dead) return;
    const caps = (msg && msg.caps && typeof msg.caps === 'object') ? msg.caps : {};
    session.ready = true;
    session.caps = {
      getState: caps.getState !== false,
      setState: caps.setState !== false,
      canSave: caps.canSave !== false
    };
    session.readyWaiters.splice(0).forEach(w => w.resolve());
    if (session === currentFrame) updateSaveControls();
  }

  function waitFrameReady(session, timeout){
    timeout = timeout || FRAME_TIMEOUT;
    if (!session || session.dead) return Promise.reject(new Error('游戏已关闭'));
    if (session.ready) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const entry = {};
      const timer = setTimeout(() => {
        const idx = session.readyWaiters.indexOf(entry);
        if (idx >= 0) session.readyWaiters.splice(idx, 1);
        reject(new Error('游戏初始化超时'));
      }, timeout);
      entry.resolve = () => { clearTimeout(timer); resolve(); };
      entry.reject = (err) => { clearTimeout(timer); reject(err); };
      session.readyWaiters.push(entry);
    });
  }

  function frameRequest(session, type, extra, replyType, timeout){
    return new Promise((resolve, reject) => {
      if (!session || session.dead) { reject(new Error('游戏已关闭')); return; }
      const id = 'r' + (++frameReqSeq);
      const timer = setTimeout(() => {
        if (session.pending.delete(id)) reject(new Error('游戏响应超时'));
      }, timeout || FRAME_TIMEOUT);
      session.pending.set(id, {
        replyType,
        resolve: (msg) => { clearTimeout(timer); resolve(msg); },
        reject: (err) => { clearTimeout(timer); reject(err); }
      });
      const ok = postToFrame(session, Object.assign({ type, id }, extra || {}));
      if (!ok) {
        session.pending.delete(id);
        clearTimeout(timer);
        reject(new Error('无法连接游戏页面'));
      }
    });
  }

  window.addEventListener('message', (e) => {
    const session = currentFrame;
    if (!session || session.dead) return;
    if (!session.iframe || e.source !== session.iframe.contentWindow) return;
    if (e.origin !== (session.origin || 'null')) return;
    const msg = e.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.channel !== FRAME_CHANNEL || msg.version !== FRAME_VERSION) return;
    if (msg.type === 'ready') {
      handleFrameReady(session, msg);
      return;
    }
    if (msg.id == null) return;
    const pending = session.pending.get(msg.id);
    if (!pending) return;
    if (pending.replyType && msg.type !== pending.replyType) return;
    session.pending.delete(msg.id);
    pending.resolve(msg);
  });

  function mountFrameGame(g, routeId){
    const token = ++loadToken;
    destroyFrameSession();
    loading = false;
    currentRouteId = routeId;
    currentGame = g;
    currentInstance = null;
    container.innerHTML = '';
    renderEntries();
    renderDlcRows();
    if (token !== loadToken) return;

    const frame = g.frame;
    const wrap = document.createElement('div');
    wrap.className = 'frame-page active';

    const iframe = document.createElement('iframe');
    iframe.className = 'frame-view';
    iframe.title = frame.title || g.name || 'DLC';
    iframe.setAttribute('allowfullscreen', '');
    if (frame.allow) iframe.setAttribute('allow', frame.allow);
    if (frame.sandbox != null) iframe.setAttribute('sandbox', frame.sandbox);
    if (frame.referrerpolicy) iframe.setAttribute('referrerpolicy', frame.referrerpolicy);

    const session = createFrameSession(g, iframe, frame);
    currentFrame = session;
    iframe.addEventListener('load', () => {
      if (session.dead || session.ready) return;
      sendFrameHello(session);
    });
    iframe.src = frame.src;
    wrap.appendChild(iframe);

    container.dataset.gameId = g.id;
    container.dataset.packId = g.packId || '';
    container.appendChild(wrap);
    updateSaveControls();
  }

  /* ---------- 流量统计（GoatCounter） ---------- */
  const analyticsQueue = [];
  let analyticsTimer = null;

  function flushAnalytics(){
    if (!window.goatcounter || typeof window.goatcounter.count !== 'function') return false;
    while (analyticsQueue.length) window.goatcounter.count(analyticsQueue.shift());
    return true;
  }

  function trackPage(path, title){
    if (location.protocol === 'file:') return;
    analyticsQueue.push({ path: path, title: title || '' });
    if (flushAnalytics() || analyticsTimer) return;
    let tries = 0;
    analyticsTimer = setInterval(() => {
      if (flushAnalytics() || ++tries >= 50) {
        clearInterval(analyticsTimer);
        analyticsTimer = null;
        if (tries >= 50) analyticsQueue.length = 0;
      }
    }, 100);
  }

  function trackGame(g){
    trackPage('/games/' + g.id, g.name || g.id);
  }

  async function route(){
    const id = getRoute();

    if (id && id.indexOf('dlc_') === 0) {
      const g = findDlc(id.slice(4));
      if (!g) {
        if (location.protocol !== 'file:' && !serverDlcsLoaded) {
          showHall();
          return;
        }
        goHome();
        return;
      }
      trackGame(g);
      showGame(g);
      if (g.frame) { mountFrameGame(g, 'dlc_' + g.id); return; }
      await loadDlcGame(g);
      return;
    }

    const g = findBase(id);
    if (!id || !g) { trackPage('/', document.title); showHall(); return; }
    trackGame(g);
    showGame(g);
    if (g.frame) { mountFrameGame(g, g.id); return; }
    await loadBaseGame(g);
  }

  /* ---------- DLC 导入 ---------- */
  function injectScopedDlcStyle(cssText, name, key){
    if (key && loadedStyles.has(key)) return;
    const st = document.createElement('style');
    st.setAttribute('data-dlc', name);
    st.textContent = cssText;
    document.head.appendChild(st);
    if (key) loadedStyles.add(key);
    try {
      const sheet = st.sheet;
      if (!sheet) return;
      const GLOBAL = /^(html|body|\*|\.app|\.topbar|\.logo|\.btn|\.hall|\.hall-title|\.entries|\.entry|\.icon-circle-x|\.icon-othello|\.game-page|\.game-head|\.game-title|\.game-body|\.sidebar|\.panel|\.rule-text|\.status-text|\.actions|\.act|\.board-wrap|\.naval-log|\.naval-score|\.cross-board|\.cross-point|\.stone|\.axis-label|\.loading-tip|\.dropdown|\.dlc-section|\.dlc-row|\.dlc-entry|\.dlc-placeholder|\.dlc-hint|\.plus-icon)(?![\w-])/;
      for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
        const rule = sheet.cssRules[i];
        if (rule.type === 1) {
          if (GLOBAL.test(rule.selectorText)) sheet.deleteRule(i);
        } else if (rule.type === 4) {
          for (let j = rule.cssRules.length - 1; j >= 0; j--) {
            const inner = rule.cssRules[j];
            if (inner.type === 1 && GLOBAL.test(inner.selectorText)) rule.deleteRule(j);
          }
          if (rule.cssRules.length === 0) sheet.deleteRule(i);
        }
      }
    } catch (err) {
      console.warn('DLC 样式作用域处理失败，已按原样加载', err);
    }
  }

  function injectDlcContent(text, name){
    const styleRe = /<style[^>]*>([\s\S]*?)<\/style>/gi;
    let m;
    while ((m = styleRe.exec(text))) injectScopedDlcStyle(m[1], name);

    const scriptRe = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
    const codes = [];
    while ((m = scriptRe.exec(text))) {
      if (/\bsrc\s*=/.test(m[1])) continue;
      codes.push(m[2]);
    }
    if (!codes.length) codes.push(text);

    codes.forEach(code => {
      const s = document.createElement('script');
      s.setAttribute('data-dlc', name);
      s.textContent = code;
      document.body.appendChild(s);
    });
  }

  function readTextFile(file){
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = ev => resolve(ev.target.result);
      reader.onerror = () => reject(new Error('文件读取失败'));
      reader.readAsText(file);
    });
  }

  const dlcFileInput = document.getElementById('dlcFileInput');
  dlcFileInput.onchange = async function(e){
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) { DLC.currentRow = null; return; }

    let firstHtml = true;
    for (const file of files) {
      const isPack = /\.(qdlc|json)$/i.test(file.name);
      let text;
      try {
        text = await readTextFile(file);
      } catch (err) {
        alert('DLC 文件读取失败：' + file.name);
        continue;
      }

      if (isPack) {
        try {
          const data = JSON.parse(text);
          if (data && Array.isArray(data.games)) {
            DLC.currentRow = null;
            DLC.registerPack(data);
          } else if (data && data.id) {
            DLC.register(data);
          } else throw new Error('不是有效的 DLC 包（缺少 games 或 id）');
        } catch (err) {
          alert('DLC 包导入失败（' + file.name + '）：' + err.message);
        }
      } else {
        let row = null;
        if (firstHtml && DLC.currentRow) {
          row = DLC.currentRow;
        } else if (firstHtml) {
          const last = DLC.rows[DLC.rows.length - 1];
          if (last && last.games.length === 0) {
            row = last;
          }
        }
        firstHtml = false;
        if (!row) {
          row = { title: file.name.replace(/\.[^.]+$/, ''), games: [] };
          DLC.rows.push(row);
        }
        row.title = file.name.replace(/\.[^.]+$/, '');
        DLC.currentRow = row;
        try { injectDlcContent(text, file.name); }
        catch (err) { alert('DLC 导入失败（' + file.name + '）：' + err.message); }
        DLC.currentRow = null;
      }

      ensureDlcTrailingRow();
      renderDlcRows();
    }
  };

  /* ---------- 服务器 DLC（HTTP 下直接按目录加载，无需打包） ---------- */
  function routeAfterServerDlcs(){
    const routeId = getRoute();
    if (routeId && routeId.indexOf('dlc_') === 0 && currentRouteId !== routeId) route();
  }

  async function loadServerDlcs(){
    if (location.protocol === 'file:') {
      serverDlcsLoaded = true;
      routeAfterServerDlcs();
      return;
    }
    let index = null;
    try {
      const res = await fetch('dlc/index.json', {cache: 'no-store'});
      if (!res.ok) {
        serverDlcsLoaded = true;
        routeAfterServerDlcs();
        return;
      }
      index = await res.json();
    } catch (err) {
      serverDlcsLoaded = true;
      routeAfterServerDlcs();
      return;
    }
    const packs = Array.isArray(index) ? index : (index && (index.packs || index.dlcs)) || [];
    for (const item of packs) {
      const packId = typeof item === 'string' ? item : (item && item.id);
      if (!packId || DLC.getPack(packId)) continue;
      const base = (item && item.base) ? item.base : 'dlc/' + packId;
      try {
        const res = await fetch(base.replace(/\/+$/, '') + '/dlc.json', {cache: 'no-store'});
        if (!res.ok) continue;
        const meta = await res.json();
        DLC.registerPack(Object.assign({}, meta, {id: meta.id || packId, base}));
      } catch (err) {
        console.warn('DLC 包加载失败：' + packId, err);
      }
    }
    serverDlcsLoaded = true;
    ensureDlcTrailingRow();
    renderDlcRows();
    routeAfterServerDlcs();
  }

  /* ---------- 存档/读档 ---------- */
  function canSaveCurrent(){
    if (currentGame && currentGame.saveable === false) return false;
    if (currentFrame) return frameCanSave(currentFrame);
    if (!currentInstance || typeof currentInstance.getState !== 'function') return false;
    if (typeof currentInstance.canSave === 'function' && !currentInstance.canSave()) return false;
    return true;
  }

  async function collectCurrentState(){
    if (currentGame && currentGame.saveable === false) {
      alert('该游戏不支持存档');
      return null;
    }
    if (currentFrame) {
      if (!frameCanSave(currentFrame)) {
        alert('游戏尚未就绪，暂时无法保存');
        return null;
      }
      try {
        const res = await frameRequest(currentFrame, 'getState', null, 'state');
        if (!res.ok) {
          alert(res.error || '当前状态无法保存');
          return null;
        }
        if (res.canSave === false) {
          alert('当前状态无法保存，请稍后再试');
          return null;
        }
        return { game: currentGame.id, frame: true, version: 1, data: res.state };
      } catch (err) {
        alert('保存失败：' + err.message);
        return null;
      }
    }
    if (!currentInstance) {
      alert('当前没有正在进行的棋局');
      return null;
    }
    if (typeof currentInstance.canSave === 'function' && !currentInstance.canSave()) {
      alert('当前状态无法保存（如升变中），请先完成升变');
      return null;
    }
    if (!canSaveCurrent()) {
      alert('当前状态无法保存（特殊状态/游戏不支持）');
      return null;
    }
    try { return currentInstance.getState(); }
    catch (err) {
      console.error(err);
      alert('当前状态无法保存');
      return null;
    }
  }

  function waitForRoute(routeId, timeout){
    timeout = timeout || 5000;
    return new Promise((resolve, reject) => {
      const start = Date.now();
      (function tick(){
        if (currentRouteId === routeId && !loading) return resolve();
        if (Date.now() - start > timeout) return reject(new Error('游戏加载超时'));
        setTimeout(tick, 20);
      })();
    });
  }

  async function loadState(state){
    if (!state || !state.game) { alert('无效的棋局文件'); return; }
    const raw = String(state.game).replace(/^dlc_/, '');
    const isDlc = !!findDlc(raw);
    const base = findBase(raw);
    if (!base && !isDlc) { alert('未知的游戏类型：' + state.game); return; }
    const game = isDlc ? findDlc(raw) : base;
    if (game && game.saveable === false) { alert('该游戏不支持存档'); return; }

    const routeId = isDlc ? 'dlc_' + raw : raw;
    if (currentRouteId !== routeId) location.hash = '/' + routeId;
    if (currentRouteId !== routeId || loading) {
      try { await waitForRoute(routeId); }
      catch (err) { alert('无法恢复棋局：' + err.message); return; }
    }
    if (game && game.frame) {
      const session = currentFrame;
      if (!session || session.g !== game || !session.g.frame) {
        alert('该游戏不支持恢复棋局');
        return;
      }
      try {
        await waitFrameReady(session, FRAME_TIMEOUT);
        if (!frameCanSave(session)) {
          alert('该游戏不支持恢复棋局');
          return;
        }
        const payload = state.frame ? state.data : state;
        const res = await frameRequest(session, 'setState', { state: payload }, 'setStateResult');
        if (!res.ok) throw new Error(res.error || '游戏拒绝恢复');
      } catch (err) {
        alert('无法恢复棋局：' + err.message);
      }
      return;
    }
    if (!currentInstance || typeof currentInstance.setState !== 'function') {
      alert('该游戏不支持恢复棋局');
      return;
    }
    currentInstance.setState(state);
  }

  document.getElementById('saveBtn').onclick = (e) => {
    e.stopPropagation();
    if (currentGame && currentGame.saveable === false) {
      alert('该游戏不支持存档');
      saveDropdown.classList.remove('open');
      return;
    }
    if (currentFrame) {
      if (!frameCanSave(currentFrame)) {
        alert('游戏尚未就绪，暂时无法保存');
        saveDropdown.classList.remove('open');
        return;
      }
    } else if (currentInstance && typeof currentInstance.canSave === 'function' && !currentInstance.canSave()) {
      alert('当前状态无法保存（如升变中），请先完成升变');
      saveDropdown.classList.remove('open');
      return;
    }
    saveDropdown.classList.toggle('open');
    loadDropdown.classList.remove('open');
  };

  document.getElementById('loadBtn').onclick = (e) => {
    e.stopPropagation();
    loadDropdown.classList.toggle('open');
    saveDropdown.classList.remove('open');
  };

  document.addEventListener('click', () => closeDropdowns());

  document.getElementById('saveLocal').onclick = async () => {
    saveDropdown.classList.remove('open');
    const state = await collectCurrentState();
    if (!state) return;
    const blob = new Blob([JSON.stringify(state, null, 2)], {type: 'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = '棋局_' + state.game + '_' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  document.getElementById('saveBrowser').onclick = async () => {
    saveDropdown.classList.remove('open');
    const state = await collectCurrentState();
    if (!state) return;
    try {
      localStorage.setItem('qile_saved_game', JSON.stringify(state));
      alert('已保存到浏览器缓存');
    } catch (err) {
      alert('浏览器缓存不可用：' + err.message);
    }
  };

  document.getElementById('loadLocal').onclick = () => {
    document.getElementById('fileInput').click();
    loadDropdown.classList.remove('open');
  };

  document.getElementById('fileInput').onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try { loadState(JSON.parse(ev.target.result)); }
      catch (err) { alert('文件解析失败：' + err.message); }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  document.getElementById('loadBrowser').onclick = () => {
    let raw = null;
    try { raw = localStorage.getItem('qile_saved_game'); }
    catch (err) { alert('浏览器缓存不可用：' + err.message); return; }
    if (!raw) { alert('浏览器中没有保存的棋局'); return; }
    try { loadState(JSON.parse(raw)); }
    catch (err) { alert('读取失败：' + err.message); }
    loadDropdown.classList.remove('open');
  };

  async function collectCloudState(){
    const state = currentState();
    if (!state) {
      alert(currentInstance ? '当前状态无法保存（如升变中）' : '当前没有正在进行的棋局');
      return null;
    }
    return state;
  }

  if (cloudSave) {
    saveCloudBtn.onclick = () => {
      saveDropdown.classList.remove('open');
      cloudSave.saveFlow({ getState: collectCloudState }).catch(err => {
        if (!err || !err.cancelled) alert('云存档失败：' + (err && err.message || err));
      });
    };
    loadCloudBtn.onclick = () => {
      loadDropdown.classList.remove('open');
      cloudSave.loadFlow({ applyState: loadState }).catch(err => {
        if (!err || !err.cancelled) alert('云存档失败：' + (err && err.message || err));
      });
    };
  }

  /* ---------- BGM ---------- */
  bgmBtn.onclick = function(){
    if (bgmPlaying) {
      bgmAudio.pause();
      bgmBtn.textContent = '🎵 BGM 关';
      bgmPlaying = false;
    } else {
      bgmAudio.play().then(() => {
        bgmBtn.textContent = '🎵 BGM 开';
        bgmPlaying = true;
      }).catch(() => {
        bgmBtn.textContent = '🎵 BGM 关';
        bgmPlaying = false;
      });
    }
  };

  /* ---------- 启动 ---------- */
  window.addEventListener('hashchange', route);
  homeBtn.onclick = goHome;
  DLC.onChange = function(){ ensureDlcTrailingRow(); renderDlcRows(); };

  ensureDlcTrailingRow();
  renderEntries();
  renderDlcRows();
  route();
  loadServerDlcs();
})();
