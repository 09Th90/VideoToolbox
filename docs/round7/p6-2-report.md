# P6-2 报告 — wire 别名 / rect 生命周期 / 透明基座

- 工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`（TS/Electron）
- Python 生产根：`D:\Agent Work\软件开发\视频工具箱`（**本包未改任何 Python 文件**；`_player_daemon.py` 维持 P6-1 收口状态）
- 运行环境：Windows，PowerShell 7，Node v22.23.2 / npm 10.9.8；OS 真实 200% 缩放（AppliedDPI=192，dpr=2 常态）
- 范围：只解决「wire 到不了、rect 丢了、透明被祖先压住」三件事；渲染层接线（playerCommand/playerRect/onPlayerState 调用方）属 P6-3/P6-4，本包未接通。

## 1. 文件所有权与改动清单

本包只改下列 8 个文件；`features/edit` 其余文件、`package.json`、任何 Python 文件均未触碰。

| # | 文件 | 改动位置（当前行号） | 改动内容 / 新增行数 |
|---|------|----------------------|----------------------|
| 1 | `src\shared\player-contract.ts` | L84–94、L96–110、L114–115、L128–145、L164–185、L191–202、L213–221 | resp 双口径 helper `respErrorText` / `respValue`（L128–145，新增 18 行）；事件白名单加 `pos`、`bye`（L115）；`pos`→`position` 别名且同帧 `pause` 透传（L191–202）；`bye` 诊断帧解析（L213–221）；`physicalRectOf`（L239–258）**语义未动** |
| 2 | `src\main\services\player-daemon.ts` | L60–65、L157–164、L422–424、L506–515、L523–524、L602–609、L610–621、L676–681、L730–752、L792；`statePayloadOf` position 分支 | spawn 子窗 1×1 常量与 argv（L60–65、L157–164，新增 8 行）；`pendingRect` / `byeNoted` 字段（L422–424，新增 5 行）；`bye` 诊断分支（L602–609，新增 8 行）；ready 先 flush rect 再放行 `activeReady`（L610–621）；`sendRect` 缓存 + `writeRect` + `flushPendingRect`（L730–752，新增 23 行）；`statePayloadOf` position 帧同帧带 `pause`；两处定时器移除 `.unref?.()`（详见 §5 注记）；terminate 保留 `pendingRect` 语义注释（L792） |
| 3 | `src\renderer\src\env.d.ts` | 全文件重写（20 行） | 补 `playerControls: PlayerControlsApi` 声明 + 运行期由 preload `exposeInMainWorld` 合并注入说明；新增 `__playerCloseBypass?` 旁路标记声明（供 P6-4 读取） |
| 4 | `src\renderer\src\features\edit\api.ts` | L12–27（import 加 `PlayerApi`/`PlayerControlsApi`）、L4–7（边界注释）、L189–225 | 三个纯边界：`resolvePlayerApi(api)`（L197–201）、`getPlayerControls()`（L207–217，**全渲染层唯一触碰 `window.playerControls` 的位置**）、`closeWindowNow()`（L222–225，置旁路标记后 `winControls.close()`）；本文件不发起任何播放命令 |
| 5 | `src\renderer\styles\base.css` | `body` 规则 | `body` 背景改 `transparent`，`--page-bg` 从 body 移除；附透明祖先链与逐页巡检注释 |
| 6 | `src\renderer\styles\chrome.css` | `.content-host`、`.page` 规则 | `.content-host` 背景改 `transparent`；`.page` 保持 `var(--page-bg)` 不透明；注释改写为「页面级不透明 + 编辑页 shield」，写明 mpv 原生子窗祖先链在视频区必须透明的约束；标注 edit shield 全覆盖断言归 P6-4 |
| 7 | `tools\electron_transparent_check.js` | 文件头注释/TODO、`auditScript()` 全量改写、逐页截图循环、bounds/maximize/restore 截图前缀、最大化 alpha 解析、shots 汇总 | 口径更新：body/host 计算背景 alpha=0，`.page.active` alpha=1；每页 3×3 九点采样；7 页逐页截图 `p6_2_transparent_page_<n>_<feature>.png`；保留 TODO：edit 页 shield 全覆盖 / hole=host 断言由 P6-4 增补 |
| 8 | `tools\editor\player-daemon.test.ts` | import 类型；原 `sendRect` 用例按缓存语义更新；L 新增 §8 wire 别名 4 例、§9 pendingRect 2 例 | 新增 6 个用例；既有 20 用例 0 回归（其中 1 个断言顺序按新语义调整，见 §3） |

### 未改文件及原因

- `src\main\index.ts`：**未改**。`player:rect`/`player:command`/`player:state` 平面在 P5 已挂载到 `player-daemon` 服务；本包只动服务内部缓存/顺序，IPC 归属与通道名不变，主进程装配无需变更。
- `src\preload\index.ts`：**未改**。`playerControls` 平面在 P5 已 `exposeInMainWorld`，透明检查 bridge 全 true；本包只在 `env.d.ts` 补类型声明，preload 运行期合并已存在。
- `src\renderer\src\features\edit\styles\edit.css`：**未改**（属 P6-4）。现状 `.ed-video-host` 仍是 `background: #000`（edit.css L28），本包不动。
- `package.json`：未改（脚本挂载属 P7）。
- Python `_player_daemon.py`：未改。已核对 daemon `--width/--height` 为 plain `type=int`（默认 800/450），无下限校验，接受 1；rect op 经 `SetWindowPos` 归位，1×1 初始窗可正常落地。

