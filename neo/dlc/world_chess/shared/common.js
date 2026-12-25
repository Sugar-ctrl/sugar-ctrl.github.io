/* 世界象棋 DLC · 包内公共脚本
 *
 * 由 app.js 在首次加载本包游戏前执行：
 *   - HTTP 模式：loadScript('dlc/world_chess/shared/common.js')
 *   - .qdlc 模式：runInlineScript(内嵌文本)
 *
 * 对外暴露 window.WorldChessCommon；同时只把 GameCommon 中不存在的函数
 * 合并进去，避免覆盖平台或其他 DLC 的同名实现。
 */
(function(){
  if (window.WorldChessCommon && window.WorldChessCommon.__pack === 'world_chess') return;

  function cloneBoard(b){
    return b.map(r => r.map(p => p ? { type: p.type, owner: p.owner, promoted: !!p.promoted } : null));
  }

  function renderLog(target, log){
    const el = typeof target === 'string' ? document.getElementById(target) : target;
    if (el) el.innerHTML = log.slice(-15).map(l => '<div>' + l + '</div>').join('');
  }

  function layout(title, rule, boardId, statusId, logId, actionsId, extraPanel){
    return `
      <div class="game-page active">
        <div class="game-head"><div class="game-title">${title}</div></div>
        <div class="game-body">
          <div class="sidebar">
            <div class="panel"><h4>规则</h4><div class="rule-text">${rule}</div></div>
            ${extraPanel || ''}
            <div class="panel"><h4>状态</h4><div class="status-text" id="${statusId}"></div></div>
            <div class="panel"><h4>日志</h4><div class="naval-log" id="${logId}"></div></div>
            <div class="panel"><h4>功能</h4><div class="actions" id="${actionsId}">
              <button class="act" data-act="resign">🏳️ 投降</button>
              <button class="act" data-act="settle">📊 结算</button>
              <button class="act" data-act="undo">↩️ 悔棋</button>
              <button class="act" data-act="restart">🔄 重开</button>
            </div></div>
          </div>
          <div class="board-wrap" id="${boardId}"></div>
        </div>
      </div>
    `;
  }

  function bindActions(container, actionsId, handlers){
    const box = container.querySelector('#' + actionsId);
    if (!box) return;
    box.querySelectorAll('button').forEach(btn => {
      const act = btn.dataset.act;
      if (handlers[act]) btn.onclick = handlers[act];
    });
  }

  function renderCrossBoard(boardEl, opts){
    const { rows, cols, cellSize, pad, board, selected, moves, onClick, pieceClassFn, pieceContentFn, palaceLines, extraCellClassFn } = opts;
    boardEl.innerHTML = '';
    const W = (cols - 1) * cellSize + pad * 2, H = (rows - 1) * cellSize + pad * 2;
    const b = document.createElement('div'); b.className = 'cross-board';
    b.style.width = W + 'px'; b.style.height = H + 'px';
    for (let r = 0; r < rows; r++) {
      const line = document.createElement('div'); line.className = 'line';
      line.style.left = pad + 'px'; line.style.top = (pad + r * cellSize) + 'px';
      line.style.width = ((cols - 1) * cellSize) + 'px'; line.style.height = '2px';
      b.appendChild(line);
    }
    for (let c = 0; c < cols; c++) {
      const line = document.createElement('div'); line.className = 'line';
      line.style.left = (pad + c * cellSize) + 'px'; line.style.top = pad + 'px';
      line.style.width = '2px'; line.style.height = ((rows - 1) * cellSize) + 'px';
      b.appendChild(line);
    }
    if (palaceLines) {
      palaceLines.forEach(([r1,c1,r2,c2]) => {
        const dx = (c2-c1)*cellSize, dy = (r2-r1)*cellSize, len = Math.sqrt(dx*dx+dy*dy), ang = Math.atan2(dy,dx)*180/Math.PI;
        const line = document.createElement('div'); line.className = 'line';
        line.style.left = (pad+c1*cellSize)+'px'; line.style.top = (pad+r1*cellSize)+'px';
        line.style.width = len+'px'; line.style.height = '2px';
        line.style.transformOrigin = '0 0'; line.style.transform = `rotate(${ang}deg)`;
        b.appendChild(line);
      });
    }
    for (let c = 0; c < cols; c++) {
      const lbl = document.createElement('div'); lbl.className = 'cross-label';
      lbl.textContent = c+1; lbl.style.left = (pad+c*cellSize-8)+'px'; lbl.style.top = (pad-20)+'px';
      lbl.style.width = '16px'; lbl.style.textAlign = 'center'; b.appendChild(lbl);
    }
    for (let r = 0; r < rows; r++) {
      const lbl = document.createElement('div'); lbl.className = 'cross-label';
      lbl.textContent = r+1; lbl.style.left = (pad-22)+'px'; lbl.style.top = (pad+r*cellSize-7)+'px';
      lbl.style.width = '16px'; lbl.style.textAlign = 'right'; b.appendChild(lbl);
    }
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const pt = document.createElement('div'); pt.className = 'cross-pt';
      pt.style.width = cellSize+'px'; pt.style.height = cellSize+'px';
      pt.style.left = (pad+c*cellSize-cellSize/2)+'px';
      pt.style.top = (pad+r*cellSize-cellSize/2)+'px';
      if (extraCellClassFn) extraCellClassFn(pt, r, c);
      if (selected && selected[0]===r && selected[1]===c) pt.classList.add('sel');
      const p = board[r][c];
      if (moves.some(([mr,mc]) => mr===r&&mc===c)) { if (p) pt.classList.add('cap'); else pt.classList.add('mov'); }
      if (p) {
        const piece = document.createElement('div');
        piece.className = 'cp-piece ' + pieceClassFn(p);
        piece.style.width = (cellSize*0.82)+'px'; piece.style.height = (cellSize*0.82)+'px';
        piece.textContent = pieceContentFn ? pieceContentFn(p) : p.type;
        pt.appendChild(piece);
      }
      pt.onclick = () => onClick(r, c);
      b.appendChild(pt);
    }
    boardEl.appendChild(b);
  }

  function renderGridBoard(boardEl, opts){
    const { board, rows, cols, cellSize, selected, moves, onClick, gridClass, cellClassFn, pieceClassFn, pieceContentFn, setupMoves } = opts;
    boardEl.innerHTML = '';
    const b = document.createElement('div'); b.className = 'grid-board ' + (gridClass || '');
    b.style.gridTemplateColumns = `repeat(${cols}, ${cellSize}px)`;
    b.style.gridTemplateRows = `repeat(${rows}, ${cellSize}px)`;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const cell = document.createElement('div');
      cell.className = 'grid-cell ' + (cellClassFn ? cellClassFn(r, c) : '');
      if (selected && selected[0]===r && selected[1]===c) cell.classList.add('sel');
      const p = board[r][c];
      if (setupMoves && setupMoves.some(([mr,mc]) => mr===r&&mc===c)) cell.classList.add('setup');
      if (moves.some(([mr,mc]) => mr===r&&mc===c)) { if (p) cell.classList.add('cap'); else cell.classList.add('mov'); }
      if (p) {
        const piece = document.createElement('div');
        piece.className = 'grid-p ' + pieceClassFn(p);
        piece.textContent = pieceContentFn ? pieceContentFn(p) : p.type;
        cell.appendChild(piece);
      }
      cell.onclick = () => onClick(r, c);
      b.appendChild(cell);
    }
    boardEl.appendChild(b);
  }

  /* 通用方格棋引擎（支持布阵阶段） */
  function makeGridVariant(container, opts){
    const ROWS = 8, COLS = 8;
    let board, cur, selected, moves, over, winner, log, history;
    let setupPhase = !!opts.setupPhase;
    let setupOwner = 'p1';
    let setupDone = { p1: false, p2: false };
    const gameId = opts.gameId;

    function init() {
      board = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
      const back = opts.back || ['车','马','象','王','士','象','马','车'];
      for (let c = 0; c < 8; c++) { board[0][c] = { type: back[c], owner: 'p2' }; board[7][c] = { type: back[c], owner: 'p1' }; }
      for (let c = 0; c < 8; c++) { board[1][c] = { type: opts.pawnType || '兵', owner: 'p2' }; board[6][c] = { type: opts.pawnType || '兵', owner: 'p1' }; }
      cur = 'p1'; selected = null; moves = []; over = false; winner = null; log = []; history = [];
      setupOwner = 'p1'; setupDone = { p1: false, p2: false };
    }
    init();

    const fwd = o => o === 'p1' ? -1 : 1;
    const inBoard = (r,c) => r>=0&&r<ROWS&&c>=0&&c<COLS;
    const pawnType = opts.pawnType || '兵';

    function getMoves(r,c) {
      const p = board[r][c]; if (!p) return [];
      const { type, owner } = p; const f = fwd(owner); const res = [];
      const add = (nr,nc) => { if (!inBoard(nr,nc)) return; const t = board[nr][nc]; if (!t || t.owner !== owner) res.push([nr,nc]); };
      const slide = (dr,dc) => { let nr=r+dr, nc=c+dc; while (inBoard(nr,nc)) { const t = board[nr][nc]; if (!t) res.push([nr,nc]); else { if (t.owner !== owner) res.push([nr,nc]); break; } nr+=dr; nc+=dc; } };
      switch (type) {
        case '车': slide(1,0); slide(-1,0); slide(0,1); slide(0,-1); break;
        case '马': [[2,1],[2,-1],[-2,1],[-2,-1],[1,2],[1,-2],[-1,2],[-1,-2]].forEach(([dr,dc])=>add(r+dr,c+dc)); break;
        case '象': case '驼': slide(1,1); slide(1,-1); slide(-1,1); slide(-1,-1); break;
        case '王':
          [[1,0],[-1,0],[0,1],[0,-1]].forEach(([dr,dc])=>add(r+dr,c+dc));
          if (opts.kingDiag !== false) [[1,1],[1,-1],[-1,1],[-1,-1]].forEach(([dr,dc])=>add(r+dr,c+dc));
          break;
        case '后': case '狮': slide(1,0); slide(-1,0); slide(0,1); slide(0,-1); slide(1,1); slide(1,-1); slide(-1,1); slide(-1,-1); break;
        case '士': [[1,1],[1,-1],[-1,1],[-1,-1]].forEach(([dr,dc])=>add(r+dr,c+dc)); break;
        case pawnType:
          if (!board[r+f]?.[c]) {
            add(r+f,c);
            if (opts.pawnDouble !== false && r === (owner==='p1'?6:1) && !board[r+2*f]?.[c]) add(r+2*f,c);
          }
          [[r+f,c-1],[r+f,c+1]].forEach(([nr,nc]) => { if (inBoard(nr,nc) && board[nr][nc] && board[nr][nc].owner !== owner) res.push([nr,nc]); });
          break;
      }
      if (opts.specialMoves) opts.specialMoves(board, r, c, p, add, slide, res, owner, f);
      return res;
    }

    function checkPromotion(r, c, p) {
      if (p.type !== pawnType) return p;
      const backRank = p.owner === 'p1' ? 0 : 7;
      if (r === backRank && opts.promoteTo) return { type: opts.promoteTo, owner: p.owner, promoted: true };
      if (opts.makrukPromote) {
        if (p.owner === 'p1' && r <= 2) return { type: '士', owner: p.owner, promoted: true };
        if (p.owner === 'p2' && r >= 5) return { type: '士', owner: p.owner, promoted: true };
      }
      return p;
    }

    let setupMoves = [];
    function renderSetupMoves() {
      setupMoves = [];
      if (!setupPhase) return;
      for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
        const p = board[r][c];
        if (p && p.owner === setupOwner && selected && selected[0] === r && selected[1] === c) continue;
        if (!p && selected) {
          const halfStart = setupOwner === 'p1' ? 4 : 0;
          const halfEnd = setupOwner === 'p1' ? 7 : 3;
          if (r >= halfStart && r <= halfEnd) setupMoves.push([r, c]);
        }
      }
    }

    const extra = setupPhase ? `<div class="panel" id="${gameId}SetupPanel"><h4>布阵阶段</h4>
      <div style="font-size:.8rem;color:#6b5636;line-height:1.6;">点击己方棋子选中，再点击己方半场空格移动摆位。<br>先手摆完后点「结束布阵」，换后手摆。</div>
      <div class="actions" style="margin-top:8px;"><button class="act" id="${gameId}SetupDone">✅ 结束${setupOwner==='p1'?'先手':'后手'}布阵</button></div></div>` : null;

    container.innerHTML = layout(opts.title, opts.rule, gameId+'Board', gameId+'Status', gameId+'Log', gameId+'Actions', extra);
    const boardEl = container.querySelector('#'+gameId+'Board');
    const statusEl = container.querySelector('#'+gameId+'Status');
    const logEl = container.querySelector('#'+gameId+'Log');

    function render() {
      renderSetupMoves();
      renderGridBoard(boardEl, {
        board, rows: ROWS, cols: COLS, cellSize: 52,
        selected: selected,
        moves: setupPhase ? [] : moves,
        setupMoves: setupPhase ? setupMoves : [],
        onClick: setupPhase ? clickSetup : clickCell,
        gridClass: opts.gridClass || 'islamic-grid',
        cellClassFn: (r,c) => (opts.cellClass || 'islamic-cell') + ((r+c)%2===1 ? ' dark' : ''),
        pieceClassFn: p => (opts.pieceClass || 'islamic-p') + ' ' + p.owner,
        pieceContentFn: p => p.type
      });
      let st = '';
      if (over) st = '🏆 ' + (winner || '结束');
      else if (setupPhase) st = `布阵阶段：${setupOwner==='p1'?'白方':'黑方'}（点击棋子移动摆位）`;
      else st = (cur==='p1'?'⚪ 白方走棋':'⚫ 黑方走棋');
      statusEl.textContent = st;
      renderLog(logEl, log);
    }

    function clickSetup(r,c) {
      const p = board[r][c];
      if (!selected) {
        if (p && p.owner === setupOwner) { selected = [r, c]; render(); }
        return;
      }
      if (r === selected[0] && c === selected[1]) { selected = null; render(); return; }
      const halfStart = setupOwner === 'p1' ? 4 : 0;
      const halfEnd = setupOwner === 'p1' ? 7 : 3;
      if (!p && r >= halfStart && r <= halfEnd) {
        board[r][c] = board[selected[0]][selected[1]];
        board[selected[0]][selected[1]] = null;
        selected = null;
        render();
        return;
      }
      if (p && p.owner === setupOwner) { selected = [r, c]; render(); return; }
      selected = null; render();
    }

    const setupBtn = document.getElementById(gameId + 'SetupDone');
    if (setupBtn) setupBtn.onclick = () => {
      if (setupOwner === 'p1') {
        setupDone.p1 = true;
        setupOwner = 'p2';
        selected = null;
        setupBtn.textContent = '✅ 结束后手布阵';
        render();
      } else {
        setupDone.p2 = true;
        setupPhase = false;
        document.getElementById(gameId + 'SetupPanel').style.display = 'none';
        log.push('布阵完成，开始对局！');
        render();
      }
    };

    function clickCell(r,c) {
      if (over) return;
      if (selected) {
        const [sr,sc] = [selected.r, selected.c];
        if (moves.some(([mr,mc])=>mr===r&&mc===c)) {
          history.push({ board: cloneBoard(board), cur, over, winner, log: log.slice() });
          const moving = board[sr][sc]; const captured = board[r][c];
          board[r][c] = moving; board[sr][sc] = null;
          board[r][c] = checkPromotion(r, c, board[r][c]);
          let text = `${moving.owner==='p1'?'⚪':'⚫'} ${moving.type} (${sr+1},${sc+1})→(${r+1},${c+1})`;
          if (board[r][c].promoted) text += ` 升变为 ${board[r][c].type}`;
          if (captured) { text += ` 吃 ${captured.type}`; if (captured.type==='王') { over = true; winner = moving.owner==='p1'?'白方胜':'黑方胜'; } }
          log.push(text); selected = null; moves = [];
          if (!over) cur = cur==='p1'?'p2':'p1';
          render(); return;
        }
        selected = null; moves = []; render();
      }
      const p = board[r][c];
      if (p && p.owner === cur) { selected = { r, c }; moves = getMoves(r,c); render(); }
    }

    bindActions(container, gameId+'Actions', {
      resign: () => { if (over) return; over = true; winner = cur==='p1'?'黑方胜(白投降)':'白方胜(黑投降)'; log.push('🏳️ '+winner); render(); },
      settle: () => { if (over) return; over = true; winner = '结算：未分胜负'; log.push('📊 结算'); render(); },
      undo: () => { if (!history.length) return; const s = history.pop(); board=s.board; cur=s.cur; over=s.over; winner=s.winner; log=s.log; selected=null; moves=[]; render(); },
      restart: () => { init(); selected = null; moves = []; setupPhase = !!opts.setupPhase; setupOwner = 'p1'; setupDone = {p1:false,p2:false};
        if (setupPhase) { const sp = document.getElementById(gameId+'SetupPanel'); if (sp) sp.style.display = ''; const b = document.getElementById(gameId+'SetupDone'); if (b) b.textContent = '✅ 结束先手布阵'; }
        render(); }
    });

    render();
    return null;
  }

  const api = { cloneBoard, renderLog, layout, bindActions, renderCrossBoard, renderGridBoard, makeGridVariant };
  api.__pack = 'world_chess';

  window.WorldChessCommon = Object.assign(window.WorldChessCommon || {}, api);

  // 只补充 GameCommon 里没有的函数，避免覆盖平台或其他 DLC 的同名实现
  window.GameCommon = window.GameCommon || {};
  Object.keys(api).forEach(key => {
    if (key === '__pack') return;
    if (typeof window.GameCommon[key] === 'undefined') window.GameCommon[key] = api[key];
  });
})();
