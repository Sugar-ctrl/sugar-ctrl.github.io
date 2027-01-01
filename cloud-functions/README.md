# 棋乐无穷云存档（EdgeOne Functions）

基于 EdgeOne Makers 的 Cloud Functions（Node.js）和 Blob 存储，为棋类游戏提供手动云存档。
`neo` 与根目录壳均已接入；两者共用同一套函数和浏览器端脚本。

> 状态：代码和本地测试已完成，待部署到 `e.qlwq.xyz`（生产）和 `qlwq7.qlwq.xyz`（预览）后做线上验证。

## 已确定的产品范围

- 账号由站长创建，不开放注册、不提供自助找回密码；忘记密码由站长重置。
- 用户名 + 密码登录。预计用户数小于 100。
- 现有“保存棋局 / 读取棋局”菜单中各增加一个云端选项，不改动本地文件和浏览器存档。
- 界面只使用一个默认槽位 `main`；后端从开始就按槽位设计，预留多槽位能力。
- 手动上传和下载，不做自动同步。
- 管理员鉴权只使用站长的定制动态码（见“管理员鉴权”）。

## 架构

```text
浏览器（neo / 根壳）
  │  cloud-save.js：登录、上传、读取
  │  Cookie 只在同站请求中发送
  ▼
https://e.qlwq.xyz/api/cloud-save/*
  │  Node.js Cloud Function
  │  认证、参数校验、版本冲突检查
  ▼
@edgeone/pages-blob
  └─ 命名空间 qlwq-cloud-save（可用 QLWQ_CLOUD_STORE_NAME 覆盖）
       ├─ v1/users/<username>.json
       ├─ v1/login-guards/<username>.json
       ├─ v1/sessions/<sha256(令牌)>.json
       ├─ v1/saves/<username>/<slot>.json
       ├─ v1/admin/guard.json
       └─ v1/admin/used/<分钟>/<sha256(动态码)>
```

管理凭证为无状态 HS256 JWT，不写入 Blob。管理员动态码的失败计数和已用动态码标记优先放在 Cloudflare D1（免费套餐即可），未配置 D1 时退回 Blob：

```text
Cloudflare D1（配置 QLWQ_D1_* 时，通过 D1 HTTP API 访问）
  ├─ qlwq_admin_guard          当前锁定截止时间
  ├─ qlwq_admin_failures       最近 10 分钟内的失败时间
  └─ qlwq_admin_used_codes     已用动态码（主键保证一次性）
```

- 生产 API 部署在 `e.qlwq.xyz`，`qlwq.xyz`、`www.qlwq.xyz`、`e.qlwq.xyz` 都可调用；预览域名 `qlwq7.qlwq.xyz` 调用自身同源的 `/api/cloud-save`。
- 登录态使用 API 所在域名上的 `HttpOnly; Secure; SameSite=Lax` Cookie（`Path=/api/cloud-save`），不把会话令牌写入 `localStorage`。
- 三个站点域名同属 `qlwq.xyz`，浏览器按“同站”处理，因此可以共用同一个 API 域名上的 Cookie。
- 预览环境可通过 `QLWQ_CLOUD_STORE_NAME` 使用独立 Blob 命名空间，避免与同项目的生产数据混用。
- CORS 只允许白名单中的来源，并允许携带 Cookie；不使用通配符。
- 所有用于修改数据的请求都需要携带自定义请求头 `X-QLWQ-CSRF: 1`；带 `Origin` 的请求必须命中来源白名单。
- 账号、用户会话和存档在 Blob 中（读取统一使用 `consistency: 'strong'`）；管理员鉴权的原子状态可选放在 Cloudflare D1，未配置数据库时仍可用旧的 Blob 方案（并发下非严格原子）。

### 代码位置

