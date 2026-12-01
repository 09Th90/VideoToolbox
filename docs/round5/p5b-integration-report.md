# P5b 集成报告：生命周期挂接 + 媒体测试矩阵 + 审计修复（R5/I4）

- 日期：2026-11-28
- 执行：P5b 集成子模型
- 输入：P1–P4 交付（`p1-service-report.md` / `p2-main-report.md` / `p3-shell-report.md` / `p4-features-report.md`）、合规审计 `audit-r5.md`（F1/F3 修复并入）、P5a 两条集成约定（封网 env / 取消残留口径）、`kb-write-trace.md`（F8 修复并入）
- 结论：**全部交付物完成；验收矩阵全绿；真实学习库全程零写入（SHA / size / mtime 三项与基线逐位一致）**

---

## 1. 交付清单

### 1.1 生命周期挂接（交付 1，`src/main/index.ts`）

| 钩子 | 实现 |
|---|---|
| 启动 | `app.whenReady` → `configurePythonRuntimeFromApp(...)` 之后 `void cleanupMediaJobDirs().catch(...)`——异步清理 `<数据根>/data/media_jobs` 下 24h 前任务目录，不阻塞首屏，失败只留主进程日志（L74-79） |
| 退出 | `window-all-closed`（现有退出路径）→ `void cancelAllDownloads('应用退出').finally(() => app.quit())`——先取消排队任务、对运行中任务发取消请求；`cancelAll` 内部 `Promise.race(…, sleep(5000))` 最多等 5s 后退出（L97-103；`CANCEL_ALL_GRACE_MS` 复用 P2 实现） |

自检：`grep cancelAllDownloads|cleanupMediaJobDirs src/main/index.ts` → import（L7）+ 两处调用（L77/L101）均在。

### 1.2 package.json 新脚本（交付 2，照现有 `node --import tsx --test` 运行器风格）

| 脚本 | 命令 |
|---|---|
| `test:media:unit` | `node --import tsx --test tools/media/media-service.test.ts` |
| `test:media:python` | `node --import tsx --test tools/media/python.test.ts`（与 `test:subtitle:python` 同款运行器） |
| `test:media:electron` | `npm run build && electron tools/media/electron-ipc-check.js` |
| `test:media:plug` | `node tools/media/media-plug-test.mjs` |

### 1.3 tools/media/electron-ipc-check.js（交付 3，新建）

照 `tools/subtitle/electron-ipc-check.js` 模板，build 后 electron 实跑（临时 userData + 临时 `VT_DATA_ROOT` + 全套隔离 env：`VT_NO_SYNC` / `VT_NO_CALIB_SYNC` / `VT_SYNC_DIR` / `VT_SYNC_ROOT` / `VT_SYNC_KB` 全指临时根）。要点：

- **27 键口径**：25 个 invoke 方法（含 `downloadProbe/downloadStart/downloadCancel/mergeRun/splitRun`）+ `onLog/onProgress`，全部断言在 `window.api` 上（`apiKeyCount=27`）；
- **I3 口径**：`delete process.env.VT_MEDIA_SERVICE_ENTRY`，验生产默认入口解析（`<VT_PYTHON_ROOT>/src/features/_media_cli.py`）；
- **端到端用例**（全部经渲染层 `window.api` 发起，夹具用 Python 工程 `tools/ffmpeg.exe` lavfi 造素材）：
  1. `mergeRun` 手动一对（3s 短视频 + m4a）→ `ok:true`、`okCount=1`、产物落盘；
  2. `splitRun` copy 两段（4s、`-g 30`、切点 00:00:02）→ `segments=2`、两段产物存在；
  3. `downloadProbe` 本地 HLS mock（master.m3u8 720p）→ 1 档画质 + `recommendedFormatId`；
  4. `downloadProbe` 直链负例 → `no-quality`；
  5. `downloadStart` 直链 mock → 终态 resolve、成品落盘（`nFiles=2`）、渲染层收到 **4 条 `[jobId] ` 前缀的 scope=download progress 事件** + 73 条 scope=download 日志；
  6. `downloadCancel` 幂等：未知 jobId → `not-running`；已终态任务 → `completed`；
  7. `mergeRun` 一成一败 → `ok:false / status=partial / error.code=partial / partialOutput=true / okCount=1`（partial 不当成功）。
