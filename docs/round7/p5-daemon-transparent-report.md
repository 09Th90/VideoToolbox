# Round7 / I5 Phase 3 —— 播放器 daemon 客户端 + 主窗口透明化 + player 通道接线报告（P5）

- 日期：2026-11-28
- 范围：TS 播放器 daemon 客户端（工程首个常驻子进程）、主窗口透明化（ADR §10.2 横切变更）、player 三平面接线（command/rect/state）、CSS 防回归、计数断言 29→30、fake-transport 单测、透明窗口全页回归 + 专项截图
- 契约依据：docs/round6/editor-adr.md §10（10.2 透明化 / 10.3 daemon 协议 / 10.5 通道平面，冻结）+ docs/round6/player-spike-report.md（踩坑实录）+ tools/spike/electron-s1.js / electron-s3.js（HWND / rect 换算 / waiters / killPy 口径）
- 不碰：Python 源码（P4/P1）、src/renderer/src/features/（P6）、tools/gates/、package.json（P7）、真实外网、真实学习库

## 1. 交付清单（7 项全交付）

| # | 文件 | 动作 | 内容 |
| --- | --- | --- | --- |
| 1 | src/main/services/player-daemon.ts | 新建 | 常驻 stdio JSON-RPC 客户端（~640 行）：① PlayerTransport 抽象（write 不含换行、onData/onStderr/onClose/onError），生产 `createChildTransport` spawn `<root>/src/features/_player_daemon.py --parent-hwnd <HWND> --mpv-dir <dir>`（cwd=Python 根、windowsHide、**显式 PYTHONUTF8=1 / PYTHONIOENCODING=utf-8**，spike 踩坑逐字）；② 握手：spawn→等 `{event:'ready'}` 帧（readyTimeoutMs 15s），超时按崩溃处理；③ req-resp 关联照 electron-s3.js waiters：`Map<id,{resolve,reject,timer}>`，响应关联字段兼容 `req`（spike 口径）/`id` 双写；④ 事件帧 position/duration/state/fps/aspect → PlayerStatePayload 增量映射（缺字段不编造，ms 取整）→ onEvent 回调；⑤ 崩溃自动重启 ≤3 次（handleClose 按当前 transport 身份过滤旧进程迟到事件；就绪期崩溃 failWaiters 后沿 activeReady 链重启，超上限置 failed 不再新建）；⑥ terminate：quit 帧→stdin EOF→1.5s 宽限→killProcessTree（复用 python-cli 同一收口，导出为 `export async function killProcessTree`），幂等、failed 可复位；⑦ 单例 + `configurePlayerDaemon/getPlayerDaemon/terminatePlayerDaemon/resetPlayerDaemonForTest`（照 download-queue 生命周期模式）；⑧ deps 可注入 transport/launch/parentHwndProvider/超时/sleep 供 fake 单测；⑨ ops 封装：load/play/pause/seek/step/speed/close（本地校验 invalid-request 不启动 daemon）+ sendRect（仅就绪时转发，未就绪静默丢弃不反向拉起）；⑩ 入口候选：configurePythonCli.entry（文件名匹配 `_player_daemon|_player_service.py`）> `VT_PLAYER_SERVICE_ENTRY` > 默认 `<root>/src/features/_player_daemon.py`；mpv 目录 `VT_MPV_DIR` > `<root>/tools/mpv`，缺失即 not-configured/spawn-failed **不猜路径不空转重启** |
| 2 | src/shared/player-contract.ts | 填充 | P2 骨架 + daemon wire 三类帧类型（PlayerDaemonRequestFrame/RespFrame/EventFrame）、`parsePlayerDaemonFrame`（resp/event 解析 + 坏行→null 降级日志）、`physicalRectOf`（spike electron-s1.js L139-148 逐字口径：dpr 两位小数→CSS×dpr 取整；非法载荷 null）；头部注释更新为 30 通道口径 |
| 3 | player 通道接线 | 改 | src/shared/ipc-contract.ts：IpcContract +`player:command`（invoke，args[command:PlayerCommandAction]→PlayerCommandResult）、IPC_CHANNELS +playerCommand、FEATURE_IPC_CHANNELS.edit 追加（edit 功能 5 通道、**功能数仍 15**）、PRELOAD_INVOKE_CHANNELS +playerCommand、SubtitleInvokeMethod 并入 PlayerApi、注释 29→30（头部总账 + preload 白名单说明 + player:rect/state 独立平面说明）；src/shared/types.ts：+PlayerServiceError（6 码）/PlayerCommandAction（7 action 判别联合，§10.3 ops 逐字）/PlayerCommandResult（无 partial，failed|timeout）/PlayerApi/PlayerControlsApi，re-export PlayerRectPayload/PlayerStatePayload；src/main/ipc/runtime.ts：+`emitToFocusedPlayer`（仿 emitToRenderer，player:state 不进 IpcEventContract）；src/main/ipc/features/edit.ts：+player:command handler 调 player-daemon 单例（handler 不触碰窗口）；src/preload/index.ts：apiImpl 并入 PlayerApi +playerCommand（走白名单 invoke）+ `playerControls`（playerRect:send、onPlayerState:subscribeRaw，照 winControls 模式 exposeInMainWorld 并 Object.freeze） |
| 4 | src/main/index.ts | 改 | 透明化：+`transparent:true`、**删 `backgroundColor:'#17181b'`**，保持 frame:false/show:false/ready-to-show（ADR §10.2）；+ipcMain.on(PLAYER_SEND_CHANNELS.rect)（physicalRectOf 换算后交 daemon.sendRect；win: 通道零改动）；daemon 生命周期：whenReady 时 `configurePlayerDaemon`（只配置 parentHwndProvider=`getNativeWindowHandle().readBigUInt64LE(0)` / onEvent→emitToFocusedPlayer / onLog→runtime log scope=edit，**不 spawn**——editor 页挂载后由 player:command 首启，P6 接线）；退出钩子 `window-all-closed`：cancelAllDownloads 与 terminatePlayerDaemon 并行收口（Promise.allSettled）后 quit |
| 5 | src/renderer/styles/chrome.css | 改 | 透明窗口防回归：`.page` 补显式 `background:var(--page-bg)`（双层保底升级页面级显式），`.dl-panel/.mg-page/.sp-page` 集中补同款（样式本体在 features/ 内，按约束集中写在本文件）；**body + content-host 背景不删**；注释注明 P6 编辑页视频区需局部透明覆盖 |
| 6 | 计数断言 29→30 / 25→30 | 改 | src/main/ipc/ipc-registry.test.ts（PLAYER_CHANNELS 入 ALL_CHANNELS、契约/preload/归属表/挂载四组 30 断言 + 用例名，15 功能挂载 30 通道）；tools/settings/ipc-contract.test.ts（EDIT 6 套断言、preload 30 invoke 白名单计数与方法绑定 +playerCommand、editMethods +playerCommand 保旧方法 12 个、30 通道三处计数、窗口平面用例名）；tools/subtitle/contract.test.ts（30 通道 ×5）；tools/media/electron-ipc-check.js + tools/subtitle/electron-ipc-check.js（P2 移交项落地：METHODS/expectedMethods 追加 editLoad/editSave/editTransform/editWaveform/playerCommand = 30 invoke，注释 25→30 / 27→32 键口径）；src/main/ipc.ts 启动自检注释 29→30 |
| 7 | tools/editor/player-daemon.test.ts + tools/electron_transparent_check.js | 新建 | daemon 单测 20 用例（fake transport，全绿）；透明窗口专项 electron 脚本（复刻 electron-s1.js AUTO 序列：加载→setBounds 1080x720→最大化→还原 + 三张截图 docs/round7/spike-shots/p5_transparent_*.png + 全页 7 导航巡检 body/content-host/.page.active 背景 alpha=1 + preload 三平面就位 + player:command 无效 action 本地拒绝链路 + win:maximized 事件往返 + consoleErrors=0） |

