# DLC 包格式

> 本文档中的路径和命令均以 `/` 目录为当前目录。

平台支持**多个 DLC**，每个 DLC 里可以有**多个游戏**。DLC 有两种分发方式：

| 场景 | 方式 | 是否需要打包 |
| --- | --- | --- |
| 直接双击 `index.html`（`file://`） | 导入单个 `.qdlc` 文件 | 需要，用 `tools/pack-dlc.js` |
| 部署到 HTTP 服务器 | 把 DLC 目录放进 `dlc/`，在 `dlc/index.json` 登记 | 不需要 |

两种方式共用同一份目录结构和 `dlc.json`，所以可以先在服务器上调试，最后再打包给 `file://` 用户。

## 目录结构

```
dlc/
  index.json             服务器模式：列出要加载的 DLC 包
  manifest.js            预置 DLC 清单（经典脚本，可选）
  my-pack/
    dlc.json             包元信息 + 游戏列表
    shared/
      common.js          包级公共脚本（可选）
      style.css          包级公共样式（可选）
    game-a/
      main.js
      style.css
      assets/...
    game-b/
      main.js
      style.css
```

`dlc.json` 示例：

```json
{
  "id": "my-pack",
  "name": "我的 DLC",
  "icon": "🧩",
  "common": ["shared/common.js"],
  "games": [
    {
      "id": "game_a",
      "name": "游戏 A",
      "icon": "🅰️",
      "sub": "第一个游戏",
      "dir": "game-a",
      "entry": "main.js",
      "style": "style.css"
    },
    {
      "id": "game_b",
      "name": "游戏 B",
      "icon": "🅱️",
      "sub": "第二个游戏",
      "dir": "game-b",
      "entry": "main.js",
      "style": "style.css"
    }
  ]
}
```

字段说明：

- `id`：DLC 包 id，必须唯一。
- `common`：可选，包级公共脚本数组，相对 DLC 包根目录。首次进入本包任一游戏前按顺序执行一次，之后不再重复执行。
- `saveable`：可选，包内游戏默认是否支持存档，默认 `true`。设为 `false` 时平台隐藏保存按钮，并拒绝读取该游戏的存档；`games[].saveable` 可以按游戏单独覆盖。
- `games[].id`：游戏 id，全平台必须唯一，路由是 `#/dlc_<id>`。
- `dir`：游戏目录，相对 DLC 包根目录；缺省等于游戏 `id`。
- `entry`：入口脚本，默认 `main.js`。
- `style`：样式文件，默认 `style.css`；设为 `null` 表示不要样式。
- `loader`：可选。如果脚本不挂 `window.__games[id]`，而是提供全局初始化函数，就写函数名。
- `frame`：可选。iframe 外链游戏地址，字符串或 `{ src, title, allow, sandbox, referrerpolicy }`。声明后不再加载该游戏的 `script`/`style`，而是用 `<iframe>` 打开目标页面；游戏页顶部会显示“新标签页”按钮。iframe 游戏默认 `saveable: false`。
  如果 frame 游戏页面引入了存档桥客户端（见下文“iframe 游戏存档”）并实现了 `getState` / `setState`，把该游戏的 `saveable` 显式设为 `true` 即可使用壳的保存/读取棋局功能。最小示例见 `dlc/frame_demo/`。

游戏入口脚本和基础游戏写法一致，最后挂到 `window.__games[<id>]`：

```js
(function(){
  function init(container){
    container.innerHTML = '<div class="game-page active">游戏 A</div>';
    return {
      getState: () => ({ game: 'game_a' }),
      setState: () => {}
    };
  }
  window.__games = window.__games || {};
  window.__games['game_a'] = { init };
})();
```

## 包级公共脚本

多个游戏共用的工具函数不要复制到每个 `main.js`，放到包的 `common` 里：

```json
{
  "id": "my-pack",
  "common": ["shared/common.js"],
  "games": [
    { "id": "game_a", "dir": "game-a" }
  ]
}
```