| 路径 | 说明 |
| --- | --- |
| `cloud-functions/api/cloud-save/[[default]].js` | 普通用户 API 的 Cloud Function 入口 |
| `cloud-functions/api/cloud-save-admin.js` | 管理 API 的 Cloud Function 入口 |
| `cloud-functions/lib/cloud-save/*.js` | 配置、HTTP/CORS、密码与动态码、Blob 业务逻辑、Cloudflare D1 管理员鉴权适配（`admin-d1.js`） |
| `cloud-functions/sql/admin-d1.sql` | Cloudflare D1（SQLite）管理员鉴权建表脚本 |
| `cloud-save.js`、`styles/cloud-save.css` | 根壳与 `neo` 共用的浏览器端脚本和样式 |
| `cloud-admin.html`、`cloud-admin.js`、`styles/cloud-admin.css` | 站长的云存档管理 Web 界面（静态页面，不依赖构建） |
| `tools/cloud-save-admin.js` | 站长在本机使用的管理命令行工具 |
| `tests/cloud-save/*.test.mjs` | 使用内存 Blob 替身的 Node 内置测试 |
| `package.json`、`package-lock.json` | 根级依赖：`@edgeone/pages-blob@0.0.21` |

## 账号与会话

### 用户记录

```json
{
  "v": 1,
  "username": "alice",
  "passwordHash": "scrypt$...",
  "disabled": false,
  "sessionVersion": 1,
  "createdAt": "2026-01-01T00:00:00.000Z",
  "updatedAt": "2026-01-01T00:00:00.000Z"
}
```

- 用户名规范化为小写后作为 Blob 键，限制为 `[a-z0-9][a-z0-9_.-]{1,31}`，创建后不允许改名。
- 密码使用 Node 内置 `scrypt`、随机盐保存，不保存明文；密码长度限制为 8 到 128 字节。
- 重置密码、禁用/启用账号时递增 `sessionVersion`，已有会话立即失效。
- 登录失败使用统一错误提示；未知用户名也执行一次虚拟密码校验。
- 登录失败计数和临时锁定单独存放在 `v1/login-guards/<username>.json`，不随登录失败回写用户记录，避免并发时覆盖刚完成的改密或禁用。
- 同一账号 10 分钟内累计 8 次密码错误会锁定登录 5 分钟；登录成功或站长改密/禁用/启用/删除账号时清除计数。
- 不提供默认账号。

### 会话

- 登录成功后生成 32 字节随机令牌，只放在 Cookie 中。
- Blob 只保存令牌的 SHA-256 哈希、用户名、会话版本、创建时间、过期时间。
- 默认有效期 30 天；退出时删除会话并清除 Cookie。
- 每次请求用强一致读取校验会话、用户是否存在、是否禁用、会话版本是否一致以及是否过期。
- Cookie 的 `Path` 限定为 `/api/cloud-save`，管理接口不使用 Cookie。

## 存档 API

基础路径：`/api/cloud-save`

| 方法与路径 | 说明 |
| --- | --- |
| `POST /auth/login` | 登录并设置 Cookie |
| `POST /auth/logout` | 退出并清除 Cookie |
| `GET /auth/me` | 获取当前登录账号 |
| `GET /saves` | 预留：列出当前用户各槽位元信息，当前界面不使用 |
| `GET /saves/:slot` | 读取槽位；`?meta=1` 只返回元信息 |
| `PUT /saves/:slot` | 上传存档，请求体 `{ "state": {...}, "baseRev": 0 }` |
| `DELETE /saves/:slot` | 删除槽位存档 |

