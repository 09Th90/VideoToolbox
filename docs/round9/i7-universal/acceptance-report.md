# I7 普适性补齐验收报告

- 日期：2026-11-30（Asia/Shanghai）
- 工程：`D:\Agent Work\软件开发\视频工具箱`（Python）+ `D:\Agent Work\软件开发\视频工具箱-TypeScript`（Electron）
- 范围：③ I7 普适性补齐——复用既有 `features/live/`，补装、local-first、首跑 UX、净机 real-path、门禁与 KB 守卫
- 结论：**本机验收 PASS**；两个已知限制见 §8（无物理 loopback 设备、CPU 本地 ASR 冷启动/稳态延迟）

## 1. 结果摘要

- `backend.mode` 默认 `local`。本地链路完全离线可转写；`cloud`（百炼）仅在用户显式选择且配置 Key 时启用，失败自动回退本地并标 `degraded`。
- 补装链路真实跑通：`ensure_soundcard()` 在全新内嵌 Python 中安装 `soundcard 0.4.6`（71.1 s）；`ensure_crispasr()` 真实下载 CrispASR 0.8.55 + Index-Echo 2B（269.0 s），SHA256 与 sidecar 全部校验通过。
- 真实 ASR 跑通：`WavSource` 真实 WAV → `LiveService` → Index-Echo 本地引擎，产出原文 + 中文译文；产品 Python 14.7 s，全新内嵌 Python 15.0 s。
- TS 侧跑通：`live.deps.install` 经真实 daemon 返回 `backend=local-index-echo`，`deps_progress` 事件到达 renderer 日志；真实 WAV 经 TS→daemon→Index-Echo 产出 cue。
- 首跑 UX：新增「本地优先与组件」卡，含本地/云端模式切换、内录/Index-Echo 补装按钮、一键补齐、真实下载进度条与可操作错误；`asr-unavailable` 不再把整页打成失败态（可从卡片补装）。
- 服务补装后热切换：新增 `LiveService.reload_local()`，`live.deps.install` 成功后同一 daemon 实例改用 Index-Echo，无需重启。
- 门禁：`test:syntax`、live contract、daemon、python、electron、UI、shots、plug、fingerprint 均 PASS；KB `run-delta=0`。

## 2. 改动清单

### 2.1 Python（产品根）

| 文件 | 变更 | SHA256 / 字节 |
|---|---|---|
| `src/core/download/deps.py` | 新增 soundcard / CrispASR / Index-Echo 补装与状态；SHA256 + 分段 + 镜像；许可门禁 | `b68bfe32…` / 42,615 |
| `src/features/live/backends/local_faster_whisper.py` | 新增 faster-whisper 离线兜底后端 | `aab4f0d7…` / 4,517 |
| `src/features/live/config.py` | `backend.mode=local`、`local_model`、`local_model_dir`；hot key 校验 | `c8f70068…` / 14,031 |
| `src/features/live/router.py` | local-first；`set_mode`；`stats.mode` | `37a190e1…` / 8,371 |
| `src/features/live/service.py` | 本地后端选择、`deps_status()`、`reload_local()`、`backend.mode` 热更新；修复 WAV 自然结束 drain 竞态 | `170522c2…` / 19,428 |
| `src/features/_live_daemon.py` | 第 8 个 op `live.deps.install`；`deps_progress`；`status.deps`；补装后热切换 | `99e28cce…` / 36,709 |
| `.gitignore` | 忽略按需下载的 `tools/live_engine/`、`tools/live_model/`（2.54 GiB 不入库） | `9c14c572…` / 11,431 |

### 2.2 TypeScript / 契约 / UI