```js
/* shared/common.js：经典脚本，挂在自定义命名空间上 */
(function(){
  window.MyPackCommon = window.MyPackCommon || {};
  window.MyPackCommon.cloneBoard = function(board){ /* ... */ };
})();
```

平台在**首次加载本包任一游戏前**执行这些脚本，顺序与数组一致，之后不会重复执行：

- HTTP 模式：用 `<script src>` 加载 `dlc/my-pack/shared/common.js`。
- `.qdlc` 模式：从包内文本内联执行。

注意：

- `common` 里的脚本只执行一次，重复进入游戏不会重跑；游戏自身的 `init` 仍会每次调用。
- 公共脚本没有独立的 DOM 容器，不要依赖 `container`；只放纯函数、常量或全局命名空间。
- 建议使用包专属命名空间（如 `window.MyPackCommon`）。如果要写入 `window.GameCommon`，先判断同名函数是否已存在，避免覆盖平台或其他 DLC 的实现。
- 公共样式可以直接由各游戏 `style` 指向同一个文件（如 `shared/style.css`），平台会去重，不会重复注入。

## iframe 外链游戏

如果游戏本身就是一个独立站点，可以直接注册成 iframe：

```json
{
  "id": "dsice",
  "name": "DSICE",
  "icon": "🧪",
  "games": [
    { "id": "dsice_app", "name": "DSICE", "icon": "🧪", "sub": "外链", "frame": "https://dsice.qlwq.xyz/" }
  ]
}
```

- `frame` 为字符串时直接作为 iframe 的 `src`；对象形式可写 `{ "src": "...", "title": "...", "allow": "...", "sandbox": "...", "referrerpolicy": "..." }`。
- 声明 `frame` 后不会再加载该游戏的 `script`/`style`，`dir`/`entry` 可以省略。
- iframe 游戏默认 `saveable: false`，进入游戏后不显示保存按钮，也不会接受该游戏的存档读取。
- 进入游戏后顶部会多出“↗ 新标签页”按钮，在新标签页打开同一地址；目标站点禁止被 iframe 嵌入时可以拿它兜底。
- 当前 `dlc/manifest.js` 里的 `dsice` 包就是该写法的示例。

## iframe 游戏存档

iframe 游戏与壳可能跨域，不能直接调用页面的 `getState` / `setState`。平台通过 `postMessage` 存档桥通信，通道名为 `qlwq-save`：

1. frame 页面引入 `frame-bridge-client.js`（部署在站点根目录，外链页面可用 `https://e.qlwq.xyz/frame-bridge-client.js`）。
2. 页面初始化完成后调用 `QlwqFrameBridge.attach({ getState, setState, canSave })`，约定与普通游戏一致：`getState` 返回可 JSON 序列化的完整状态，`setState` 恢复并重新渲染。
3. 在 DLC 清单里给该 frame 游戏写 `saveable: true`。
4. 壳会在 iframe 就绪并握手成功后显示“保存棋局”；存档文件外层为 `{ game, frame: true, version: 1, data }`，`data` 即游戏 `getState()` 的返回值。

安全约定：壳只接受来自当前 iframe 且 origin 与 `frame.src` 一致的消息；客户端只接受 `e.qlwq.xyz`、`qlwq.xyz`、`www.qlwq.xyz`、localhost 以及 `window.QLWQ_FRAME_ALLOWED_PARENTS` 中声明的父页面来源。

最小可运行示例：`dlc/frame_demo/`（“Frame 计数器” DLC），外链项目可直接参考 `dlc/frame_demo/game.html` 与根目录的 `frame-bridge-client.js`。

## 存档支持

`saveable` 是声明式开关，默认 `true`：

```json
{
  "id": "my-pack",
  "saveable": false,
  "games": [
    { "id": "game_a" }
  ]
}
```