- **封网**（P5a 约定）：`VT_PROXY_LOCK=0` + `VT_YTDLP_PROXY=<本地正向代理>`，代理只转发 127.0.0.1、CONNECT 与非本机 host 一律 403；所有 mock 只绑 127.0.0.1，零真实外网。
- 输出 `MEDIA ELECTRON IPC PASS` + 数字摘要（`apiKeyCount / methods / probeFormats / splitSegments / downloadNFiles / downloadProgressEvents / cancelNotRunning / cancelCompleted / partialNotSuccess / consoleErrors=0`）。

**偏差说明（如实）**：检查脚本内的静态文件 mock 与正向代理 mock 是 `tools/media/lib/harness.mjs` 同款逻辑的 **CJS 逐字移植**，而非直接 import——harness 是 ESM 且在模块加载时就改写 `process.env.VT_DATA_ROOT` 等隔离变量，import 会把被测主进程的数据根从检查自己的 TEMP_ROOT 劫走（harness 的临时根与 TEMP_ROOT 不同）。移植未改任何行为语义。

### 1.4 tools/media/media-plug-test.mjs（交付 4，新建，照 home-plug-test.mjs）

副本工程（排除 node_modules/out/docs/data，node_modules 走 junction）→ 7 轮 build + Electron 检查：

| 轮次 | 期望 |
|---|---|
| baseline | 7 导航、默认 `#page-home`、download 宿主页 `data-panel-slot="merge"` + `"split"` 双板块在位 |
| 移出 features/download | 6 导航、宿主页消失（双板块随之缺席）、默认页回退 home |
| 恢复 download | 7 导航 + 双板块 |
| 移出 features/merge | 导航仍 7（panel 不进导航）、merge 缺席、split 在位 |
| 移出 features/split | split 缺席、merge 在位 |
| 恢复重建复检 | 双板块齐全 |

日志 `docs/round5/logs/p5b-plug-<时间戳>.log`（脚本自写）+ `p5b-media-plug.log`（运行捕获）。**真实工程目录零移动**（只动临时副本；失败时 finally 恢复并重建正常版本）。

**home-electron-check.js 最小扩展**（不破坏既有口径）：
1. 可选 panel 断言三环境变量：`HOME_PANEL_HOST` / `HOME_PANEL_PRESENT` / `HOME_PANEL_ABSENT`——宿主导航在位时逐个断言 `[data-panel-slot]` 存在/缺席；宿主被移出时 PRESENT 必须为空、ABSENT 自动满足；
2. 宿主 manifest 缺失（拔插移出宿主）时，注册表「panel.host 悬空 → console.error 并跳过」是 P3 的**设计降级**，该条预期消息不再判失败（正则精确匹配 `panel.host "<host>" 不是注册表内已存在的可见积木`，仅 host manifest 缺失场景生效；其余 console.error 照旧失败）；
3. `HOME_PANEL_HOST` 未设置时整段跳过——`test:home:plug` / `test:subtitle:plug` / `test:settings:plug` 既有口径回归全部通过。

### 1.5 subtitle 检查 20→25（交付 5）

`tools/subtitle/electron-ipc-check.js`：header 注释与 `expectedMethods` 追加 `downloadProbe / downloadStart / downloadCancel / mergeRun / splitRun`（20→25）。回归 PASS（27 键、108 changes、byteEqual）。

---

## 2. 审计 / 协调者并入的修复