- 槽位名限制为 `[a-z0-9_-]{1,32}`，当前界面固定使用 `main`。
- `state` 是各游戏现有 `getState()` 返回的 JSON，服务端不解释具体棋局规则。
- 校验 `state` 为对象且 `state.game` 为非空字符串（最长 100 字符）。
- 单份存档序列化后上限 512 KiB；请求体上限为 576 KiB。
- 存档记录包含 `slot`、`rev`、`updatedAt`、`size` 和 `state`。上传成功后 `rev` 加一。
- 上传时比较 `baseRev` 与云端当前版本；不一致返回 `409` 和云端元信息（若存档已不存在，`meta` 为 `null`），由用户决定重试、覆盖或取消。
- 所有 API 响应设置 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`。
- 日志和错误信息中不记录密码、会话令牌或棋局内容；未预期错误只输出错误码/名称和请求 ID。
- Blob SDK 目前没有带条件的覆盖写入，所以版本冲突检查和删除不是原子事务。两台设备恰好同时提交时，仍可能后写覆盖先写；顺序提交会正常得到 `409`。

### 错误约定

| 状态码 | 含义 |
| --- | --- |
| `400` | 参数、槽位名、存档格式或 JSON 不合法 |
| `401` | 未登录、会话过期或已失效、账号密码错误 |
| `403` | 来源、CSRF 请求头或管理员动态码不合法 |
| `404` | 接口不存在或管理目标账号不存在 |
| `405` | 请求方法不支持 |
| `409` | 存档版本冲突，响应带云端元信息 |
| `413` | 请求体或存档超过大小限制 |
| `429` | 登录或管理员动态码失败次数过多，带 `Retry-After` / `retryAfter` |
| `503` | 云端存储暂时不可用，或管理员参数未配置 |

## 前端

共享经典脚本 `cloud-save.js` 和样式 `styles/cloud-save.css`，根壳与 `neo` 复用，不引入打包流程。

- 两个壳均在“保存棋局”和“读取棋局”菜单中增加“☁️ 保存到云端 / ☁️ 从云端读取”，由各自 `index.html` 加载脚本和样式。
- 保存流程调用壳现有的状态收集逻辑（`neo` 的 `collectCurrentState`、根壳的 `currentState`）；读取流程把云端状态交给现有的 `loadState`。
- 未登录时先弹出登录框；只提供用户名、密码和“账号由站长开通，忘记密码请联系站长”。
- 保存前读取云端元信息；已有存档时显示原存档的游戏和时间，再确认覆盖。
- 遇到版本冲突时明确提示“云端存档已被其他设备更新”，由用户选择覆盖或取消。
- 读取前显示游戏、保存时间和版本，确认后交给壳加载。
- 弹窗显示当前账号，并提供退出登录；会话中途失效时在弹窗内重新登录后继续。
- 请求期间禁用重复提交；网络失败、会话过期、云端不可用显示错误并提供重试。
- `file://` 下 `QlwqCloudSave.isEnabled()` 为 `false`，云端菜单项会隐藏，离线单文件运行不受影响。
- 根壳中原本不支持存档的 iframe 游戏仍然不显示任何保存入口；`neo` 中支持 frame 存档的游戏走现有的 frame 存档桥。
- 脚本默认按访问域名选择 API：`qlwq7.qlwq.xyz` 使用同源 `/api/cloud-save`，其他域名使用 `https://e.qlwq.xyz/api/cloud-save`；同源相对路径也视为启用云存档。
- 本地调试可在加载 `cloud-save.js` 之前设置 `window.QLWQ_CLOUD_API = 'http://localhost:.../api/cloud-save'`，并在服务端环境变量 `QLWQ_CLOUD_ALLOWED_ORIGINS` 中加入对应来源。

## 管理员鉴权（动态码换取 10 分钟凭证）

管理员操作包括：创建账号、重置密码、禁用/启用账号、清理某账号云存档、删除账号（同时清理其存档和会话）。

管理接口与普通用户接口分开：

- 接口：`POST https://e.qlwq.xyz/api/cloud-save-admin`
- 请求体：`{ "action": "...", "username": "...", ... }`
- 第一次调用 `{ "action": "auth.login" }` 验证动态码，返回 `{ token, expiresAt, expiresIn: 600 }`。
- 后续操作在请求头携带 `X-QLWQ-Admin-Token: <token>`，不再需要动态码。
- 动态码可放在 `X-QLWQ-Admin-Code` 请求头或 `auth.login` 请求体的 `code` 字段，不放在查询参数或 URL 中。
- 凭证从签发时刻起固定有效 **10 分钟**，不因使用而续期，没有刷新接口；过期后必须重新验证动态码。重新验证会签发一张新的 10 分钟凭证。
- 凭证是无状态 **HS256 JWT**（载荷含 `iat`、`exp`，单位秒），使用环境变量 `QLWQ_ADMIN_JWT_SECRET` 签名；服务端不保存会话记录，每次请求只做本地签名与过期校验。原始凭证只在 `auth.login` 响应中出现一次。
- 服务端不提供管理凭证注销；无状态凭证在 `exp` 到期前始终有效，更换 `QLWQ_ADMIN_JWT_SECRET` 会让所有已签发凭证立即失效。
- 浏览器使用白名单内的 `Origin` 可直接调用：支持 `OPTIONS` 预检并返回 CORS 响应头（不使用 Cookie，也不返回 `Access-Control-Allow-Credentials`）；带 `Origin` 的浏览器请求还必须携带 `X-QLWQ-CSRF: 1`。白名单外的来源返回 `403` 且没有 CORS 头。