- `saveable: false`：平台不显示保存按钮，也拒绝读取该游戏的存档。适合没有实现 `getState` / `setState` 的游戏。
- 包级 `saveable` 作为默认值，`games[].saveable` 可以按游戏单独覆盖。
- 游戏实例的 `canSave()` 只用于**临时状态**（例如升变中），不要用它声明“整个游戏不支持存档”。

## 方式一：服务器加载（HTTP，无需打包）

1. 把 DLC 目录放到 `dlc/my-pack/`。
2. 编辑 `dlc/index.json`：

```json
{
  "packs": ["my-pack"]
}
```

也可以写对象形式，自定义路径：

```json
{
  "packs": [
    { "id": "my-pack", "base": "dlc/my-pack" }
  ]
}
```

3. 用 HTTP 打开页面。平台会 `fetch('dlc/index.json')`，再逐个加载 `dlc/<id>/dlc.json` 和游戏脚本/样式。

服务器模式下，游戏脚本里的相对资源路径会按**页面地址**解析，不是按脚本地址。需要引用包内资源时用：

```js
const url = QileDLC.asset(container.dataset.packId, 'assets/icon.png');
```

`container.dataset.packId` 由平台在初始化前写入。

## 方式二：打包成 `.qdlc`（file://）

`.qdlc` 是一个 UTF-8 JSON 文件，里面包含包元信息、游戏列表和所有资源。文本文件按字符串存，二进制按 base64 存。

打包：

```bash
node tools/pack-dlc.js dlc/my-pack
# 或指定输出
node tools/pack-dlc.js dlc/my-pack dist/my-pack.qdlc
```

解包（方便检查/修改）：

```bash
node tools/unpack-dlc.js dist/my-pack.qdlc
```

打包后在大厅底部点击“导入 DLC”，选择 `.qdlc` 文件即可。可以一次选择多个 `.qdlc`，也可以混合选择 `.html` / `.js`。每次导入一个包，包内所有游戏会出现在同一个标题下；再导入其他包会继续增加新的 DLC 区块。

### 内嵌资源

- 游戏 JS/CSS 直接内嵌执行/注入。
- `common` 列出的公共脚本也会内嵌，并在首次进入本包任一游戏前执行一次。
- `saveable` 会随包保留，解包后仍写回 `dlc.json`。
- CSS 里的相对 `url(...)` 会自动解析成包内资源的 `blob:` 地址；包内 CSS 请直接用 `url(...)`，不要用 `@import`。
- JS 里用 `QileDLC.asset(container.dataset.packId, 'assets/icon.png')` 获取资源 URL。
- 平台会过滤 DLC CSS 中可能污染壳的全局选择器（`body`、`.entry`、`.panel` 等）。

## 预置 DLC（可选）

如果不想让用户手动导入，也可以在 `dlc/manifest.js` 里直接登记。它会在页面启动时执行，适合 `file://` 和 HTTP 两种场景：

```js
QileDLC.registerPack({
  id: 'my-pack',
  name: '我的 DLC',
  icon: '🧩',
  base: 'dlc/my-pack',   // 目录存在时可直接用；单文件分发用 .qdlc
  saveable: true,        // 可选：整个包默认是否支持存档
  common: ['shared/common.js'],
  games: [
    { id: 'game_a', name: '游戏 A', dir: 'game-a' }
  ]
});
```

旧的单游戏登记接口仍然可用：

```js
QileDLC.register({
  id: 'my_dlc_game',
  name: 'DLC 游戏',
  icon: '✨',
  loader: 'init_my_dlc_game',
  script: 'dlc/mygame.js',
  style: 'dlc/mygame.css'
});
```

## 注意

- 游戏代码继续用经典脚本，不要写 `import` / `export`；不要在 `file://` 下依赖 `fetch`。
- 每个包、每个游戏的 `id` 都要唯一；重复 id 会被跳过并在控制台提示。
- `main.js` 只会执行一次，重复进入游戏会重新调用 `init`。
- 不要修改 `export.*` 和 `qlwq-slop/`。