| 文件 | 变更 | SHA256 / 字节 |
|---|---|---|
| `contracts/live-service.schema.json` | 8 op / 8 event；`Status.deps`、`BackendConfig.mode/local_model*`、`RouterStats.mode`、`DepsStatus/DepsProgress` | `ff15f2ef…` / 39,065 |
| `src/shared/types.ts` | `LiveOp` + `LiveDeps*`、`LiveCommandAction`、`LiveOpResult`、`LiveLogEvent.progress` | `1b7047ae…` / 52,273 |
| `src/main/services/live-daemon.ts` | `parseAction` 接受 `live.deps.install`；`deps_progress` 事件归一化；补装 30 min 超时 | `9f79777f…` / 47,625 |
| `src/renderer/src/features/live/components/DepsCard.tsx` | 新增首跑依赖卡 | `f556b893…` / 6,792 |
| `src/renderer/src/features/live/use-live.ts` | `deps`/`depsProgress`/`installing`/`backendMode`；`installDeps`/`selectBackendMode`；`asr-unavailable` 非整页致命 | `cc2fe78f…` / 18,546 |
| `src/renderer/src/features/live/page.tsx` | 挂载 `DepsCard`，文案改本地优先 | `c7152475…` / 5,880 |
| `src/renderer/src/features/live/styles/live.css` | 依赖卡 / 模式切换 / 进度条样式 | `87af8ea9…` / 8,381 |
| `src/renderer/src/features/live/feature.json` | 8 op 描述；修复 purpose 超 120 字导致 live 导航消失 | `db5c507f…` / 1,319 |
| `tools/live/daemon.test.ts` | 新增 deps.install 测试（9 项） | `d083da6f…` / 13,478 |
| `tools/live/contract.test.ts` | 8 op / 8 event 断言 | `2e9782ea…` / 6,325 |
| `tools/live/lib/harness.mjs` | 允许 I7 多文件补丁（service/config/router + 前序 sync） | `4b625305…` / 19,031 |

## 3. 净机与补装实验

### 3.1 全新内嵌 Python

- 从 `tools/python` 复制运行时，排除 `Lib/site-packages`、`__pycache__`、`*.pyc`：50,807,092 B；`soundcard` / `numpy` 初始均不存在。
- `python -m ensurepip --upgrade` 成功：pip 25.0.1。
- `ensure_soundcard(python_exe=fresh)`：**True**，71.1 s；安装 `soundcard 0.4.6`、`numpy 2.5.5`、`cffi 2.1.1`、`pycparser 3.12`；`soundcard_status()` 返回 `ok=True, version=0.4.6`。
- 证据：`evidence/02-fresh-python-ensure-soundcard.log`

### 3.2 CrispASR 真实补装

- `ensure_crispasr()` 使用默认目标目录真实执行：
  - 运行时 zip：9,702,256 B，SHA256 `f3b9643b…`；
  - tower：702,951,040 B，SHA256 `c1d0d990…`；
  - decoder：2,012,012,256 B，SHA256 `4c18f70d…`；
  - 模型合计 2,714,963,296 B；含运行时 `package_bytes=2,724,665,552`（约 2.54 GiB）。
- 结果：**True**，269.0 s；`crispasr_status()`：`ok=True`、`verified=True`、`missing=[]`、`distribution_allowed=True`、许可 `CrispASR runtime: MIT; Index-Echo model: Apache-2.0`。
- 安装位置：
  - `tools/live_engine/crispasr/crispasr.exe`
  - `tools/live_model/index-echo/index-echo-2b-q8_0.gguf`
  - `tools/live_model/index-echo/index-echo-2b-decoder-q8_0.gguf`
- 证据：`evidence/01-ensure-crispasr-product.log`

### 3.3 补装成功率

| 组件 | 结果 | 耗时 | 证据 |
|---|---|---:|---|
| `capture`（soundcard） | 1/1 成功 | 71.1 s（fresh Python） | `02-fresh-python-ensure-soundcard.log` |
| `local_asr`（CrispASR + Index-Echo） | 1/1 成功 | 269.0 s | `01-ensure-crispasr-product.log` |
| 合计 | **2/2（100%）** | — | — |

> 本机本次 probe 命中 GitHub / HF 直连；`ghfast.top` 与 `hf-mirror.com` 作为失败回退保留（前序已实测可用）。若直连与镜像均失败，`ensure_crispasr` 返回可操作错误，`_op_deps_install` 再检查 faster-whisper 兜底；只有本地兜底也不可用时才抛 `asr-unavailable`。

## 4. 真实 real-path（WavSource → Index-Echo）

### 4.1 产品 Python，直接 `LiveService`

- 输入：`data/tmp/sample_zh_delay.wav`，16 kHz / mono / s16，71,321 帧，4.458 s。
- 输出：
  - `main`: `It is precisely because of the existence of absolute justice that we need absolute freedom.`
  - `sub`: `正是因为存在绝对正义，所以我们才需要绝对的自由。`
  - `backend`: `local-index-echo`，`degraded=false`