### 动态码规则

时间固定按 **UTC+8** 计算，`日`、`时`、`分` 都取 UTC+8 下的当前时间：

```text
code = (((日 + 时 + 分) % 100) × M + A) % 100
```

- `M`（乘数）和 `A`（加数）是两个秘密整数，只配置在 EdgeOne 环境变量中，不写入前端或仓库。
- `QLWQ_ADMIN_MUL`：`M`，整数 1–99；`QLWQ_ADMIN_ADD`：`A`，整数 0–99。
- `QLWQ_ADMIN_JWT_SECRET`：管理凭证 JWT 的 HS256 签名密钥，UTF-8 至少 32 字节，建议用随机长字符串。
- 没有默认值；动态码参数或 JWT 密钥未配置/格式不对时，管理接口返回 `503 admin_not_configured`。
- 结果补零为两位字符串（如 `07`），输入 1–2 位数字都会按补零后的两位数比较。
- 服务端接受**当前分钟和上一分钟**计算出的码，以容忍跨分钟边界和轻微时钟误差。
- 同一窗口内用过一次后，记录写入 `v1/admin/used/<分钟>/<code 的 SHA-256>`，再次使用该码返回 `403`；即使相邻分钟碰巧算出相同数字，也不会滑到另一个窗口再次通过。
- 失败保护：10 分钟内累计 5 次动态码错误（含格式错误）后，管理接口锁定 30 分钟并返回 `429` 和剩余秒数；成功后清零。
- 建议 `M` 选与 100 互质的数（如 3、7、9、11、13），避免动态码每几分钟重复。
- 动态码只在换取管理凭证时使用；每个动态码只能用一次，用过的码即使仍在时间窗口内也不能再次使用。

### 安全说明

这个方案确实按需求做成了“只看时间和两个秘密参数口算的两位动态码”，但它**不等同于标准 TOTP 或强管理员认证**：

- 每分钟只有 100 种可能，没有额外的长密钥。若 `M`、`A` 或公式泄露，任何人都能算出当前码；安全性依赖参数保密和失败锁定。
- 站点和代码仓库里不保存 `M`、`A` 的默认值；一旦怀疑泄露，应立即在 EdgeOne 环境变量中更换。
- 失败锁定会让攻击者可以故意输错几次，使站长在 30 分钟内无法执行管理操作（拒绝服务）。
- 动态码通过 HTTPS 请求头发送，不会进入 URL；请通过交互输入或环境变量提供，不要写进命令参数或脚本历史。
- 管理凭证是签名 JWT，10 分钟内等同于管理员权限；不要写入 URL、日志或公开页面。JWT 载荷只包含 `iat`/`exp`，不包含任何秘密，但拿到完整 token 即可在有效期内调用管理接口。浏览器页面若存在 XSS，凭证可能被同源脚本读取；建议只保存在内存或短时 `sessionStorage`，页面加载第三方脚本时要谨慎。
- `QLWQ_ADMIN_JWT_SECRET` 泄露等同于可以无限伪造管理员凭证；应使用至少 32 字节的随机值，怀疑泄露时立即更换。更换后旧凭证全部失效。

### 管理员动态码原子校验（Cloudflare D1，可选）

Blob 不支持可靠的原子条件写，因此管理员动态码的失败计数/锁定和一码一次在并发下不严格。配置 Cloudflare D1 后，这两件事由 D1 的一个 SQLite 事务完成，不需要额外部署 Worker，直接用 D1 HTTP API：

1. 在 Cloudflare 控制台「存储和数据库 → D1」创建一个数据库（例如 `qlwq-admin-auth`）。免费套餐最多 10 个数据库、每个 500 MB，这个场景只存几行状态，完全够用。
2. 在数据库控制台执行仓库里的 `cloud-functions/sql/admin-d1.sql`（也可以通过 D1 HTTP API 的 `/query` 端点执行）。它会创建：
   - `qlwq_admin_guard`：单行 `id=1`，保存 `locked_until` 锁定截止时间（毫秒时间戳，0 表示未锁定）；
   - `qlwq_admin_failures`：失败时间列表，只保留最近 10 分钟的记录；
   - `qlwq_admin_used_codes`：`(window_minute, code_hash)` 主键，保存已消费动态码和本次请求的 `claim_id`。
