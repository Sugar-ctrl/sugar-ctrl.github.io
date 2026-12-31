/* 跨年倒计时与烟花特效（烟花由 vendor/fluri-fireworks.js 提供） */
(function(){
  const STORAGE_KEY = 'qile_fireworks';
  const GREET_KEY = 'qile_newyear_greeted';
  const btn = document.getElementById('fireworksBtn');
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* 跨年时间轴（相对零点，单位毫秒） */
  const EVENT_START = -30000;   // -30s 开始全屏倒数与增强
  const EVENT_JUMP = -3000;     // -3s 烟花量断层式增加
  const EVENT_PEAK_END = 3000;  // +3s 后开始逐渐回落
  const EVENT_END = 30000;      // +30s 回到平时水平
  const SHADE_MAX = 1;
  const SHADE_IN_END = 4000;    // 到 +4s 完全黑屏
  const SHADE_OUT_START = 5000; // +5s 开始恢复
  const BASE_RATE = 1 / 6;      // 平时约每 6 秒一枚
  const PRE_RATE = 2.2;         // -3s 前的增速上限
  const PEAK_RATE = 10;         // -3s 到 +3s 的高峰
  const BASE_INTENSITY = 1;
  const PRE_INTENSITY = 1.5;
  const PEAK_INTENSITY = 2.0;

  function readPref(){
    try {
      const v = localStorage.getItem(STORAGE_KEY);
      if (v === '0') return false;
      if (v === '1') return true;
    } catch (e) {}
    return !reduced;
  }
  function savePref(on){
    try { localStorage.setItem(STORAGE_KEY, on ? '1' : '0'); } catch (e) {}
  }

  /* ---------- 烟花开关 ---------- */
  let fireworks = null;
  let fireworksOn = false;
  let nextLaunchAt = 0;
  let lastIntensity = -1;

  function updateBtn(){
    if (btn) btn.textContent = fireworksOn ? '🎆 烟花 开' : '🎆 烟花 关';
  }
  function startFireworks(){
    if (fireworksOn || !window.FluriFireworks) return;
    fireworks = window.FluriFireworks.createFireworks({
      palette: 'festive',
      autoShow: 'off',
      clickBursts: true,
      intensity: BASE_INTENSITY,
      message: '',
      zIndex: 2147483000
    });
    fireworksOn = true;
    nextLaunchAt = 0;
    lastIntensity = -1;
    updateBtn();
  }
  function stopFireworks(){
    if (fireworksOn && fireworks) {
      try { fireworks.destroy(); } catch (e) {}
    }
    fireworks = null;
    fireworksOn = false;
    nextLaunchAt = 0;
    lastIntensity = -1;
    updateBtn();
  }
  function setFireworks(on, persist){
    if (on) startFireworks(); else stopFireworks();
    if (persist) savePref(on);
  }
  if (btn) btn.addEventListener('click', function(){ setFireworks(!fireworksOn, true); });

  /* ---------- 倒计时界面 ---------- */
  const shade = document.createElement('div');
  shade.className = 'ny-shade';
  shade.setAttribute('aria-hidden', 'true');

  const pill = document.createElement('div');
  pill.className = 'ny-countdown';
  pill.setAttribute('role', 'timer');
  pill.setAttribute('aria-live', 'off');

  const big = document.createElement('div');
  big.className = 'ny-big';
  big.setAttribute('aria-hidden', 'true');

  const msg = document.createElement('div');
  msg.className = 'ny-msg';
  msg.setAttribute('aria-live', 'polite');

  document.body.appendChild(shade);
  document.body.appendChild(pill);
  document.body.appendChild(big);
  document.body.appendChild(msg);

  let msgTimer = null;
  function showMessage(text, ms){
    msg.textContent = text;
    msg.classList.remove('show');
    void msg.offsetWidth;
    msg.classList.add('show');
    clearTimeout(msgTimer);
    msgTimer = setTimeout(function(){ msg.classList.remove('show'); }, ms || 9000);
  }

  let bigNum = null;
  function setBig(n){
    if (n == null) {
      big.classList.remove('show');
      bigNum = null;
      return;
    }
    if (bigNum === n) return;
    bigNum = n;
    big.textContent = String(n);
    big.classList.remove('show');
    void big.offsetWidth;
    big.classList.add('show');
  }

  /* ---------- 时间计算 ---------- */
  function clamp01(x){ return Math.max(0, Math.min(1, x)); }
  function pad(n){ return String(n).padStart(2, '0'); }
  function formatRemain(ms){
    const total = Math.max(0, Math.floor(ms / 1000));
    const d = Math.floor(total / 86400);
    const h = Math.floor((total % 86400) / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (d > 0) return d + '天 ' + pad(h) + ':' + pad(m) + ':' + pad(s);
    return pad(h) + ':' + pad(m) + ':' + pad(s);
  }

  /* 返回当前对应的跨年信息；t 为相对零点的毫秒数（零点前为负） */
  function getState(now){
    const y = now.getFullYear();
    const jan1 = new Date(y, 0, 1, 0, 0, 0, 0);
    const since = now.getTime() - jan1.getTime();
    if (since >= 0 && since < 86400000) {
      return { year: y, at: jan1, t: since, celebrating: true };
    }
    const next = new Date(y + 1, 0, 1, 0, 0, 0, 0);
    return { year: y + 1, at: next, t: now.getTime() - next.getTime(), celebrating: false };
  }

  /* 烟花量与强度随时间的变化 */
  function volume(tMs){
    const t = tMs / 1000;
    if (t <= -30 || t >= 30) {
      return { rate: BASE_RATE, intensity: BASE_INTENSITY };
    }
    if (t < -3) {
      const p = (t + 30) / 27;
      return {
        rate: BASE_RATE + (PRE_RATE - BASE_RATE) * p,
        intensity: BASE_INTENSITY + (PRE_INTENSITY - BASE_INTENSITY) * p
      };
    }
    if (t <= 3) {
      return { rate: PEAK_RATE, intensity: PEAK_INTENSITY };
    }
    const p = (t - 3) / 27;
    return {
      rate: PEAK_RATE + (BASE_RATE - PEAK_RATE) * p,
      intensity: PEAK_INTENSITY + (BASE_INTENSITY - PEAK_INTENSITY) * p
    };
  }

  /* 黑屏遮罩透明度：-30s 开始变暗，+4s~+5s 全黑，+5s~+20s 逐渐恢复 */
  function shadeOpacity(tMs){
    if (tMs < EVENT_START || tMs > 20000) return 0;
    const fadeIn = clamp01((tMs - EVENT_START) / (SHADE_IN_END - EVENT_START));
    const fadeOut = clamp01((20000 - tMs) / (20000 - SHADE_OUT_START));
    return SHADE_MAX * Math.min(fadeIn, fadeOut);
  }

  function launchInterval(rate){
    const mean = 1000 / Math.max(rate, 0.05);
    return mean * (0.65 + Math.random() * 0.7);
  }

  function tickFireworks(nowMs, env){
    if (!fireworksOn || !fireworks) {
      nextLaunchAt = 0;
      lastIntensity = -1;
      return;
    }
    if (lastIntensity < 0 || Math.abs(env.intensity - lastIntensity) > 0.02) {
      lastIntensity = env.intensity;
      try { fireworks.update({ intensity: env.intensity }); } catch (e) {}
    }
    if (!nextLaunchAt) nextLaunchAt = nowMs + 120;
    const maxAhead = 1000 / Math.max(env.rate, 0.05) * 1.35;
    if (nextLaunchAt > nowMs + maxAhead) {
      nextLaunchAt = nowMs + launchInterval(env.rate) * 0.6;
    }
    if (nextLaunchAt <= nowMs) {
      try { fireworks.launch(); } catch (e) {}
      nextLaunchAt = nowMs + launchInterval(env.rate);
    }
  }

  function alreadyGreeted(year){
    try { return sessionStorage.getItem(GREET_KEY) === String(year); }
    catch (e) { return false; }
  }
  function markGreeted(year){
    try { sessionStorage.setItem(GREET_KEY, String(year)); } catch (e) {}
  }

  let celebratedYear = null;
  function celebrate(year){
    celebratedYear = year;
    markGreeted(year);
    showMessage('🎉 ' + year + ' 新年快乐！', 10000);
  }

  let lastText = '';

  function update(){
    const now = new Date();
    const nowMs = now.getTime();
    const st = getState(now);
    const t = st.t;
    const env = volume(t);

    tickFireworks(nowMs, env);

    let shadeTarget = 0;
    if (fireworksOn) shadeTarget = shadeOpacity(t);
    shade.style.opacity = shadeTarget ? shadeTarget.toFixed(3) : '0';

    if (st.celebrating) {
      setBig(null);
      const greet = '🎉 ' + st.year + ' 新年快乐！';
      if (pill.textContent !== greet) pill.textContent = greet;
      lastText = greet;
      if (celebratedYear !== st.year && !alreadyGreeted(st.year)) {
        celebrate(st.year);
      }
      return;
    }

    const remain = -t;
    const text = '🎆 距 ' + st.year + ' 还有 ' + formatRemain(remain);
    if (text !== lastText) {
      lastText = text;
      pill.textContent = text;
    }

    if (t >= EVENT_START && t < 0) {
      setBig(Math.max(1, Math.ceil(remain / 1000)));
    } else {
      setBig(null);
    }
  }

  setFireworks(readPref(), false);
  update();
  setInterval(update, 50);
  document.addEventListener('visibilitychange', function(){
    if (!document.hidden) update();
  });
})();