## 2. daemon wire 协议（本包冻结的 TS 侧口径，P4/P6 对齐用）

- 传输：stdin/stdout 行分隔 JSON、显式 UTF-8；TS→daemon `{id, op, ...params}`（op ∈ load/play/pause/seek/step/speed/close/rect/quit；load{file} / seek{ms, exact?} / step{n} / speed{rate} / rect{x,y,w,h 物理像素}）；daemon→TS `{event:'resp', req:<id>, ok, error?}` 与 `{event:'ready'|'position'|'duration'|'state'|'fps'|'aspect', ...}`；响应关联兼容 `req|id` 双口径（spike→ADR 平滑过渡）。
- 生命周期：editor 页挂载→首个 player:command 触发 ensureStarted（单飞）；就绪后 `player:rect` 每帧同步几何；崩溃自动重启 ≤3；卸载/退出 terminate（quit→EOF→1.5s→killProcessTree）。
- 请求超时：普通 8s、load 15s、ready 握手 15s；timeout 结果 retryable=true，not-configured/spawn-failed retryable=false。
- player:command 结果不伪造成功：daemon ok=false → `{ok:false,status:'failed',error:{code:'internal',message:<daemon 原文>}}`；本地拒绝 → invalid-request；管道断裂 → daemon-down。

## 3. 验收数字（全部实跑，日志 docs/round7/logs/p5-*.log）

