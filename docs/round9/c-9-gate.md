# Round9 · I7 门禁亲跑（C-9 权威轮）

> 位置：本文件是 I7 五个工作包交付后的**最终门禁证据**，供 round9 总报告引用。
> 口径：真实学习库与受保护文件一律「跑前→跑后」比对；每项另有窗口级 KB 指纹（本轮新增），
> 用于在共享工作树上把写入归因到具体项。命令一律 `npm run test:live:regression`（串行）。
>
> **2026-11-30 20:31 后续**：`kb-sync-isolation.patch` 已落地（clean apply），`test:ui` 直跑 **PASS / exit 0**，真实 KB `a4323694…` 前后不变；runner 已将 `test:ui` 从 `gap`+skip 改为 `electron-pinned`，**R-13 关闭**。另用真实 `_atomic_write` 在临时 `VT_DATA_ROOT` 验证：W4 的 KB 落到临时数据根，`VT_NO_SYNC=1` 时零写入。下文 32/1/1 是补丁前历史轮次数字，保留不改。证据见 `recovery/patch-kb-sync-isolation-20261130_203130/landing-report.md`。

## 1. 一句话结论

34 项全量：**32 pass / 1 红（editor:electron，单跑即绿，判满载抖动）/ 1 skip（test:ui，隔离缺口，需补丁）**；
真实学习库 **0 写入**（`fd2b57e1…` 前后一致，`kbWriteWindows` 为空），55 个受保护文件 **0 新增漂移**。
无一份被伪造的绿：唯一红项与唯一 skip 都带可复核的理由与证据文件。

## 2. 数字表

### 2.1 全量回归（三轮对照）

| 轮次 | 日志 | pass | 红 | skip | 红项与处置 |
|---|---|---|---|---|---|
| c-7 | `logs/c-7-final-regression.log` | 31 | 2 | 1 | `test:transparent`（屏幕差分抖动，单跑 `problems: []`）、`test:live:python`（撞上未登记的 `_doc.py`/`ko.py` 漂移） |
| c-8 | `logs/c-8-authoritative-regression.log`（首版被 `snapshotProtected` 未 import 打断，随后重跑） | 31 | 2 | 1 | `test:media:python`（KB-SHA 断言撞上**外部并发会话**写入窗口）、`test:live:python`（撞上 `endfield.py` 外部漂移）——详见 `kb-write-incident.md` §11 |
| **c-9** | `logs/c-8-authoritative-regression.log`（同名覆盖，末行汇总为 c-9） | **32** | **1** | **1** | `test:editor:electron` 的 `2-shift-split`（`start 0→0 Δ0`）：单跑 `{"dStart":100,"dEnd":100,"afterSplit":4}` pass，判满载抖动 |
| 合计去重 | — | — | — | — | **除 `test:ui`（skip）外，33 项在某一轮 in-runner 跑里都拿到过 pass** |

### 2.2 守卫

| 守卫 | 结果 | 证据 |
|---|---|---|
| 真实学习库 before→after | `changed=false`，`fd2b57e1b17a679b…` / 2224530 全程不变 | `summary.kbGuard`、`logs/c-4-kb-guard.json` |
| 逐项 KB 写入窗口 | `kbWriteWindows = []`（0 项窗口内被写） | `summary.kbWriteWindows` |
| 55 个受保护文件 vs 开工基线 | `deltas = 0`；`documentedDrift = 4`；`allowedPatch = 1`；`mtimeOnly = 0` | `summary.protectedGuard` |
| 残留进程 | `electron 0 / python 0 / pythonw 0 / ffmpeg 0 / mpv 0` | 同上 |

已登记漂移 4 条（均单列、不静默）：`subtitle_learned_kb.json`、`src/calib_core/_doc.py`、`src/calib_core/data/ko.py`（事故 a 类）；`src/calib_core/data/endfield.py`（外部并发会话 b 类）。
允许补丁 1 条：`src/features/live/service.py`（except 扩接 `AttributeError`）。

### 2.3 构建 / 通道 / 覆盖