## 2. wire 别名实现（拍板第 3 条）

### 2.1 resp 双向兼容（`player-contract.ts`）

- 错误文本：`record.error !== undefined ? record.error : record.err`，仅接受字符串；旧 `error`、spike `err` 两种写法都可解析。
- 成功载荷：`record.value !== undefined ? record.value : record.result`；用 `!== undefined` 判空，**不使用 `||`**，`false` / `0` 等合法假值保留。
- 两个 resp 分支（`event==='resp'` 与无 event 的兼容口径）都走同一组 helper。

### 2.2 event 别名 `pos` → `position`

- 白名单：`['ready','position','pos','duration','state','fps','aspect','bye']`。
- `case 'pos'` 与 `case 'position'` 合并：映射后 `event:'position'`；`positionMs` 取 `record.ms ?? record.value`（ms 取整）；**同帧若带 `pause:boolean`，一并落进该事件帧**。
- 服务层 `statePayloadOf` 的 position 分支同时输出 `positionMs` 与 `pause`，保证同一帧同时更新 position 与 playing，不拆两帧。

### 2.3 `bye` 诊断事件

- 解析为 `{ kind:'event', event:'bye', fatal?:boolean }`（`fatal` 非 boolean 但存在时归一为 `true`）。
- **不**映射进 `player:state`，**不**新增通道；`player-daemon.ts` 收到后进 `bye` 分支：只记一条 dim 日志，`byeNoted` 守卫重复帧不刷屏；新 transport 周期（`attachTransport`）复位守卫。

### 2.4 `physicalRectOf`

- 语义保持不变：dpr 两位小数 → CSS×dpr 取整；非法载荷返回 null。既有单测原样通过。

## 3. rect 生命周期（拍板第 2 条：不加物理 bleed，仍发精确 round(CSS×dpr)）

- **`pendingRect`**：`sendRect` 无论是否 ready 都只缓存最后一次合法 rect；未 ready 时**不反向拉起 daemon**（不 spawn、不写帧）。
- **ready 顺序固定**：ready 帧到达后，先 `flushPendingRect()` 把缓存 rect 写给当前 transport，再 `settle('ready')` 放行 `activeReady`。调用方 `await ready` 之后才发 `load`，daemon 收到的第一帧 rect 一定在 load 之前。
- **spawn 子窗 1×1**：argv 追加 `--width 1 --height 1`，避免首帧 800×450@0,0 在父窗左上角闪一下；首个 rect 帧到达后由 daemon `SetWindowPos` 归位。
- **崩溃重启 / 重新 spawn**：`pendingRect` 跨重启保留；新 transport ready 后 `flushPendingRect` 重套最后一次几何。
- **close / terminate 语义**：terminate 后**保留**最后一份 `pendingRect`（重新 spawn / load 时复用，由 ready flush 重套）；新的 `sendRect` 到达时覆盖。注释已写在 `pendingRect` 字段与 terminate 收口处。

### 单测结果（`tools\editor\player-daemon.test.ts`）

命令：`node --import tsx --test tools\editor\player-daemon.test.ts`

