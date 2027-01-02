/* 预加载 DLC 清单（经典脚本，支持 file://）
 *
 * 一个 DLC 包可以包含多个游戏：
 * QileDLC.registerPack({
 *   id: 'world-chess',
 *   name: '世界象棋',
 *   icon: '🌍',
 *   base: 'dlc/world-chess',   // 目录存在时可直接用；单文件分发请用 .qdlc 导入
 *   games: [
 *     { id: 'world_shogi', name: '日本将棋', icon: '🎴', sub: '9×9', dir: 'world_shogi' },
 *     { id: 'world_xiangqi', name: '世界象棋', icon: '♟️', sub: '8×8', dir: 'world_xiangqi' }
 *   ]
 * });
 *
 * 单个游戏也可以继续用旧接口：
 * QileDLC.register({
 *   id: 'world_shogi',
 *   name: '日本将棋',
 *   icon: '🎴',
 *   sub: '9×9 · 二步/打步诘',
 *   loader: 'init_world_shogi',
 *   script: 'dlc/world-chess.js',
 *   style: 'dlc/world-chess.css'
 * });
 *
 * 不预置也可以在大厅点击“导入 DLC”，选择 .qdlc / .html / .js 文件。
 *
 * 也可以直接注册 iframe 外链游戏（游戏页顶部会出现“新标签页”按钮）：
 * QileDLC.registerPack({
 *   id: 'dsice',
 *   name: 'DSICE',
 *   icon: '🧪',
 *   games: [
 *     { id: 'dsice_app', name: 'DSICE', icon: '🧪', sub: '外链', frame: 'https://example.com/' }
 *   ]
 * });
 * frame 也可写成对象：{ src, title, allow, sandbox, referrerpolicy }。
 * iframe 游戏默认 saveable:false；实现存档桥后显式写 saveable:true，
 * 即可使用壳的保存/读取棋局（参见 frame-bridge-client.js 和 dlc/frame_demo）。
 */

QileDLC.registerPack({
  id: 'world_chess',
  name: '世界象棋',
  icon: '🌍',
  saveable: false,
  base: 'dlc/world_chess',
  common: ['shared/common.js'],
  games: [
    { id: 'world_shogi', name: '日本将棋', icon: '🎴', sub: '9×9 · 二步/打步诘', dir: 'games/world_shogi', entry: 'main.js', style: 'shared/style.css' },
    { id: 'world_janggi', name: '朝鲜将棋', icon: '🇰🇷', sub: '10×9 · 马象互换', dir: 'games/world_janggi', entry: 'main.js', style: 'shared/style.css' },
    { id: 'world_chaturanga', name: '印度象棋', icon: '🇮🇳', sub: '8×8 · 跳象', dir: 'games/world_chaturanga', entry: 'main.js', style: 'shared/style.css' },
    { id: 'world_myanmar', name: '缅甸象棋', icon: '🇲🇲', sub: '8×8 · 布阵', dir: 'games/world_myanmar', entry: 'main.js', style: 'shared/style.css' },
    { id: 'world_thailand', name: '泰国象棋', icon: '🇹🇭', sub: '8×8 · 升变/王不照面', dir: 'games/world_thailand', entry: 'main.js', style: 'shared/style.css' },
    { id: 'world_cambodia', name: '柬埔寨象棋', icon: '🇰🇭', sub: '8×8 · 兵双步升变', dir: 'games/world_cambodia', entry: 'main.js', style: 'shared/style.css' },
    { id: 'world_senterej', name: '埃塞俄比亚象棋', icon: '🇪🇹', sub: '8×8 · 移动阶段', dir: 'games/world_senterej', entry: 'main.js', style: 'shared/style.css' },
    { id: 'world_shatar', name: '蒙古象棋', icon: '🇲🇳', sub: '8×8 · 狮驼', dir: 'games/world_shatar', entry: 'main.js', style: 'shared/style.css' },
    { id: 'world_jetan', name: '西藏象棋', icon: '🏔️', sub: '10×10', dir: 'games/world_jetan', entry: 'main.js', style: 'shared/style.css' },
    { id: 'world_malay', name: '马来象棋', icon: '🇲🇾', sub: '8×8 · 无象', dir: 'games/world_malay', entry: 'main.js', style: 'shared/style.css' },
    { id: 'world_java', name: '爪哇象棋', icon: '🇮🇩', sub: '8×8 · 兵升后', dir: 'games/world_java', entry: 'main.js', style: 'shared/style.css' },
    { id: 'world_arabic', name: '阿拉伯象棋', icon: '🇸🇦', sub: '8×8 · 王直线', dir: 'games/world_arabic', entry: 'main.js', style: 'shared/style.css' },
    { id: 'world_turkish', name: '土耳其象棋', icon: '🇹🇷', sub: '8×8 · 兵无升变', dir: 'games/world_turkish', entry: 'main.js', style: 'shared/style.css' },
    { id: 'world_shatranj', name: '波斯象棋', icon: '🇮🇷', sub: '8×8 · 兵升士', dir: 'games/world_shatranj', entry: 'main.js', style: 'shared/style.css' }
  ]
});