| 项 | 数值 |
|---|---|
| typecheck | 0 error |
| build 模块数 | main **51** / preload **6** / renderer **181**（与 C-2 落盘时一致，未被后续修补改变） |
| 业务通道 | **35** = 旧 34 + `live:command`；四处清单一致（IPC_CHANNELS 35 / FEATURE 19 / PRELOAD 35 / LIST 35），`test:ipc` 12/12 |
| overlay | `overlay-selfcheck` 37 pass / 0 fail / 1 skipped；60s 内 61 次采样 bounds 不变；`electron-overlay-check` 34/34（含重启持久化） |
| features/live | 13 文件 1295 行，`page.tsx` **131 行**；app 层 0 改动（`import.meta.glob` 自动发现） |
| 拔插 | 导航 **8→7→8**（含「设置」；不含则 7→6→7，与任务书 6→7 同源差异） |
| Python 自检 | `_live_cli` 39 断言全过；`test:live:python` 5/5；daemon/overlay-store/contract 各套绿 |

### 2.4 截图（`docs/round9/shots/`，均已目检）

| 文件 | 尺寸 | 字节 |
|---|---|---|
| `c-4-live-running.png` | 2720×1800 | 124075 |
| `c-4-live-empty.png` | 2720×1800 | 217227 |
| `c-4-live-failed.png` | 2720×1800 | 111710 |
| `c-4-overlay-cue.png` | 3072×198 | 55629 |
| `c-4-overlay-clickthrough.png` | 3072×198 | 59272 |

empty / failed / clickthrough 三图 SHA 两两不同（此前 empty 与 failed 曾字节相同，根因是产品接线缺陷，已修，见 §4 R-10）。

## 3. 唯一红项与抖动归因

- **`test:editor:electron` · `2-shift-split`**：断言「平移量 start/end 均应 Δ100 帧」，实测 Δ0 且 `afterShift` 未变（3→3），即快捷键在那一轮没落到目标控件。同轮其余 12 项（含 `7-live-controls` 的 `pauseDrift 0`、`speed ratio 1.83`、`10-residual` timeouts 0）全 pass，`console-errors pass`。
  单跑同一脚本：`{"before":3,"afterShift":3,"dStart":100,"dEnd":100,"afterSplit":4}` **pass**。
  判：满载串行下的输入焦点/时序抖动（该脚本用真实键盘事件驱动），非代码回归；该脚本在 c-7、c-8 两轮 in-runner 均为 pass。
- **`test:transparent`**：c-7 红（2013 像素差分），单跑 `problems: []`；c-8、c-9 两轮 in-runner 均 pass。判：屏幕 BitBlt 差分对并发负载敏感。
- 两项都保留为**实测事实**写进报告，不做"已知抖动"式的静默豁免，也不放宽断言。

## 4. 偏差清单（累计）

| 编号 | 偏差 | 处置 |
|---|---|---|
| R-1 | 任务书称「`stopped` 事件源码无」 | 源码实有，按源码实现，ADR 记载 |
| R-2 | history 连接符 | 实测 `"  ·  "`（两空格 + 中点 + 两空格） |
| R-6 | history 取最近 2 条时是否含最新终版 | 取最近 2 条**并排除最新终版** |
| R-7 | Qt 是否持久化窗口 x/y | 不持久化；TS 侧对齐 |
| R-8 | `start.params.wav` | 冻结为便利形（schema 允许，daemon 校验存在性） |
| R-9 | `setIgnoreMouseEvents` 第二参数 | 任务书写 `forward:true`，实现取 `{forward:false}`（与 Qt 穿透后不吃滚轮一致），ADR D-3 记载 |
| R-10 | preload 命令位置 | 冻结附录 A.9 是**嵌套** `api.live.liveCommand`，`live-api.ts` 按扁平读 → 页面命令从未到达主进程（两张截图字节相同的真因）；已外科适配「优先扁平、回退嵌套」 |
| R-11 | `service.py` VAD 属性名 | 属性 `min_rms` ≠ 配置键 `vad_min_rms`，整帧崩；except 扩接 `AttributeError`（唯一产品源码补丁） |
| R-12 | 拔插基线 | 任务书 7→6→7 的差 1 来自「设置」页，实测 8→7→8 |
| R-13 | `test:ui` 覆盖 | W4 整文件合并 `_atomic_write` 钉死 `APP_DIR`，tools 侧 env 无法重定向 → 显式 skip（理由与历史写进 `summary.skipped`），恢复需 `kb-sync-isolation.patch` 落地 |
| R-14 | `endfield.py` / `_doc.py` / `ko.py` / KB 基线字节 | 不可恢复且恢复会毁掉他人在跑的工作 → 登记为已文档化漂移，不还原 |
| R-15 | 全量守卫的固有局限 | 共享工作树上他人并发写会污染整轮 before/after；已加逐项窗口指纹归因，并把「外部写入」与「本轮写入」分开取证 |