- **tests 26 / pass 26 / fail 0 / cancelled 0**（duration 1037.5 ms，日志 `p6-2-player-daemon-test.log`）。
- 既有 20 用例 0 回归；新增 6 用例：
  1. `wire 别名：pos → position 事件，positionMs 取整，pause 同帧保留`（解析层：`pos`/`position` 双写法、`positionMs`、`pause` 断言）；
  2. `pos 帧经服务层：positionMs 与 pause 在同一帧事件载荷落地`（服务层：`onEvent` 收到 `{ positionMs, pause }` 单帧）；
  3. `resp 双口径兼容：error/err、value/result 新旧写法都可解析；false/0 不被吞`（4 组键名 + `result:0` + `result:false` 断言）；
  4. `bye：识别为诊断事件，不产生 player:state；重复帧只记一条 dim 日志`（`events.length===0`；bye 日志仅 1 条）；
  5. `pendingRect：未 ready 时缓存且不触发 spawn；ready 后 rect 帧先于 load 帧落盘`（假 transport 记录帧顺序：`ops[0]==='rect'`、`ops[1]==='load'`）；
  6. `pendingRect：崩溃重启 / 重新 spawn 后重套最后一次缓存 rect`（transport[1] ready 后重套 `{x:1,y:2,w:640,h:360}`）。
- 既有 `sendRect` 用例断言顺序按新语义调整：ready flush 的缓存帧 `{1,1,1,1}` 作为首帧先落盘，随后的 `{10,20,800,450}` 为最后一帧 rect；行为断言不变。
- 对照回归：`tools\editor\editor-service.test.ts` **15/15 pass / fail 0**（`p6-2-editor-service-test.log`）。

### 注记：定时器 `unref` 移除（本包内修复，避免既有超时用例挂起）

排查中发现：ready 握手定时器与在途请求定时器原本调用 `.unref?.()`。在当前 Node v22.23.2 + `node --test` runner 下，fake transport 环境没有其他 ref 句柄，unref 定时器不触发，事件循环提前排空，超时类用例被 runner 判为 `cancelledByParent`（探针复现：unref 定时器不触发，ref 定时器正常）。本包将这两处 `.unref?.()` 移除并保持 ref：定时器在 ready/响应到达/超时/daemon-down/terminate 时都会 `clearTimeout`，不残留句柄；生产路径不会因此挂住退出。此调整属 `player-daemon.ts` 自有文件，未改动其他服务。

## 4. 类型与边界（为 P6-3/P6-4 铺底座，未接线）

- `env.d.ts`：`window.playerControls: PlayerControlsApi` + 运行期 preload 合并说明；`window.__playerCloseBypass?` 旁路标记。
- `api.ts`：
  - `resolvePlayerApi(api)`：桥已暴露 `playerCommand` 时返回 `PlayerApi`，否则 `null`（降级不伪造成功）；
  - `getPlayerControls()`：唯一触碰 `window.playerControls` 的位置，形状不符返回 `null`；
  - `closeWindowNow()`：置 `window.__playerCloseBypass = true` 后调 `window.winControls?.close()`；旁路标记供 P6-4 的 beforeunload 确认逻辑读取。
- 本包未在任何页面/hook 中发起 `load/play/pause/...` 播放命令；渲染层对 `playerCommand/playerRect/onPlayerState` 仍为 0 调用（P6-3 接线）。

## 5. 透明基座巡检结果（`tools\electron_transparent_check.js`）

命令：`npx electron tools\electron_transparent_check.js`（build 后运行）；日志 `p6-2-transparent.log`，截图 `docs\round7\spike-shots\p6_2_transparent_*.png`（未覆盖任何 `p5_*` / `p6_u07_*`）。

**总体结论：PASS，`problems=[]`，`consoleErrors=0`，`pageCount=7`，bridge 平面全 true。**

### 5.1 逐页九点采样（每页 3×3，共 63 点，gaps=0）

| 导航 | feature | body alpha | content-host alpha | `.page.active` alpha | 采样点 | 透出空隙 |
|------|---------|-----------|--------------------|----------------------|--------|----------|
| 首页 | home | 0 (`rgba(0,0,0,0)`) | 0 | 1 (`rgb(23,24,27)`) | 9 | 无 |
| 视频处理 | download | 0 | 0 | 1 | 9 | 无 |
| 视频库 | library | 0 | 0 | 1 | 9 | 无 |
| 字幕处理 | subtitle | 0 | 0 | 1 | 9 | 无 |
| 字幕编辑 | edit | 0 | 0 | 1 | 9 | 无（视频宿主仍 `#000`，见 §5.3） |
| 流水线 | page | 0 | 0 | 1 | 9 | 无 |
| 设置 | settings | 0 | 0 | 1 | 9 | 无 |

