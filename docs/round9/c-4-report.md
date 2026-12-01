# Round9 I7（实时字幕 + 悬浮窗）C-4 独立验收报告

- 验收日期：2026-11-30（Asia/Shanghai）
- TS 工程根：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- Python 根：`D:\Agent Work\软件开发\视频工具箱`
- 捆绑解释器（唯一允许使用，3.12.10，含 soundcard）：`D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe`；PATH 中 3.13.18 无 soundcard，全程未使用。
- 验收口径：按冻结契约（`docs/round9/live-adr.md` 附录 A + 裁决修正、`contracts/live-service.schema.json`）逐项真跑；**不为让测试变绿而改产品语义**；拿不到硬证据的项如实标 `indirect` / `skipped` 并写明替代证据链。
- 隔离口径：测试状态 / 数据根一律 `%TEMP%`；生产 `data\` 只读、学习库零写入、禁联网、禁装包、未改引擎冻结文件。build / Electron 用例串行执行。

---

## 1. 回归总表（权威汇总：`docs/round9/logs/c-4-regression-summary.json`）

| 口径 | 项数 | pass | red | pending |
|---|---:|---:|---:|---:|
| 全量回归 | 34 | **34** | **0** | **0** |
| 原 Round8 B-3 基线 | 27 | **27** | 0 | 0 |
| 本轮 Round9 live | 7 | **7** | 0 | 0 |

- 回归器：`tools/live/run-c4-regression.mjs`（复制自 `tools/pipeline/run-b3-regression.mjs`，`LOG_DIR` 改为 `docs/round9/logs`；`SCRIPTS` = 原 27 项 + live 7 项）。
- 复现命令（工程根下）：`npm run test:live:regression`
- 汇总字段：`total / pass / red / pending / items[] / residualProcessesAfter`。
- 收尾残留进程计数（回归结束快照，`residualProcessesAfter`）：

| electron | python | pythonw | ffmpeg | mpv |
|---:|---:|---:|---:|---:|
| 0 | 0 | 0 | 0 | 0 |

> overlay 巡检内部允许的 electron 辅助进程不计入业务残留（见 §3.4）；上表为全系统业务进程口径，五类均为 0。

### 1.1 基线 27 项状态

原 B-3 基线 27 项在本轮环境全部复跑通过（含 `test:pipeline:e2e` 可选项，exit=0，未记 pending）。逐项退出码与时长见 `docs/round9/logs/c-4-regression-<suffix>.log`。

### 1.2 本轮 live 7 项状态

| npm 脚本 | 测试资产 | 结果 | 证据 |
|---|---|---:|---|
| `test:live:contract` | `tools/live/contract.test.ts` | 7/7 pass | `c-4-regression-live-contract.log` |
| `test:live:python` | `tools/live/python.test.ts`（包装 C-1） | 5 用例 / C-1 39 断言全过 | `c-4-python-evidence.json` |
| `test:live:daemon` | `tools/live/daemon.test.ts` | 8/8 pass | `c-4-regression-live-daemon.log` |
| `test:live:overlay-store` | `tools/live/overlay-store.test.ts` | 7/7 pass | `c-4-regression-live-overlay-store.log` |
| `test:live:electron` | `tools/live/electron-overlay-check.js` | 34/34 pass | `c-4-overlay-check.json` |
| `test:live:shots` | `tools/live/electron-live-shots.js` | 5/5 模式，consoleErrors 全 0 | `c-4-live-shots-sidecar.json` + 5 张 PNG |
| `test:live:plug` | `tools/live/live-plug-test.mjs` | PASS（导航 8→7→8，清单 mismatch 0） | `c-4-live-plug-evidence.json` |

---

## 2. 指纹 run-delta（`docs/round9/logs/c-4-fingerprint-delta.json`）

基线清单：`docs/round9/logs/baseline-before.json`（55 项受保护文件）。指纹字段 `sha256 + size + mtime_ticks`，mtime_ticks 走捆绑 Python 桥（`st_mtime_ns // 100 + 621355968000000000`，与基线同口径；Node `mtimeNs` 向上取整会产生几十 ticks 纯换算漂移，故不采用）。