3. 创建一个专用的 Cloudflare API Token，权限只需「账户 → D1 → 编辑」，不要使用高权限全局 Token；同时记下 32 位 Account ID 和数据库的 Database ID（UUID）。
4. 在 EdgeOne 生产环境变量中配置三个变量并重新部署：
   - `QLWQ_D1_ACCOUNT_ID`
   - `QLWQ_D1_DATABASE_ID`
   - `QLWQ_D1_API_TOKEN`（只放 EdgeOne 服务端环境变量，不提交仓库、不写进前端）
5. 预览环境如需使用 D1 原子校验，请创建单独的 D1 数据库并配置独立的三个变量，避免消耗生产动态码或写入生产锁定状态；不配置时预览环境会退回 Blob 方案。

行为约定：

- `QLWQ_D1_ACCOUNT_ID`、`QLWQ_D1_DATABASE_ID`、`QLWQ_D1_API_TOKEN` 都配置且格式正确时使用 D1 路径，不读写 Blob 的 `v1/admin/guard.json` / `v1/admin/used/...`。
- 三个都未配置时退回旧的 Blob 实现，顺序使用正常，但并发失败计数/一码一次仍有竞态。
- 只配置其中一部分、ID 格式不对或 Token 为空时，管理校验返回 `503 admin_store_misconfigured`，不会悄悄回退到 Blob。
- D1 HTTP API 请求失败、返回错误或返回结构不是预期时返回 `503 admin_store_unavailable`。
- 动态码本身仍在 Node 中计算并用 `safeCodeEqual` 比较；D1 只收到当前毫秒时间、匹配到的分钟、动态码 SHA-256（仅匹配时发送）和随机 `claim_id`，不接触 `QLWQ_ADMIN_MUL`/`QLWQ_ADMIN_ADD`。
- 一次校验通过 D1 HTTP API 的 `batch` 提交 7 条语句，Cloudflare 会把它们放在同一个 SQLite 事务里顺序执行；D1 的同一个数据库由单个 Durable Object 串行处理请求，`qlwq_admin_used_codes` 的主键冲突由 `INSERT OR IGNORE` 原子决定，因此并发错误码无法绕过锁定，同一个动态码并发提交也只能成功一次。

### 管理 Web 界面

部署后通过 `https://qlwq.xyz/cloud-admin.html`（或 `https://www.qlwq.xyz/cloud-admin.html`、`https://e.qlwq.xyz/cloud-admin.html`；预览环境为 `https://qlwq7.qlwq.xyz/cloud-admin.html`）访问。页面没有放在大厅入口中，`meta robots` 也标记为不索引。

- 支持创建账号、重置密码（可留空自动生成随机密码）、禁用/启用账号、清空某账号云存档、删除账号；生成的随机密码只显示一次，并提供复制按钮。
- 进入页面时输入当前两位动态码换取 10 分钟管理凭证；凭证只保存在内存和当前标签页的 `sessionStorage`，关闭标签页或点击“清除凭证”只会清除本地保存的凭证（服务端无状态 JWT 在自然过期前仍有效）。页面每秒显示剩余时间，到期或服务端返回 `401` 时自动回到验证界面。
- 接口地址选择与 `cloud-save.js` 一致：`qlwq7.qlwq.xyz` 使用同源 `/api/cloud-save-admin`，其他域名使用 `https://e.qlwq.xyz/api/cloud-save-admin`。本地调试可在加载 `cloud-admin.js` 之前设置 `window.QLWQ_CLOUD_ADMIN_API`，并把本地来源加入服务端的 `QLWQ_CLOUD_ALLOWED_ORIGINS`。
- 所有请求带 `X-QLWQ-CSRF: 1`，不使用 Cookie；页面通过 `textContent` 渲染用户名和错误信息，管理凭证不会写入 URL、日志或页面可见内容。
- 删除、禁用、清空存档等操作会先弹出确认框；`file://` 直接打开页面时会提示无法调用管理接口。