- 九点采样口径：在活动页包围盒内按 3×3 取中点，`elementFromPoint` 后沿祖先链上溯到 `.page.active`，任一祖先计算背景 alpha≥1 即记 `covered=true`；63 点全部 `covered=true`。
- 缝隙处置：**未回退 body 透明**。本次 7 页均未发现 `.page` 未盖住的空隙，无需给额外容器补不透明底色；未新增补丁选择器。
- 最大化后复核：活动页背景 `rgb(23,24,27)`，alpha=1；`restore` 后非最大化；`win:maximized` 事件往返 `[true, false]` 到达渲染层。

### 5.2 bridge 平面（仍全 true）

- `winControls`：minimize / toggleMaximize / close / onMaximizedChange 全 true；
- `playerControls`：playerRect / onPlayerState 全 true；
- `api.playerCommand` 存在；无效 action `nope` 本地拒绝 `invalid-request`（`playerCommandShape.rejected=true`），未 spawn Python daemon。

### 5.3 截图清单（10 张，`docs\round7\spike-shots\`）

- 逐页：`p6_2_transparent_page_1_home.png`、`page_2_download.png`、`page_3_library.png`、`page_4_subtitle.png`、`page_5_edit.png`、`page_6_page.png`、`page_7_settings.png`；
- 阶段：`p6_2_transparent_bounds.png`（1080×720）、`p6_2_transparent_maximized.png`、`p6_2_transparent_restored.png`。

### 5.4 遗留（交 P6-4）

- `edit.css` 的 `.ed-video-host` 现状仍是 `background: #000`（本包未改）；edit 页 shield 全覆盖断言、hole=host（视频区挖洞归 player host）的像素级校验在检查器中以 TODO 注释保留，由 P6-4 增补。

## 6. 门禁实跑记录（全部实跑，数字来自日志）

| 门禁 | 命令 | exit | 结果数字 | 日志 |
|------|------|------|----------|------|
| typecheck | `npm run typecheck`（node + web） | **0** | 0 错误 | `p6-2-typecheck.log` |
| build | `npm run build`（typecheck + electron-vite build） | **0** | main 223.96 kB / preload 7.09 kB / renderer 153 modules，构建成功 | `p6-2-build.log` |
| daemon 单测 | `node --import tsx --test tools/editor/player-daemon.test.ts` | **0** | 26/26 pass，0 fail，0 cancelled | `p6-2-player-daemon-test.log` |
| editor 单测 | `node --import tsx --test tools/editor/editor-service.test.ts` | **0** | 15/15 pass，0 fail | `p6-2-editor-service-test.log` |
| 透明检查 | `npx electron tools/electron_transparent_check.js` | **0** | 7 页 / 63 点 gaps=0 / problems=0 / consoleErrors=0 / bridge 全 true / 10 截图 | `p6-2-transparent.log` |
| blocks 扫描 | `npm run test:blocks:scan` | **0** | **14 规则**，`totals.violations=0`，`files=0` | `p6-2-blocks-scan.log` |
| IPC 门禁 | `npm run test:ipc` | **0** | 12/12 pass；30 业务通道断言不变（preload 30 invoke 白名单、窗口 4 平面不混入 30 通道） | `p6-2-test-ipc.log` |

### 进程收口

- 门禁跑完后复核：`electron` / `python` / `mpv` 进程残留 **0**（WMI 按 Name 匹配计数=0）；日志中无在途 daemon 子进程。

## 7. 交接给 P6-3 / P6-4

- **P6-3（渲染层接线）**：经 `getPlayerControls()` 取 `playerRect/onPlayerState`，经 `resolvePlayerApi(props.api)` 取 `playerCommand`；rect 上报走 `window.playerControls.playerRect`，状态订阅走 `onPlayerState`。契约/服务/类型/样式底座已就位。
- **P6-4（编辑页视频区 shield）**：读取 `window.__playerCloseBypass` 跳过 beforeunload 确认；`.ed-video-host` 改透明挖洞归 player host；检查器增补 shield 全覆盖 / hole=host 像素断言。
- 本包未新增 IPC 通道、未改 30 通道归属表、未动 Python 协议。