| 口径 | 数值 |
|---|---:|
| 基线受保护文件总数 | 55 |
| 跑后未变 | 54 |
| 非允许差异（deltas） | **0** |
| 允许补丁（单列，不计数据指纹） | 1：`src/features/live/service.py`（C-1 最小补丁） |
| 数据指纹一致 | `true` |

- 比对脚本：`tools/live/fingerprint-delta.mjs`；复现：`node tools/live/fingerprint-delta.mjs`。
- 结论：学习库 `subtitle_learned_kb.json`、`data/live_config.json`、`data/pipeline_state.json`、`data/config.json` 及引擎冻结源码，sha256 / size / mtime_ticks 与基线逐位一致；唯一变化为已单列的 `service.py` 补丁。

---

## 3. 套件证据明细

### 3.1 Python 守护端（`test:live:python`）

包装 C-1 自检 `tools/live/live-python-selfcheck.py`（39 项机器可读断言），另起 TS 侧独立复核。

- 全链：fixture WAV 走完 `started → interim + final → stop drain → stopped`；`runningAfterStop=false`。
- 负例回滚：缺失 WAV → `wav-not-found`、非法采样率 WAV → 非 running；start 失败后 status 非 running。
- config 热更新：白名单键生效、其余键拒绝；config.get 回读一致。
- `switchSource`：wav→wav 事件、mic 可接受口径。
- 收口：`live.quit` 干净退出 code=0；stdin EOF 亦 3s 内退出。
- **fake ASR 0 socket**：netguard 经 `sitecustomize.py` 注入，包装 `connect / create_connection / getaddrinfo / gethostbyname`；TS 侧独立探针记录尝试行数 **0**（`netguard=0`）。
- 临时数据根：跑前跑后受保护文件指纹一致，临时根外无新增受保护状态。
- 证据：`c-4-python-evidence.json`（`cases=5`，`c1.checkCount=39`，`netguardProbe.attempts=0`，`fingerprint.same=true`）。
- 复现：`node --import tsx --test tools/live/python.test.ts`（Python 解释器绝对路径，见 harness `PYTHON_EXE`）。

### 3.2 契约（`test:live:contract`，7/7）

- schema `JSON.parse` 成功；冻结 **7 op**（`live.start / live.stop / live.status / live.config.get / live.config.set / live.switchSource / live.quit`）与 **7 事件 kind**（`started / cues / error / drop / config / source_switched / stopped`）枚举逐字对齐；Cue 10 字段（`seq/main/sub/backend/degraded/fallback_from/interim/t0_ms/duration_ms/created`）required 齐全，TS `LiveCue` 与 schema 逐字对齐。
- **35 业务通道**：`IPC_CHANNELS` / `FEATURE_IPC_CHANNELS` / `PRELOAD_INVOKE_CHANNELS` / `IPC_CHANNEL_LIST` 四处清单一致、无重复。
- `live:state / live:cues / live:log` 为独立事件平面，**不在** `IpcEventContract`，不计业务通道。
- `overlay:show / hide / set-click-through / set-font-size / move-to-bottom` + `overlay:state` 属悬浮窗独立窗口平面，**不计**业务通道。

### 3.3 TS 守护客户端（`test:live:daemon`，8/8）

用 `%TEMP%` 内**假 daemon `.py` 桩**（真实 spawn 子进程 stdio，不 mock 被测逻辑）：