| 项 | 文件 | 修复 | 验证 |
|---|---|---|---|
| **F1**（审计） | `src/main/services/media-python.ts` `splitFailure` partial 分支 | 补 `segments === outputs.length` 校验（与 ok 分支同口径）：partial 信封 segments≠outputs.length 一律 internal、result 弃用 | `media-service.test.ts` 新增负例（partial + segments=2 / outputs=1 → internal）；P2 报告 §2.3「ok 与 partial 都校验」此前与代码不符，**已修正为属实** |
| **F3**（审计） | Python `src/features/_media_service.py` | 新增 `_sanitize_urls()`（http(s) URL 去 query/fragment，保留 scheme+host+path），应用于 `_brief`（全部 error detail/message 路径）、`_Emitter.log`（stderr NDJSON message）、`_partial` / `_failure`（信封 message/detail 兜底）；密钥脱敏仍由 `emitter.redact` 负责，引擎零改动 | `tests/test_media_service.py` 新增 `test_probe_failed_detail_url_sanitized`（probe-failed + `?token=supersecret&x=1` → 信封 detail/message 与 stderr 日志均不含 query）；ProbeTest 4/4，全量 50/50 |
| **F2**（审计） | `src/main/index.ts` | 即交付 1（本就属任务书） | typecheck 0 错 + grep 自检 |
| **F8**（kb-write-trace） | `tools/electron_smoke.js`、`tools/subtitle/electron-ipc-check.js` | 两处直接 Python 校准 spawn 补隔离 env（`VT_NO_SYNC/VT_NO_CALIB_SYNC/VT_SYNC_DIR/VT_SYNC_ROOT/VT_SYNC_KB`，`VT_DATA_ROOT` 已有）+ 防御纵深 `--kb <TEMP_ROOT>/subtitle_learned_kb.json`（挡 `cli.py:124-125` cwd 相对自动加载） | 修复后 `test:smoke` 与 `test:subtitle:electron` 各自前后真实库 **mtime_ns 逐位一致**（此前该链路每进程双写、mtime 跳变）；引擎零改动 |
| 集成 bug（P5b 实测发现） | `src/main/services/media-python.ts` `nullableNumber` | **`downloadRun` 把 `height:null` 收敛成 `Number(null)=0`**，服务端 `height ≥ 360` 校验拒绝 → 渲染层显式传 null 的下载任务一律 `invalid-request` 失败（媒体 electron 端到端首跑暴露；harness 直连服务不复现，因为是适配层 bug）。修复：null 保持 null（typeof 判定，不再 `Number()` 强转）；单文件唯一调用点（`downloadRun.height`） | `media-service.test.ts` 新增显式 `height:null` 断言锁定；media electron 复跑 downloadOk=true、nFiles=2 |

**记录不修（按审计处置）**：F4（`VT_MEDIA_SERVICE_ENTRY` 不做文件名白名单，与 subtitle 同口径）、F5（`ark.py` mtime 12:24 与 12:21–12:24 KB 备份属并行校准活动，非 R5 改动）、F6（`nFiles=max(1,…)` 空文件夹兜底口径）、F7（cancel waitMs>timeoutMs 边界重合）。**12:21–12:24 的 KB 备份与 ark.py 改动未做任何「修复」动作。**

---

## 3. 验收矩阵（全绿）

| 项 | 命令 | 结果 | 日志 |
|---|---|---|---|
| 构建 | `npm run build`（typecheck + electron-vite build） | exit 0 | p5b-typecheck.log（typecheck 0 错，node+web） |
| 媒体单测 | `npm run test:media:unit` | **18/18**（含 F1 负例 + height:null 锁定） | 本报告 §2；复跑见 p5b 各步骤 |
| 媒体 Python 端到端 | `npm run test:media:python` | **50/50 OK**（49 + F3 新例，280s） | p5b-media-python-unittest.log |
| 媒体 Electron IPC | `npm run test:media:electron` | **PASS**（27 键 / probe 1 档 / merge ok / split 2 段 / download nFiles=2 + 4 条 jobId 前缀 progress / cancel 幂等 / partial 不当成功 / consoleErrors=0） | p5b-media-electron.log |
| 媒体拔插 | `npm run test:media:plug` | **PASS**（7 轮 build+check 全过，EXIT=0） | p5b-media-plug.log、p5b-plug-2026-11-28T05-15-24-241Z.log |
| 字幕 Electron IPC（27 键口径） | `npm run test:subtitle:electron` | **PASS**（missing=[]、stats/calib 108、byteEqual、**KB mtime 前后一致**） | p5b-subtitle-electron-f8.log |
| 冒烟 | `npm run test:smoke` | **PASS**（108 changes、byteEqual、**KB mtime 前后一致**） | p5b-smoke-f8.log |
| 导航契约 | `npm run test:home` | **4/4** | — |
| home 拔插回归 | `npm run test:home:plug` | **PASS**（EXIT=0） | p5b-home-plug-regression.log |
| settings 拔插回归 | `npm run test:settings:plug` | **PASS**（EXIT=0） | p5b-settings-plug-regression.log |
| 门禁自测 | `npm run test:blocks:self` | **SELF-TEST PASSED**（17/17） | p5b-self-test.log |
| 全仓扫描 | `npm run test:blocks:scan` | **14 规则 0 violations** | p5b-scan.log / p5b-scan.json |
| 设置回归 | `npm run test:settings` | **46/46** | — |
| IPC 契约 | `npm run test:ipc` | **12/12** | — |
| 字幕契约 | `npm run test:subtitle:contract` | **7/7**（25 通道口径） | — |
| 校准 / status-info 回归 | `npm run test:calib` / `npm run test:status-info` | **16/16** / **10/10** | — |