- 耗时：首跑 14.7 s（含引擎冷启动）；复跑暖机 10.8 s；`segments_produced=1`。
- 证据：`evidence/03-direct-wavsource-indexecho.log`（首跑 14.7 s）、`03b-direct-wavsource-indexecho-warm.log`（暖机 10.8 s）、`03-direct-wavsource-indexecho.json`（暖机复跑结果）

### 4.2 全新内嵌 Python，真实 `LiveService`

- 用 §3.1 的 fresh Python（仅有 stdlib + 新装 soundcard/numpy）运行同一 `WavSource`，仍选中 `local-index-echo`。
- 结果：**ok=true**，15.0 s，同样原文 + 译文；证明“净机运行时 + 补装 + 真实音源 + 真实本地 ASR”整链可用。
- 证据：`evidence/04-fresh-python-realpath.log`

### 4.3 稳态吞吐（诚实记录，不作为低延迟承诺）

- 输入：同一语音拼接 4 次，19.33 s（`%TEMP%\sample_zh_delay_x4.wav`）。
- 4 段 cue 到达时间：13.94 / 19.78 / 25.64 / 31.45 s；总耗时 31.5 s。
- 解读：冷启动约 10–14 s；稳定后约 5.85 s/段（段长约 5 s），**略慢于实时**，会有初始积压。CPU-only 机器上适合“准实时/可读字幕”，不适合严格低延迟直播；云端百炼仍是低延迟可选增强。
- 证据：`evidence/07-indexecho-throughput-x4.log` / `.json`

## 5. TS / daemon / 首跑 UX

- `live.deps.install` 经 TS `LiveDaemonService` 真实 daemon 调用：
  - `ok=true`、`component=all`、`backend=local-index-echo`；
  - `deps_progress` 两条（capture done / local_asr done）经 `onLog.progress` 到达；
  - 随后 `live.status`：`stats.local.name=local-index-echo`、`deps.local_backend=local-index-echo`。
  - 证据：`evidence/05-ts-daemon-deps-install.log`
- TS 真实链路：`live.start`（WAV）→ daemon → Index-Echo：
  - `startOk=true`、`cueCount=1`、`local=local-index-echo`、`segments=1`、无 error；
  - cue `main` 为上述英文、`sub` 为中文译文。
  - 证据：`evidence/06-ts-daemon-real-wav-asr.log`
- UI：
  - `DepsCard` 展示 `系统内录 / 本地 ASR / 云端百炼（可选）`，本地/云端分段开关；
  - 缺失时显示「补装内录」「补装 Index-Echo（约 2.54 GB）」「一键补齐缺失组件」；
  - `deps_progress` 驱动进度条与 `downloaded/total/percent` 文案；失败保留错误提示；
  - `asr-unavailable` 从 `FATAL_CODES` 移除，避免首跑用户点开始后整页失败而看不到补装入口。

## 6. 门禁与回归

| 命令 | 结果 | 关键证据 |
|---|---|---|
| `npm run test:syntax` | PASS，53 个 .js/.mjs，失败 0 | `08-test-syntax.log` |
| `npm run test:live:contract` | PASS 7/7 | `09-test-live-contract.log` |
| `npm run test:live:daemon` | PASS 9/9（含新增 deps.install） | `10-test-live-daemon.log` |
| `npm run test:live:python` | PASS 5/5 | `11-test-live-python.log` |
| `npm run test:live:electron` | PASS 34/34；无残留业务进程 | `12-test-live-electron.log` |
| `npm run test:ui` | PASS；theme/ai/deepl 检查通过 | `13-test-ui.log` |
| `npm run test:live:shots` | PASS 5/5；empty/failed `coverage=hard`；新依赖卡已入镜 | `14-test-live-shots.log`；`docs/round9/shots/c-4-live-empty.png` |
| `npm run test:live:plug` | PASS；在位/移出/恢复导航 = 8/7/8；清单 mismatch 0 | `16-test-live-plug.log` |
| `npm run test:live:fingerprint` | deltas=0；48/55 未变；allowedPatch=3；残留进程 0 | `15-test-live-fingerprint.log` |

### KB / 数据指纹

- 运行前后真实 KB：
  - `subtitle_learned_kb.json`：`a432369449d4957f454dd381d71adafee376f756a2e067a071162e06fe7ad6b7` / 2,224,530 B，未变。
  - `data/calib_sync/applied.json`：`058657cc9bbe73d59272c0b48a6f7f67d9499949e06b4883027184f46ca2c219` / 285,080 B，未变。