/* MPX 外链 DLC：以 iframe 载入 e.qlwq.xyz/export */
QileDLC.registerPack({
  id: 'mpx',
  name: '像素倍增',
  icon: '🔲',
  saveable: false,
  games: [
    { id: 'mpx_app', name: '像素方块的硬核对战', icon: '⚔️', sub: '不可操作，看谁能赢 · e.qlwq.xyz/export/', frame: 'https://e.qlwq.xyz/export/' }
  ]
});

/* DSICE 外链 DLC：以 iframe 载入 dsice.qlwq.xyz */
QileDLC.registerPack({
  id: 'dsice',
  name: '鱼乐无穷',
  icon: '🧊',
  saveable: false,
  games: [
    { id: 'dsice_app', name: 'Pixel Runner', icon: '🧊', sub: '沙海最后一枚冰 · dsice.qlwq.xyz/dsice/', frame: 'https://dsice.qlwq.xyz/dsice/' },
    { id: 'pucky_app', name: '酒鬼女神的酒诡', icon: '🍷', sub: '万魔殿夜酌 · dsice.qlwq.xyz/pukey-goddess/', frame: 'https://dsice.qlwq.xyz/pukey-goddess/', saveable: true },
    { id: 'lilac_app', name: 'LILAC CISTERN', icon: '📷', sub: '氯池病栋 · dsice.qlwq.xyz/lilac-cistern/', frame: 'https://dsice.qlwq.xyz/lilac-cistern/' }
  ]
});

QileDLC.registerPack({
  id: 'ai_games',
  name: 'AI 游戏 —— ⚠️不保证稳定性与质量',
  icon: '🎲',
  saveable: false,
  games: [
    { id: 'echo_lighthouse', name: '回声灯塔', icon: '🕯️', sub: '光与回声的雾夜守灯', frame: 'https://ai-games.qlwq.xyz/echo_lighthouse/' },
    { id: 'star_port', name: '星港引航员', icon: '⚓', sub: '惯性靠港 · 十关引航', frame: 'https://ai-games.qlwq.xyz/star_port/' },
    { id: 'mars_spud', name: '火星土豆', icon: '🥔', sub: '萤田站十日驻守，吃还是种', frame: 'https://ai-games.qlwq.xyz/mars_spud/' },
    { id: 'dark_tide_fisher', name: '暗潮渔夫', icon: '🎣', sub: '黑潮里钓起不该存在的东西', frame: 'https://ai-games.qlwq.xyz/dark_tide_fisher/' },
    { id: 'ant_colony', name: '蚁国筑巢', icon: '🐜', sub: '十天内把蚁巢撑到能越冬', frame: 'https://ai-games.qlwq.xyz/ant_colony/' }
  ]
});