## 4. 隔离与学习库零写入证据

- 真实库指纹（会话开始 / F8 修复验证前 / 全部测试完成后三次采样一致）：
  `SHA256=3B405C4ED7932E7F22CB1A079759B08BEC132BF8B12ADDE8F8F81B6F54F4680C`、`size=2224530`、`mtime_ns=1795839878258491000`——**内容与 mtime 双零变化**。
- 本轮全部 Electron 检查（media / subtitle / smoke / home / settings / media-plug）注入临时 userData + 临时数据根；media 与 subtitle 检查含全套 kb 隔离 env；直接 Python 校准链（smoke / subtitle 检查）经 F8 修复后零写真实库。
- **I3 口径修正（照实记录）**：「全部测试链零写入」此前对 test:smoke / test:subtitle:electron 两条直接校准链不成立（同字节重写 + mtime 跳变）；F8 修复后该声明对**本轮修复后的这两条链**成立，仍以 harness 链的 sitecustomize shim 为最强隔离（覆盖未来新通道的纵深差异如实保留）。
- **封网边界（照实记录）**：本轮媒体链路（probe/download）全部指向 127.0.0.1 本地 mock，`VT_YTDLP_PROXY` 指向仅转发 127.0.0.1 的本地正向代理（非本机 host / CONNECT 一律 403）、`VT_PROXY_LOCK=0`，与 P5a 最终证据同口径；未捕获网络报文，以 mock 绑定地址与代理白名单为封网依据。P5a 开发期曾发生过的出网探测（仅探测）不属本轮运行。

## 5. 开放项（照实列出）

1. **引擎根修未做**（超出本轮授权）：`calib_core/sync.py` 对值相同条目不置 changed、KB 解析尊重 `VT_DATA_ROOT`——F8 是服务壳/测试侧最小补齐，引擎侧建议后续立项。
2. **media electron 检查的 mock 为 CJS 移植**而非 import harness（理由见 §1.3 偏差说明）；若未来 harness 的 mock 增加能力（如 throttle），需同步移植。
3. **F4–F7** 按 audit 处置记录不修（§2 表）。
4. 取消场景的 `.part` 残留口径（P5a 约定 2）：media electron 检查只断言 not-running / completed 幂等，未做「运行中取消 + partialOutput ⟺ 残留」不变量断言——该不变量已由 P5a python 端到端与 P4 UI 残留文案覆盖，electron 层未重复建设（跨进程取消窗口在 electron 检查里需要长节流 mock，收益低）。
5. `test:media:python` 现为 50 例（P5a 49 + F3 负例），P1 报告的 49/49 数字对应修复前口径。

## 6. 交付文件清单

| 文件 | 变更 |
|---|---|
| `src/main/index.ts` | +import、启动清理钩子、退出取消钩子（最小改动） |
| `package.json` | +4 脚本 |
| `tools/media/electron-ipc-check.js` | 新建（27 键 + 媒体端到端 + 封网 + 隔离） |
| `tools/media/media-plug-test.mjs` | 新建（download/merge/split 三积木拔插） |
| `tools/home/home-electron-check.js` | 最小扩展：panel 断言 env 开关 + 宿主移出时悬空 panel.host console.error 白名单 |
| `tools/subtitle/electron-ipc-check.js` | expectedMethods 20→25 + F8 隔离 env + `--kb` |
| `tools/electron_smoke.js` | F8 隔离 env + `--kb` |
| `src/main/services/media-python.ts` | F1（splitFailure partial segments 校验）+ 集成修复（nullableNumber null 保持） |
| `tools/media/media-service.test.ts` | +F1 负例、+height:null 锁定、头注释同步 |
| Python `src/features/_media_service.py` | F3（`_sanitize_urls` 四处接入，引擎零改动） |
| Python `tests/test_media_service.py` | +F3 负例（URL 脱敏） |
| `docs/round5/p5b-integration-report.md` | 本报告 |
| `docs/round5/logs/p5b-*.log` | §3 表所列全部证据日志 |