1. requestId 关联：并发两命令各按 requestId 命中正确 op 响应。
2. seq 水位去重：乱序旧帧 seq 3 丢弃，仅放行 5 / 6。
3. 崩溃重启预算：干净退出 code=0 不重启；配置性失败 code=2 / code=3 不重启、透传错误码；崩溃 code=1 计次，达 `LIVE_RESTART_LIMIT=3` 上限如实降级 `failed`，不再自动重启。
4. quit → `LIVE_QUIT_GRACE_MS=1500` 宽限 → `killProcessTree`；计时复核 kill 晚于 quit 宽限。
5. **spawn argv 白名单**：产品 argv 永不含 `--fake-asr / --fixture-wav / --allow-prod-config`；测试隔离旗标只能经显式 `testIsolation` 注入，白名单闸门拒绝其它来源。

### 3.4 悬浮窗状态存储（`test:live:overlay-store`，7/7）

headless 直引 `LiveOverlayManager`（electron 命名导入在非 Electron 下解析为 undefined 不抛错）：

- 派生：`sub = max(12, main−7)`、`history = max(12, sub−6)`；main 钳 14–72。
- ±2 步进：32 → 34 → 32；下探钳 14、上探钳 72，sub 同步派生。
- 穿透状态持久化：写入 → 落盘 → 新实例恢复。
- bounds 持久化 / 恢复：新实例读回 x/y/w/h；字号变化保留 x/y/w。
- 损坏状态文件回退默认值（不抛崩）。
- `VT_OVERLAY_STATE_FILE` 环境变量覆盖生效。
- 原子写：落盘后无 `.tmp` 残留、文件可解析；并发多写不产生半文件。

### 3.5 悬浮窗 Electron 巡检（`test:live:electron`，34/34，证据 `c-4-overlay-check.json`）

以 C-2 `tools/live/overlay-selfcheck.js` 为基座增量补强，未另起一套。60s hold、61 个 bounds 采样逐位不变。

| 分组 | 关键断言（证据） |
|---|---|
| 窗口静态选项 | transparent / frame=false / focusable=false / skipTaskbar / hasShadow=false / alwaysOnTop / showInactive |
| 透明硬证据 | 四角像素 alpha 采样 `tl/tr/bl/br = 0`，`transparentCorners=4`（Electron 33 无 `isTransparent()` getter，见 §5） |
| 焦点不变式 | show 前后主窗 `isFocused()` 不变；hide 前后同样不变（`focus-not-stolen-on-show/hide`） |
| 穿透 | spy 记账 `setIgnoreMouseEvents` 调用序列 `[{true,forward:false},{false,forward:false},{false,forward:false}]`（Electron 33 无 `isIgnoreMouseEvents()` getter，见 §5） |
| 字号轨迹 | sub 派生公式、上探钳 72、下探钳 14 均通过 |
| 回底部坐标 | bounds 与公式一致：workArea `1600×1000`，margin 40，宽 `min(1600×0.8=1280, 1560)=1280`，水平居中 x=160，y=881；实测 x=160/y=881/w=1280/h=79，与 expected 吻合 |
| 60s 稳定 | `bounds-stable-hold`：holdMs=60000，samples=61，首末 bounds 逐位一致 |
| 重启持久化 | 双 Electron 相位：phase1 改字号/落盘 → 退出；phase2 同临时状态文件拉起，字号恢复 26、bounds 状态与窗口 bounds 均恢复 |
| 残留 | 业务进程 `python/pythonw/ffmpeg/mpv=0`，`rogue=[]`；electron 6 个为本巡检辅助进程，白名单口径 |

### 3.6 截图（`test:live:shots`，5/5，`c-4-live-shots-sidecar.json`）

窗口 1360×900 CSS、显式 `deviceScaleFactor:2`；主窗截图 2720×1800。每张附 sidecar（尺寸 / 字节 / SHA256 / consoleErrors / 观测状态 / 覆盖口径）。