- fingerprint runner：`deltas=0`、`allowedPatch=3`、`electron/python/pythonw/ffmpeg/mpv` 残留均为 0。满足 `KB run-delta=0`。

## 7. 验收中发现并修复的两个真实问题

1. **WAV 自然结束 0 字幕竞态**
   - 现象：fresh Python 首次 real-path 在 0.1 s 内结束，`segments_produced=1` 但 `cues=[]`；原因是 `stop(drain=True)` 在 `pool.shutdown()` 前就置 `_stopping`，worker 入口直接跳过。
   - 修复：drain 分支先排空队列、停 source、`shutdown(wait=True)`，最后才置 `_stopping`；普通停止仍立即取消。
   - 复测：fresh Python 15.0 s 产出 cue；TS real-path 也通过。

2. **feature.json `purpose` 超过 120 字导致 live 导航消失**
   - 现象：截图页回到首页，`实时字幕` 导航缺失；manifest schema `purpose.maxLength=120`，实际 122。
   - 修复：压缩为 8 op 描述（≤120）；`test:live:plug` 导航恢复 8/7/8，`test:ui`/shots 重新变绿。

## 8. 已知限制

1. **无物理 loopback 设备**：本机 `soundcard` 安装与导入已验证，但 `系统内录（WASAPI）` 真机设备枚举/实际回环采集未在本机执行；本次按任务允许的替代路径，用真实 `WavSource` 作为真实音源完成端到端。目标机若有扬声器/耳机，`soundcard` 补装后应可枚举；若设备被占用，UI 仍会给出设备空态。
2. **CPU 本地 ASR 延迟**：Index-Echo 2B Q8 在本次 CPU 环境冷启动约 10–14 s，稳定段约 5.85 s / 5 s 音频，略慢于实时；首段会积压。适合离线/准实时，不适合严格低延迟直播。云端百炼可选增强仍保留。
3. **离线翻译**：faster-whisper 只出原文，译文走 Edge，需要网络；完全离线时双语字幕会 `degraded=True`、sub 为空（主行原文可用）。Index-Echo 本身出一体化译文，但需要模型在位。
4. **云端未配置**：本机 `deps.cloud.ok=false`，未做百炼 Key 的真实云端回归；云端仅可选增强，不影响本地默认链路。
5. **legacy CPU 兜底未真实触发**：`crispasr-windows-x86_64-cpu-legacy.zip` 已写入下载分支与 SHA，但本次标准 CPU 包启动成功，未在“非法指令 / DLL 不兼容”的老 CPU 上实测；目标机若标准包启动失败，会走 legacy 并重新校验。
6. **未 commit**：按要求未提交；Python 仓库本身存在前序未提交改动。

## 9. 产物

- 报告：`docs/round9/i7-universal/acceptance-report.md`
- 证据：`docs/round9/i7-universal/evidence/`（17 份日志 + 3 份 JSON）
- 截图：`docs/round9/shots/c-4-live-empty.png`（新依赖卡）、`c-4-live-failed.png`、`c-4-live-running.png`、`c-4-overlay-*`
- I9 按需 manifest：`docs/round9/i9/live-deps.manifest.json`
- 前序 KB 补丁落地报告仍有效：`docs/round9/recovery/patch-kb-sync-isolation-20261130_203130/landing-report.md`

## 10. I9 打包口径

- 主安装包**不打入** 2.54 GiB 模型；只保留 `deps.py` 的按需下载器与 I9 manifest。
- 首次进入实时字幕页：显示依赖卡，用户可只补 `capture`（约 13 MB），或补 `local_asr`（约 2.54 GiB）；一键补齐按组件串行、分段 Range、可重试。
- `faster-whisper` 兜底包/权重作为“已随产品存在”的可选后备，不进入 I9 下载清单；若目标包不含它，`deps.local_asr.ok` 为 false，UI 仍会引导补 Index-Echo。
- 许可：CrispASR runtime MIT、Index-Echo Apache-2.0；运行时保留 `LICENSE` 与 `LIVE_DEPS_NOTICE.txt`。未来若分发许可变化，`CRISPASR_DISTRIBUTION_ALLOWED=False` 时直接拒绝下载并走 faster-whisper。
