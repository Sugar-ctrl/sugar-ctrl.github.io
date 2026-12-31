/* 棋乐无穷 frame 游戏存档桥客户端 v1
 *
 * 用法（外链 frame 游戏页面里引入）：
 *   <script src="https://qlwq.xyz/frame-bridge-client.js"></script>
 *   QlwqFrameBridge.attach({
 *     getState(){ return { ...可 JSON 序列化的完整状态... }; },
 *     setState(state){ ...恢复状态并重新渲染...; },
 *     canSave(){ return true; } // 可选：临时状态可返回 false
 *   });
 *
 * 默认只接受 https://qlwq.xyz / https://www.qlwq.xyz 以及本地 localhost 作为父页面。
 * 其他部署域名请在加载本脚本前设置：
 *   window.QLWQ_FRAME_ALLOWED_PARENTS = ['https://example.com'];
 */
(function(){
  const CHANNEL = 'qlwq-save';
  const VERSION = 1;
  const DEFAULT_PARENTS = ['https://qlwq.xyz', 'https://www.qlwq.xyz', 'https://e.qlwq.xyz'];
  const DEV_ORIGIN_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/;

  let handlers = null;
  let listening = false;

  function isAllowedParent(origin){
    if (origin === 'null') return location.protocol === 'file:';
    if (DEV_ORIGIN_RE.test(origin)) return true;
    const extra = Array.isArray(window.QLWQ_FRAME_ALLOWED_PARENTS)
      ? window.QLWQ_FRAME_ALLOWED_PARENTS
      : [];
    return DEFAULT_PARENTS.concat(extra).indexOf(origin) >= 0;
  }

  function targetOrigin(origin){
    return origin === 'null' ? '*' : origin;
  }

  function readyMessage(){
    return {
      channel: CHANNEL,
      version: VERSION,
      type: 'ready',
      caps: {
        getState: !!(handlers && typeof handlers.getState === 'function'),
        setState: !!(handlers && typeof handlers.setState === 'function'),
        canSave: !!(handlers && typeof handlers.canSave === 'function')
      }
    };
  }

  function send(origin, msg){
    if (window.parent === window) return;
    const data = Object.assign({ channel: CHANNEL, version: VERSION }, msg);
    try { window.parent.postMessage(data, targetOrigin(origin)); }
    catch (err) {}
  }

  function broadcastReady(){
    if (window.parent === window || !handlers) return;
    try { window.parent.postMessage(readyMessage(), '*'); }
    catch (err) {}
  }

  function onMessage(e){
    if (window.parent === window) return;
    if (e.source !== window.parent) return;
    if (!isAllowedParent(e.origin)) return;
    const msg = e.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.channel !== CHANNEL || msg.version !== VERSION) return;

    if (msg.type === 'hello') {
      if (handlers) send(e.origin, readyMessage());
      return;
    }
    if (!handlers) return;

    if (msg.type === 'getState') {
      let ok = true;
      let canSave = true;
      let state;
      let error = '';
      try {
        if (typeof handlers.getState !== 'function') throw new Error('游戏未实现 getState');
        if (typeof handlers.canSave === 'function' && handlers.canSave() === false) canSave = false;
        if (canSave) state = handlers.getState();
      } catch (err) {
        ok = false;
        error = String(err && err.message || err);
      }
      send(e.origin, { type: 'state', id: msg.id, ok, canSave, state, error });
      return;
    }

    if (msg.type === 'setState') {
      Promise.resolve().then(() => {
        if (typeof handlers.setState !== 'function') throw new Error('游戏未实现 setState');
        return handlers.setState(msg.state);
      }).then(() => {
        send(e.origin, { type: 'setStateResult', id: msg.id, ok: true });
      }, err => {
        send(e.origin, {
          type: 'setStateResult',
          id: msg.id,
          ok: false,
          error: String(err && err.message || err)
        });
      });
    }
  }

  window.QlwqFrameBridge = {
    attach(nextHandlers){
      handlers = nextHandlers || {};
      if (!listening) {
        listening = true;
        window.addEventListener('message', onMessage);
      }
      broadcastReady();
      return {
        detach(){ handlers = null; }
      };
    }
  };
})();