| 模式 | 文件 | 尺寸 | 字节 | 覆盖口径 | consoleErrors |
|---|---|---:|---:|---|---:|
| running（live 页运行中） | `c-4-live-running.png` | 2720×1800 | 123968 | fixture-injected | 0 |
| overlay-cue（悬浮窗含字幕） | `c-4-overlay-cue.png` | 3072×198（条状窗，随 bounds） | 44583 | fixture-injected | 0 |
| clickthrough（穿透开启态） | `c-4-overlay-clickthrough.png` | 3072×198（条状窗，随 bounds） | 47424 | fixture-injected | 0 |
| empty（健康 idle 空态） | `c-4-live-empty.png` | 2720×1800 | 217227 | hard | 0 |
| failed（asr-unavailable 失败态） | `c-4-live-failed.png` | 2720×1800 | 111710 | hard | 0 |

返修三图 SHA256（两两互异；完整值见各模式 sidecar `sha256` 字段）：

| 模式 | SHA256 |
|---|---|
| empty | `863AB40D2EE835285A61F48EC2BF5334733A9234F7099B18CB43540895982777` |
| failed | `6C8CEC021C8704787DF814DB159B5059CF2FE3E95B8F7296F0CBE6589DC3C79D` |
| clickthrough | `1967D1F3F32A6159E50A6FC1A07862FB49519C9884FCFD936E1387FE872DD50F` |

- **empty（健康 idle）**：临时目录内的 **Python 桩 daemon**（纯 stdlib，走真实 stdio JSON 行协议，不导入引擎、不起 socket）经真实 supervisor 链路应答 `live.status` 健康快照（`running=false`、零字幕）；页面渲染「采集与识别 / 运行状态（已停止）/ 字幕流（暂无字幕）」正常空态，无失败面板。桩仅替代 daemon 子进程，被测的是真实 supervisor 转发链与页面状态机分支。
- **failed（asr-unavailable）**：同一桩 daemon 对 `live.status` 回真实失败信封 `error.code = asr-unavailable`（message `本机未安装实时引擎 → asr_unavailable`）；页面经 `errorCopy` 呈现「本机未安装实时引擎（ASR 不可用）」，**不是** daemon-down / 内部错误，也未拿 daemon 起不来当失败态。信封原始码与文案记入 sidecar `observed.envelope`。
- **clickthrough**：穿透状态位经 preload `getState()` 回读（`overlayState.clickThrough = true`）；悬浮窗带夹具字幕 + 右上角「穿透中 · 滚轮与拖动不可用」角标，可自证穿透开启；字幕为夹具数据并带 `FIXTURE · 非真实 ASR` 标注。
- 诚实红线：running / overlay-cue / clickthrough 的字幕为**夹具测试数据**，经真实 `main→overlay` 的 `live:cues` 广播通道下发、由页面真实 `render()` 渲染；页面 / 悬浮窗内均带 `FIXTURE · 非真实 ASR` 标注。本机无实时引擎、禁联网，**不冒充真实转写**。
- overlay 为独立条状窗，截图尺寸随其 bounds，不是主窗 2720×1800；2720×1800 口径适用于主窗三张（running / empty / failed）。

> **旧图作废说明**：返修前的 `c-4-live-empty.png`、`c-4-live-failed.png`（同为 105513B，SHA256 前缀 `51CBEFB52BDA…`，均误拍成 daemon-down「内部错误」面板，两图字节完全相同）与 `c-4-overlay-clickthrough.png`（4287B，2560×262 空黑圆角条，无字幕无穿透标识）已被本轮新图覆盖，**一律作废**，不得再作为 C-4 证据引用。

### 3.7 整目录拔插（`test:live:plug`，`c-4-live-plug-evidence.json`）

三相位（baseline / without-live / restored），临时副本 + node_modules junction + `renameSync`（未用 `fs.cpSync`，规避 Node 22 Windows 0xC0000005）。

| 相位 | 构建模块数 | 导航数 | #page-live | consoleErrors |
|---|---:|---:|---|---:|
| baseline（在位） | 238 | 8 | present | 0 |
| without-live（移出） | 225 | 7 | absent | 0 |
| restored（恢复） | 238 | 8 | present | 0 |