| 项 | 要求 | 实测 | Exit |
| --- | --- | --- | --- |
| typecheck（node+web） | 通过 | **PASS**（p5-typecheck.log） | 0 |
| npm run build | 通过 | **PASS**（p5-build.log，out/ 三端产物 2.54s） | 0 |
| test:ipc | 全绿（30 通道） | **12/12**（p5-test-ipc.log） | 0 |
| ipc-registry.test.ts | 全绿 | **58/58**（p5-test-ipc-registry.log；15 功能挂载 30 通道） | 0 |
| test:subtitle:contract | 全绿（30 通道） | **7/7**，含「IPC 契约：30 个业务通道」（p5-test-subtitle-contract.log） | 0 |
| test:settings | 不回归 | **46/46**（p5-test-settings.log） | 0 |
| tools/editor/player-daemon.test.ts | 全绿 | **20/20**（p5-player-daemon-test.log：握手 2 / 崩溃重启 3 / req-resp 关联与乱序 3 / 事件转发 2 / 在途请求 1 / terminate 2 / rect 2 / 本地拒绝 1 / launch 解析 4） | 0 |
| tools/editor/editor-service.test.ts | 不回归 | 15/15（p5-test-editor.log） | 0 |
| test:smoke（透明窗口） | PASS、consoleErrors=0 | **SMOKE PASS**（calib 108、byteEqual、consoleErrors=0） | 0 |
| test:ui（透明窗口） | PASS、consoleErrors=0 | **UI SMOKE PASS**（主题切换/导航联动正常） | 0 |
| test:home | 不回归 | **4/4**（导航 7 项） | 0 |
| test:media:electron | PASS（30 方法） | **PASS**（p5-test-media-electron.log，consoleErrors=0，merge/split/download 端到端照旧） | 0 |
| test:subtitle:electron | PASS（30 方法） | **PASS**（p5-test-subtitle-electron.log：apiKeyCount=**32**=30 invoke+2 事件、missing=[]、calib 108、byteEqual、consoleErrors=0） | 0 |
| 透明窗口专项 | PASS + 3 截图 | **PASS**（p5-transparent-check.log + spike-shots/p5_transparent_{bounds,maximized,restored}.png，7/7 页背景 alpha=1、setBounds/maximize/restore 几何正确、win:maximized 事件往返 true/false、consoleErrors=0） | 0 |
| test:media:unit / test:status-info | 不回归 | 18/18、10/10 | 0 |
| test:blocks:scan | 0/0 | totals violations=0（player-daemon.ts / player-contract.ts 未触发 14 规则） | 0 |
| KB 指纹 | 一致 | `subtitle_learned_kb.json` SHA256 `3b405c4e…f4680c` == 当日 12:21 基线备份；全部 electron 测试沿用隔离 env（临时 userData + VT_DATA_ROOT + VT_NO_SYNC/VT_NO_CALIB_SYNC/VT_SYNC_* 全套） | — |
| 进程残留 | 无 | 运行后无 `_player_daemon` / electron 残留（现存 2 个 python 进程属并行 media 包任务，与本包无关） | — |

## 4. 透明化回归结论（ADR §10.2 验收）

1. **全页渲染正常**：透明主窗口下 7 个导航页（首页/视频处理/视频库/字幕处理/字幕编辑/设置/积木模板）逐页巡检，body、content-host、`.page.active` 计算背景全部 alpha=1（rgb(23,24,27)），无任何页面透桌面；body+content-host 双层保底保留。
2. **几何序列**：setBounds 1080x720 → 最大化 → 还原，窗口几何与页面重排正确，三张截图存 docs/round7/spike-shots/（bounds/maximized/restored），自绘标题栏与 win:minimize/toggle-maximize/close、win:maximized 事件在透明窗口下零改动可用。
3. **面板显式背景**：download 页 `.dl-panel`、merge `.mg-page`、split `.sp-page` 补齐 `background:var(--page-bg)`（集中放 chrome.css，features/ 内样式未触碰）；`.page` 同款，视觉与改造前一致（原保底即 page-bg）。
4. **U-07 观察记录（Open 项，本轮实测边界）**：① 200% DPI（scaleFactor=2）下 setBounds/maximize/restore 与页面渲染零错位；rect 的 CSS×dpr→物理像素换算有单测钉死（spike 口径）；② capturePage 在透明窗口下正常取证（HTML 内容完整），mpv 未运行故外来子窗口捕获缺口未复测；③ 远程桌面 / 多屏混合 DPI / 视频区点击归属未在本环境出现，**维持 Open**，留 P6 集成时按 spike 报告 §6 方法验证；④ rect 1px 错位透桌面的风险由 P6 的子窗口 rect 同步承担（TS 侧换算已冻结）。