### 管理命令行工具

需要本机 Node.js 18+（内置 `fetch`）。默认请求 `https://e.qlwq.xyz/api/cloud-save-admin`，可用 `QLWQ_CLOUD_ADMIN_URL` 覆盖。

```bash
# 第一次操作会提示输入一次两位动态码（非交互场景可用 QLWQ_CLOUD_ADMIN_CODE 提供）；
# 服务端返回 10 分钟凭证并缓存到本地，期间后续命令自动复用，过期后才会再次询问。
node tools/cloud-save-admin.js list
node tools/cloud-save-admin.js create alice          # 生成随机密码并只显示一次
node tools/cloud-save-admin.js reset-password alice  # 生成随机密码并让旧登录失效
printf '%s' 'custom-password' | node tools/cloud-save-admin.js create bob --password-stdin
node tools/cloud-save-admin.js disable alice
node tools/cloud-save-admin.js enable alice
node tools/cloud-save-admin.js clear-saves alice     # 只清理云存档，保留账号
node tools/cloud-save-admin.js delete alice          # 删除账号、存档、会话
```

- `delete` 总是同时删除该用户的云存档和会话，避免以后创建同名账号时读到旧存档。
- 工具把凭证缓存到 `~/.qlwq-cloud-admin-token.json`（权限 `0600`，绑定管理接口 URL），可用 `QLWQ_CLOUD_ADMIN_TOKEN_FILE` 改路径；也可用 `QLWQ_CLOUD_ADMIN_TOKEN` 直接提供凭证并跳过缓存和动态码。
- 缓存凭证本地过期或服务端返回 `401` 时，工具会重新要求输入动态码；非交互环境（如管道读取密码）会尝试 `/dev/tty`，没有终端时需通过 `QLWQ_CLOUD_ADMIN_CODE` 提供。
- 工具不会自动计算动态码：站长按 UTC+8 时间口算后输入。
- 凭证不可续期，每次调用不会延长有效期。

### 浏览器调用示例

页面来源必须命中默认白名单（`https://qlwq.xyz`、`https://www.qlwq.xyz`、`https://e.qlwq.xyz`）或 `QLWQ_CLOUD_ALLOWED_ORIGINS` 中的来源。管理接口不使用 Cookie，`fetch` 不需要 `credentials: 'include'`，但需要带上 `X-QLWQ-CSRF: 1`。

```js
const ADMIN_API = 'https://e.qlwq.xyz/api/cloud-save-admin';

async function adminRequest(body, token) {
  const headers = {
    'Content-Type': 'application/json',
    'X-QLWQ-CSRF': '1'
  };
  if (token) headers['X-QLWQ-Admin-Token'] = token;
  const response = await fetch(ADMIN_API, {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || `HTTP ${response.status}`);
  return data;
}

// 第一次验证动态码，返回 { token, expiresAt, expiresIn }
const login = await adminRequest({ action: 'auth.login', code: '07' });
// 之后 10 分钟内复用 token，过期后重新 auth.login
const { users } = await adminRequest({ action: 'users.list' }, login.token);
```

- 把 `token` 保存在内存（或明确短期保存）即可，不要把管理凭证写进 URL、日志或页面可见的 DOM。
- 每个管理操作响应会附带 `adminExpiresAt`，便于前端在过期后提示重新验证动态码。

## EdgeOne 部署

- 根目录 `package.json` 只声明 `@edgeone/pages-blob@0.0.21`，不设置 `"type": "module"`，避免影响现有的 CommonJS 工具脚本；`package-lock.json` 一并提交。
- `cloud-functions/package.json` 只用于声明 `"type": "module"`，让函数目录内的 `.js` 按 ESM 解析；首次部署时需验证 EdgeOne 能正确识别函数入口并安装根依赖。
- Cloud Functions 路由：
  - `cloud-functions/api/cloud-save/[[default]].js` → `/api/cloud-save/*`（catch-all，函数内部再解析子路径）
  - `cloud-functions/api/cloud-save-admin.js` → `/api/cloud-save-admin`
  - `cloud-functions/lib/` 下文件不导出 Handler，只作为辅助模块。