## 5. 未覆盖 / 本机不可验证

1. 真实 ASR 转写、真实 loopback / mic 采集端到端（`tools/live_engine` 不存在、外网禁用）——fixture / fake-asr 覆盖协议与链路，不覆盖识别质量。
2. `test:ui` 的 UI 冒烟（见 R-13）。
3. W4 同步整文件合并通道的隔离（`kb-sync-isolation.patch` 未落地，**待批**）。
4. `sync_calib_to_github`（需 token、仅手动触发，CI 不触达）。
5. 真实双显示器 / 多 DPI 下的 overlay 位置（本机 1360×900 CSS × DPR2）。

## 6. 交付物路径

**维度文档**（`D:\Agent Work\软件开发\视频工具箱-TypeScript\`）
- `docs\round9\live-inventory.md`（77 条：页面 L34 / 悬浮窗 O20 / 服务 S16 / 事件 E7；可验证 55 / 需真机 15 / 不可 7）
- `docs\round9\live-adr.md`（D-1…D-7 + 附录 A.1–A.10 TS 接口冻结，含 R-9）
- `contracts\live-service.schema.json`（draft 2020-12，54 个 `$defs`，7 op / 7 事件 kind / 12 config 段 / 10 错误码 / 22 examples，Node+Python 双解析通过）
- `docs\round9\c-0-report.md` … `c-4-report.md`、`env-harness-probe.md`
- `docs\round9\kb-write-incident.md`（含 §11 外部并发写入）、`logs\kb-incident-repro.json`
- `docs\round9\patches\kb-sync-isolation.patch`（5774B，**未落地**）
- `docs\round9\kb-snapshots\subtitle_learned_kb.090459b0.json`（安全快照，与真库当时的字节一致）
- **本文件** `docs\round9\c-9-gate.md`

**Python**（`D:\Agent Work\软件开发\视频工具箱\`）
- 新增 `src\features\_live_daemon.py`、`src\features\_live_cli.py`
- 补丁 `src\features\live\service.py`

**TS 产品**
- `src\main\services\live-daemon.ts`(1231)、`src\main\services\live-overlay.ts`(438)、`src\main\ipc\features\live.ts`(46)、`src\shared\live-contract.ts`(64)
- `src\renderer\overlay.html`、`src\renderer\src\overlay\{main,composition}.ts`、`overlay.css`
- `src\renderer\src\features\live\`（13 文件 1295 行）

**测试/证据**
- `tools\live\{python,daemon,overlay-store,contract}.test.ts`、`overlay-selfcheck.js`、`electron-overlay-check.js`、`electron-live-shots.js`、`electron-live-plug-check.js`、`live-plug-test.mjs`
- `tools\live\run-c4-regression.mjs`（34 项 + 55 文件守卫 + 逐项 KB 归因）、`tools\live\lib\harness.mjs`、`tools\live\live-python-selfcheck.py`
- 证据日志 `docs\round9\logs\`（`baseline-before.json`、`c-4-regression-summary.json`、`c-4-kb-guard.json`、`c-4-overlay-check.json`、`c-4-live-plug-evidence.json`、`c-8-authoritative-regression.log` 等）

## 7. 复现

```powershell
cd "D:\Agent Work\软件开发\视频工具箱-TypeScript"
npm run test:syntax          # 第一道门禁
npm run test:live:regression # 34 项串行 + 55 文件守卫 + 逐项 KB 归因
```

放行硬条件：`summary.red == 0 && summary.kbGuard.changed == false && summary.protectedGuard.ok`。
在共享工作树上跑时，先确认无外部会话在写 `视频工具箱`（判据见 `kb-write-incident.md` §11），否则 `kbGuard` 会把他人写入记成自己的红灯。