- 源码清单（live 目录 13 文件）恢复前后 sha256/size 比对：**mismatch=0**。
- 构建产物稳定性：稳定文件 `main/index.js`、`preload/index.js`、`overlay.html` 三相位**逐位一致**（`stableChanged=0`）。renderer 共享 chunk 内嵌积木注册表，移出积木触发重编译 + 内容哈希重命名（`assetContentChanged=24`，体积不变、字节微变），按证据项记录、**不判红**（口径同 `tools/pipeline/pipeline-plug-test.mjs`，后者亦只比对源码清单、不比对 out/ 字节）。

> 导航实测为 8（首页/视频处理/视频库/字幕处理/字幕编辑/流水线/实时字幕/设置），移出 live 后为 7。任务书预估的 6/7 为旧基数，实际以注册表动态清单为准。

---

## 4. 缺陷与外科修补（单列，未做顺手重构）

### 4.1 产品源码修补：`src/main/services/live-overlay.ts`（唯一产品语义改动）

- **缺陷**：`LiveOverlayDeps.stateFilePath` 字段已声明，但 `resolveStateFilePath()` 从未消费它——是死注入点；测试无法经依赖注入指定状态文件路径，只能走环境变量。
- **修补**（外科手术式，仅解析优先级）：`resolveStateFilePath()` 改为 ① 显式 `deps.stateFilePath` 优先 → ② `VT_OVERLAY_STATE_FILE` 环境变量 → ③ 数据根 / userData 解析。
- **生产影响**：生产 `index.ts` 未传 `stateFilePath`，落点与修补前完全一致，无生产语义变化。
- typecheck 0/0；`test:live:overlay-store` 用例 6 覆盖环境变量口径，新增注入优先级由巡检与单测共同佐证。

修补前（要点）：

```ts
private resolveStateFilePath(): string {
  const override = (process.env[OVERLAY_STATE_FILE_ENV] || '').trim()
  if (override) return override
  // ... 数据根 / userData；this.deps.stateFilePath 未被读取
}
```

修补后（要点）：

```ts
private resolveStateFilePath(): string {
  if (this.deps.stateFilePath) return this.deps.stateFilePath
  const override = (process.env[OVERLAY_STATE_FILE_ENV] || '').trim()
  if (override) return override
  // ... 数据根 / userData 解析保持不变
}
```

### 4.2 测试资产调整（非产品语义）

1. `tools/live/live-python-selfcheck.py`：零写入文件清单原先 walk 整个 `data/`，把共享瞬态 scratch 子树 `data/tmp/`（校准 / 提取中间产物、`__pycache__`）纳入比对；该目录与其它手动会话共享，并发写入会造成误红。已将 `tmp` / `__pycache__` / `*.pyc` 排除出零写入文件清单；受保护状态仍由 55 项基线指纹逐位兜底。
2. `tools/home/home-contract.test.ts`：导航清单硬编码 7 项，live（order 47）加入后应为 8。已把在位清单 / 拔插回落清单同步为含 `live` 的 8 / 7 项；注册表本身是动态派生，未改产品逻辑。

### 4.3 渲染层 live 命令桥接适配：`src/renderer/src/features/live/live-api.ts`（返修轮唯一产品源码改动）