- `edgeone.json` 在原有 `/*` 缓存规则之后增加 `/api/*` 的 `Cache-Control: no-store`；API 代码自身也会设置 `no-store`，部署后仍需用 `curl -I` 验证最终响应头没有被全局规则覆盖。
- 生产 CORS 白名单内置 `https://qlwq.xyz`、`https://www.qlwq.xyz`、`https://e.qlwq.xyz`；本地开发和预览域名通过 `QLWQ_CLOUD_ALLOWED_ORIGINS`（逗号分隔）追加，不配置时不放行 localhost 或 `https://qlwq7.qlwq.xyz`。
- 在 EdgeOne 项目环境变量中至少配置 `QLWQ_ADMIN_MUL`、`QLWQ_ADMIN_ADD`、`QLWQ_ADMIN_JWT_SECRET`；只配在需要的环境中，不提交仓库。`QLWQ_ADMIN_JWT_SECRET` 至少 32 字节。用户登录和云存档 API 不依赖这些变量，但未配置时管理接口不可用。
- 可选配置 Cloudflare D1（见“管理员动态码原子校验”）：设置 `QLWQ_D1_ACCOUNT_ID`、`QLWQ_D1_DATABASE_ID`、`QLWQ_D1_API_TOKEN` 三个环境变量，并在 D1 数据库中执行 `cloud-functions/sql/admin-d1.sql`。未配置时管理鉴权仍使用 Blob。
- `QLWQ_CLOUD_STORE_NAME` 可选，默认 `qlwq-cloud-save`；名称需匹配 `[A-Za-z0-9][A-Za-z0-9_-]{0,62}`，不合法时 API 返回 `503 store_misconfigured`。同一 EdgeOne 项目的 Preview 与 Production 默认共享 Blob，预览若需隔离可配置为 `qlwq-cloud-save-preview`（首次调用自动创建命名空间）。
- 通过 Git 仓库触发 EdgeOne 构建；直接上传静态文件不会安装 npm 依赖。
- 默认 Blob 命名空间 `qlwq-cloud-save` 在首次调用 `getStore({ name, consistency: 'strong' })` 时自动创建。

### 预览环境（`qlwq7.qlwq.xyz`）

1. 推送 `qlwq-7.0` 分支到 GitHub；在现有项目的 **项目设置 → 环境管理 → 预览** 开启自动部署，或使用部署钩子触发该分支部署。
2. 构建配置：根目录 `./`、输出目录 `/`、构建命令留空、安装命令 `npm install`，Node.js 20.x 或 22.x。
3. 在 **预览** 环境变量中配置：
   - `QLWQ_ADMIN_MUL`、`QLWQ_ADMIN_ADD`、`QLWQ_ADMIN_JWT_SECRET`
   - `QLWQ_CLOUD_ALLOWED_ORIGINS=https://qlwq7.qlwq.xyz`
   - 可选 `QLWQ_CLOUD_STORE_NAME=qlwq-cloud-save-preview`
   - 可选独立的 `QLWQ_D1_ACCOUNT_ID`、`QLWQ_D1_DATABASE_ID`、`QLWQ_D1_API_TOKEN`（使用单独的预览 D1；不配置则退回 Blob）
4. 修改环境变量后重新部署；Preview 环境关联所有未分配到其他环境的非生产分支，域名始终指向该环境最新的成功部署。
5. **域名管理 → 添加自定义域名** 输入 `qlwq7.qlwq.xyz`，完成归属验证后在 DNS 服务商为 `qlwq7` 添加控制台给出的 CNAME；编辑该域名并把关联环境设为 **预览**，申请/配置 HTTPS 证书并开启强制 HTTPS。
6. 管理工具调用预览接口时覆盖管理地址：

```bash
QLWQ_CLOUD_ADMIN_URL=https://qlwq7.qlwq.xyz/api/cloud-save-admin \
node tools/cloud-save-admin.js list
```

### 部署后验证

