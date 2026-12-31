/* 跨年倒计时与烟花特效（烟花由 vendor/fluri-fireworks.js 提供） */
(function(){
  const STORAGE_KEY = 'qile_fireworks';
  const GREET_KEY = 'qile_newyear_greeted';
  const btn = document.getElementById('fireworksBtn');
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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

  function updateBtn(){
    if (btn) btn.textContent = fireworksOn ? '🎆 烟花 开' : '🎆 烟花 关';
  }
  function startFireworks(){
    if (fireworksOn || !window.FluriFireworks) return;
    fireworks = window.FluriFireworks.createFireworks({
      palette: 'festive',
      autoShow: 'gentle',
      clickBursts: true,
      intensity: 1,
      message: '',
      zIndex: 2147483000
    });
    fireworksOn = true;
    updateBtn();
  }
  function stopFireworks(){
    if (fireworksOn && fireworks) {
      try { fireworks.destroy(); } catch (e) {}
    }
    fireworks = null;
    fireworksOn = false;
    updateBtn();
  }
  function setFireworks(on, persist){
    if (on) startFireworks(); else stopFireworks();
    if (persist) savePref(on);
  }
  if (btn) btn.addEventListener('click', function(){ setFireworks(!fireworksOn, true); });

  /* ---------- 倒计时界面 ---------- */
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

  function getState(now){
    const y = now.getFullYear();
    const jan1 = new Date(y, 0, 1, 0, 0, 0, 0);
    if (now < jan1) return { year: y, at: jan1, celebrating: false };
    if (now.getTime() < jan1.getTime() + 86400000) {
      return { year: y, at: jan1, celebrating: true };
    }
    return { year: y + 1, at: new Date(y + 1, 0, 1, 0, 0, 0, 0), celebrating: false };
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
    if (fireworksOn && fireworks) {
      try {
        fireworks.finale();
        fireworks.show(18);
        setTimeout(function(){ fireworks && fireworks.show(8); }, 6000);
      } catch (e) {}
    }
  }

  let lastText = '';

  function update(){
    const now = new Date();
    const st = getState(now);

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

    const remain = st.at.getTime() - now.getTime();
    const text = '🎆 距 ' + st.year + ' 还有 ' + formatRemain(remain);
    if (text !== lastText) {
      lastText = text;
      pill.textContent = text;
    }

    if (remain > 0 && remain <= 10000) {
      setBig(Math.max(1, Math.ceil(remain / 1000)));
    } else {
      setBig(null);
    }
  }

  setFireworks(readPref(), false);
  update();
  setInterval(update, 250);
  document.addEventListener('visibilitychange', function(){
    if (!document.hidden) update();
  });
})();