## 5. 关键设计决策与理由

1. **响应关联双口径**：P4 daemon 在途，spike 用 `req`、ADR 帧用 `id`——客户端解析层兼容两者（parsePlayerDaemonFrame），发送层固定 `{id,op,...}`，集成轮零改动切换。
2. **sendRect 不反向拉起 daemon**：几何帧来自渲染层 resize，daemon 未就绪时静默丢弃；否则任意页面 resize 都会 spawn Python（违背「editor 页挂载才 spawn」）。
3. **崩溃重启与握手超时统一预算**：restartLimit=3 同时覆盖「就绪后崩溃」与「ready 握手超时」，均走 destroyTransport→重试；失败态（failed）下 ensureStarted 直接拒绝，须 terminate 复位——避免配置错误（如 P4 未部署）空转 60s+。
4. **killProcessTree 从 python-cli 导出复用**：Windows taskkill /T /F 数值 PID、非 Windows 进程组 SIGKILL，与一次一进程模型同一收口；不复制第二份实现。
5. **透明化 CSS 防回归放 chrome.css**：`.dl-panel/.mg-page/.sp-page` 本体在各 feature CSS，按「不碰 features/」约束集中写在 chrome.css 并注释说明归属；`.page` 显式背景后，P6 编辑页视频区需局部覆盖透明（`.page[data-feature='edit']` 链路），已在 chrome.css 注释与报告标记。

## 6. 偏差与诚实边界（照实）

1. **真 daemon 未联调**（任务预案内）：P4 的 `_player_daemon.py` 尚未在 Python 工程出现，单测全部 fake transport；resolvePlayerLaunchConfig 对入口缺失显式报 spawn-failed（含候选清单 + `VT_PLAYER_SERVICE_ENTRY` 提示），集成归 P6。electron 专项只验 preload 平面与「无效 action 本地拒绝」链路，**不触发 spawn**。
2. **deps 注入无 `now`**：任务书写 transport/spawn/now，实现未用时间戳（terminate 收口用 sleep 注入），以 sleep 替代——语义等价、少一个未用注入点。
3. **`player:state` 推送目标**：`emitToFocusedPlayer` 落在当前聚焦窗口（与 emitToRenderer 同口径）；编辑页单窗场景无歧义，多窗（无此产品形态）不适用。
4. **U-07 三项未观测**（远程桌面 / 混合 DPI / 点击归属）：环境不具备，维持 Open（§4.4）。
5. **调试工具性发现（非产品缺陷）**：Electron `executeJavaScript` 对格式错误的 IIFE（`({…})()` 误写）报「An object could not be cloned」而非语法错误，排障时具有误导性；专项脚本已修正并加 per-step 错误标签（步骤「bridge/audit/…」）。
6. **并行在途进程**：测试期间观察到 `tests.test_media_service` unittest 与 `_media_cli.py` 各一进程属并行任务，未干扰本包测试（媒体 electron 门禁 PASS）。

## 7. 日志清单（docs/round7/logs/）

- p5-typecheck.log（exit 0）／p5-build.log（exit 0）
- p5-player-daemon-test.log（20/20）／p5-test-editor.log（15/15）
- p5-test-ipc.log（12/12）／p5-test-ipc-registry.log（58/58）／p5-test-subtitle-contract.log（7/7）／p5-test-settings.log（46/46）
- p5-test-smoke.log／p5-test-ui.log（均 PASS，consoleErrors=0）／p5-test-home.log（4/4）
- p5-test-media-electron.log／p5-test-subtitle-electron.log（均 PASS，30 invoke + 2 事件）
- p5-test-media-unit.log（18/18）／p5-test-status-info.log（10/10）／p5-blocks-scan.log（0/0）
- p5-transparent-check.log（PASS，7 页巡检 + 三阶段几何）
- 截图：docs/round7/spike-shots/p5_transparent_bounds.png / p5_transparent_maximized.png / p5_transparent_restored.png