1. `curl -i https://e.qlwq.xyz/api/cloud-save/auth/me` 应返回 `401` JSON，且带 `Cache-Control: no-store`。
2. 从 `https://qlwq.xyz`、`https://www.qlwq.xyz`、`https://e.qlwq.xyz` 分别登录并保存/读取；检查登录响应的 `Set-Cookie` 具有 `HttpOnly; Secure; SameSite=Lax; Path=/api/cloud-save`。
3. 使用不存在/错误的 `Origin` 访问应返回 `403` 且没有 `Access-Control-Allow-Origin`。
4. 用 `node tools/cloud-save-admin.js create <用户名>` 创建测试账号，确认首次验证动态码后后续命令自动复用凭证、随机密码只显示一次；再用该账号走完整保存、覆盖确认、双窗口冲突、读取和退出流程。
5. 验证密码错误 8 次锁定、管理员动态码重放被拒、动态码连续失败 5 次锁定、管理凭证 10 分钟后失效且多次使用不续期；从白名单来源发起 `OPTIONS` 预检和带 `X-QLWQ-CSRF: 1` 的浏览器请求应成功，非白名单来源应返回 `403` 且无 CORS 头。
6. 在 `file://` 下直接打开 `index.html` 与 `neo/index.html`：云端入口隐藏，本地保存/读取、浏览器存档仍正常。
7. 确认 `qlwq.xyz` / `www.qlwq.xyz` 的静态资源仍按原规则缓存，而 `/api/*` 不被缓存。

## 本地测试

```bash
npm install            # 只需要安装 @edgeone/pages-blob
npm run test:cloud-save
```

测试使用 `tests/cloud-save/helpers.mjs` 中的内存 Blob 替身、本地假 D1 HTTP API 和 Node 内置 `node:sqlite`（不可用时跳过 SQL 集成用例），不连接真实 EdgeOne 存储或 Cloudflare D1；覆盖密码哈希、登录/锁定、会话失效、管理员动态码时间窗口与重放、失败锁定、并发错误码锁定与并发一码一次、10 分钟不可续期管理凭证（无状态 JWT、篡改/错误密钥/缺失密钥/non-HS256 拒绝）、Cloudflare D1 管理员批量 SQL 的调用参数/结果映射/错误处理/配置不完整拒绝、存档版本冲突/大小/槽位校验、store 名称配置、浏览器端默认 API 地址选择（含 `qlwq7.qlwq.xyz` 同源）、管理接口与用户 API 的 CORS/CSRF/Cookie 行为。

## 已知边界

- 云存档内容在 Blob 中是明文，站长在技术上可以查看，不做端到端加密。
- 云端不实时同步，只支持手动上传和下载。
- 站点本身加载的脚本拥有页面执行权限；HttpOnly Cookie 能防止令牌被脚本读取，但不能防御同源脚本恶意操作。
- 配置 `QLWQ_D1_ACCOUNT_ID`/`QLWQ_D1_DATABASE_ID`/`QLWQ_D1_API_TOKEN` 并执行 `admin-d1.sql` 后，管理员动态码的失败锁定与一码一次由 D1 的单事务 batch、主键约束和单数据库串行写入保证原子性；未配置时退回 Blob，`@edgeone/pages-blob@0.0.21` 的 `onlyIfNew` 不可靠，仍沿用“强一致读取 + 随机 nonce 回读确认”方案，并发下失败计数和一码一次不是严格原子的。
- 管理凭证为无状态 JWT，不产生 `v1/admin/sessions/` 记录；D1 路径每次校验都会清理 10 分钟前的失败记录和 24 小时前的 `qlwq_admin_used_codes`。Blob 回退路径的 `v1/admin/used/` 标记和过期用户会话不会自动批量清理，占用很小。
- 存档版本冲突检查（`putSave` 读现有 rev 再写）、用户登录失败计数、管理员对用户记录的读改写等仍不是严格事务，并发请求不受额外互斥保护；当前有意不迁移到 D1，后续如有需要再迁移。
- D1 免费套餐限制为每天 500 万行读取、10 万行写入、账号总存储 5 GB（单个数据库最大 500 MB）；当前管理鉴权只在管理员输入动态码时调用 D1，每次只读写寥寥几行，用量极小。若 D1 不可用（包括免费额度耗尽），管理登录会返回 `503 admin_store_unavailable`，不会静默退回 Blob 或绕过锁定。