- **缺陷**：preload 按 A.9 将 live 业务命令嵌套在 `window.api.live.liveCommand`（`env.d.ts` 亦类型化为 `api.live: LiveApi`），而 `createLiveApi` 按扁平 `candidate.liveCommand` 解析。运行时实测 `typeof window.api.liveCommand === 'undefined'`、`typeof window.api.live.liveCommand === 'function'`，导致 `live:command` 通道在渲染层永远落到 `commandUnavailable` 内部错误信封；这正是返修前 empty / failed 两图都拍成「内部错误」、且与 daemon 是否可达无关的根因。
- **修补**（外科适配，仅解析取值）：`createLiveApi` 内解析 `liveCommand` 时优先扁平直挂，回退 `candidate.live.liveCommand`；两者都缺失才如实返回不可用信封。未改命令载荷、错误映射、ASR / 分段 / 校准 / 采集 / 悬浮窗任何语义。
- **生产影响**：生产 preload 本就只提供嵌套形状，修补前后调用的都是同一个 `live:command` invoke 通道；扁平形状为兼容回退，生产路径落点与设计意图一致。
- **证据**：`test:live:shots` 5/5，consoleErrors 全 0；`typecheck:node` / `typecheck:web` 随 build 绿灯。按交接门禁，本轮未重跑 `test:live:plug` / `test:live:regression` / `test:live:electron`（避免与收尾门禁抢 `out\` 与 Electron 单实例）。
- **测试资产**：`tools/live/electron-live-shots.js` 新增 empty / failed 两模式的 Python 桩 daemon（`%TEMP%` 内生成，纯 stdlib stdio 行协议，不导入引擎、不起 socket），分别驱动健康 idle 与 `asr-unavailable` 分支；clickthrough 增补穿透角标与状态回读。桩不落盘进仓库、不写生产 `data\`。

---

## 5. 未覆盖清单（不可验证原因 + 替代证据链）

| # | 未覆盖 / 降级项 | 为什么本环境不可验证 | 替代证据链 |
|---|---|---|---|
| 1 | 真实 ASR 实时转写（语音 → 字幕） | 本机无实时语音引擎、禁联网、无可用 ASR 端点与密钥；不允许装包 | running / overlay-cue 字幕经真实 `live:cues` 通道 + 页面真实 `render()` 渲染，标注 fixture；Python 端全链（started/interim/final/stop drain）由 C-1 39 断言在 fixture WAV 上硬验证；真实引擎链路留待有引擎环境复测 |
| 2 | ~~`asr-unavailable` 面板分支的专用文案~~（本轮返修已覆盖，hard） | 本机仍无真实 ASR 引擎；该分支由桩 daemon 回 `asr-unavailable` 信封驱动，真实引擎返回该码的链路仍留待有引擎环境复测 | failed 截图 hard：页面呈现「实时字幕服务不可用 / 本机未安装实时引擎（ASR 不可用）/ 重试连接」，sidecar `observed.envelope.code = asr-unavailable`，consoleErrors=0；桩仅替代 daemon 子进程，supervisor 转发与 `errorCopy` 分支为真实产品链路 |
| 3 | ~~健康 daemon + 零字幕的纯空态~~（本轮返修已覆盖，hard） | 本机无真实引擎，健康 idle 由桩 daemon 应答真实 `live.status` 快照驱动，非真实引擎常驻 | empty 截图 hard：「已停止 / 暂无字幕」空态，采集与识别、运行状态、字幕流、日志面板在位，盒模型未塌陷，consoleErrors=0；真实引擎常驻后的 idle 表现留待有引擎环境复测 |
| 4 | 窗口 `transparent` 运行时回读 | Electron 33 无 `isTransparent()` getter | 静态窗口选项断言 + 四角像素 alpha 采样（均为 0，4/4 透明角）硬证据 |
| 5 | 穿透状态运行时回读 | Electron 33 无 `isIgnoreMouseEvents()` getter | spy 记账 `setIgnoreMouseEvents(flag,{forward:false})` 调用序列；主进程记账并随 `overlay:state` 广播（preload 缓存可回读状态位） |
| 6 | 真实滚轮事件 ±2 调字号 | 本机 Electron 33.4.11 / CDP 构建 `Input.dispatchWheelEvent` 不可用（C-2 已 skipped 同一项） | 字号步进 / 钳制 / sub 派生经 preload `setFontSize(±2)` 同一下发路径硬验证；真实 wheel → handler 映射标 indirect |
| 7 | 置顶层级 `screen-saver` 运行时回读 | 本机 Windows `getAlwaysOnTopLevel()` 回读 `null` | `setAlwaysOnTop(true,'screen-saver')` 静态源码断言 + alwaysOnTop 选项回读佐证 |
| 8 | overlay 条状窗 2720×1800 截图 | 悬浮窗是独立条状窗，尺寸随 bounds，非主窗尺寸 | 主窗三张 2720×1800；条状窗 sidecar 记录实际像素尺寸与 bounds |
| 9 | renderer 共享 chunk 字节级稳定 | 共享 chunk 内嵌积木注册表，积木增删即重编译 + 内容哈希重命名，文件名与字节无法逐位比对 | 稳定文件（main/preload/overlay.html）逐位一致；共享 chunk 体积对照 + 模块数 238/225/238 佐证；字节级 stable 标不可达 |

---

## 6. 产物绝对路径清单

### 6.1 测试资产（`D:\Agent Work\软件开发\视频工具箱-TypeScript\tools\live\`）

- `python.test.ts` — Python 守护端包装 + netguard + 指纹复核（5 用例）
- `daemon.test.ts` — TS 守护客户端桩测（8 用例）
- `overlay-store.test.ts` — 悬浮窗状态存储单测（7 用例）
- `contract.test.ts` — 通道 / schema 契约（7 用例）
- `electron-overlay-check.js` — 悬浮窗 Electron 增量巡检（34 断言）
- `electron-live-shots.js` — 五模式截图 + sidecar
- `electron-live-plug-check.js` — 拔插相位巡检器
- `live-plug-test.mjs` — 三相位拔插
- `run-c4-regression.mjs` — Round9 回归器
- `fingerprint-delta.mjs` — 收尾指纹 run-delta
- `lib\harness.mjs` — 共享夹具（Python 桥 / netguard / 指纹 / daemon 客户端 / fixture WAV）
- 既有资产（未重写）：`live-python-selfcheck.py`（C-1，39 断言）、`overlay-selfcheck.js`（C-2 基座）

### 6.2 证据（`D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round9\logs\`）

- `c-4-regression-summary.json` — 回归总表（34/34）
- `c-4-regression-<suffix>.log` — 34 项单项日志
- `c-4-python-evidence.json` — Python 端 + netguard + 指纹
- `c-4-overlay-check.json` — 悬浮窗 34 断言明细
- `c-4-live-shots-sidecar.json` + `c-4-live-shots-<mode>.json` — 截图汇总与分模式 sidecar
- `c-4-live-plug-evidence.json` — 拔插三相位证据
- `c-4-fingerprint-delta.json` — 指纹 run-delta
- `baseline-before.json` — 开工基线指纹（55 项）

### 6.3 截图（`D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round9\shots\`）

- `c-4-live-running.png`、`c-4-overlay-cue.png`、`c-4-overlay-clickthrough.png`、`c-4-live-empty.png`、`c-4-live-failed.png`

### 6.4 package.json 注册脚本

`test:live:contract` / `test:live:python` / `test:live:daemon` / `test:live:overlay-store` / `test:live:electron` / `test:live:shots` / `test:live:plug` / `test:live:regression` / `test:live:fingerprint`。

---

## 7. 附：冻结常量复核

- 字号：main 默认 32、sub 默认 25；main 钳 14–72；`sub = max(12, main−7)`；步进 ±2；`history = max(12, sub−6)`。
- 布局：margin 40；宽 `min(屏宽×0.8（比例钳 0.3–1）, 屏宽−40)`；光标所在 display workArea 底部水平居中。
- 守护：`LIVE_RESTART_LIMIT=3`；`LIVE_QUIT_GRACE_MS=1500`。
- 通道：业务 invoke 仅 `live:command`；独立平面 `live:state / live:cues / live:log`；悬浮窗平面 `overlay:show/hide/set-click-through/set-font-size/move-to-bottom` + `overlay:state`。
- 产品 argv 禁带旗标：`--fake-asr`、`--fixture-wav`、`--allow-prod-config`；仅显式 `testIsolation` 注入。
