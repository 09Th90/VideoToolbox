# Round9 报告：I7 实时字幕 + 悬浮窗（协议/链路/overlay 层完成；普适性硬要求待补）

- 日期：2026-11-30
- 判定：**I7 协议/链路/overlay 层完成并主模型亲验**；**真实 ASR + 真实 loopback/mic 采集的普适性硬要求未满足**（fixture/fake-asr 只覆盖协议与链路）——这是用户先前明确的硬要求，仍是关键 pending
- 通道：34 → **35**（+live:command）；导航 7 → 8（+live）
- 交付：c-0…c-4 五包 + c-9 权威门禁

> **2026-11-30 20:31 后续**：`kb-sync-isolation.patch` 已落地，`test:ui` 直跑 **PASS / exit 0**，真实 KB `a4323694…` 前后不变；runner 已把 `test:ui` 从 skip 改为 `electron-pinned`，R-13 关闭。漂移恢复也已完成（KB 回 `a4323694…`，`_doc.py`/`ko.py`/`endfield.py` 净零保留他人工作）。详见 `recovery/recovery-report.md` 与 `recovery/patch-kb-sync-isolation-20261130_203130/landing-report.md`；下文历史数字保留不改。

> **2026-11-30 22:10 后续（I7 普适性补齐）**：本文 §“普适性硬要求未满足”已被后续实现关闭。真实 `ensure_soundcard` / `ensure_crispasr` 补装、local-first、首跑依赖卡、净机 fresh Python real-path、TS daemon real WAV → Index-Echo、门禁与 KB run-delta=0 均已完成并有证据。验收见 `i7-universal/acceptance-report.md`；I9 按需清单见 `i9/live-deps.manifest.json`。下文历史数字与未覆盖项保留作时点记录。

## 主模型亲验（2026-11-30）

| 项 | 结果 |
|---|---|
| live 四套件 | python **5/5** · daemon **8/8** · overlay-store **7/7** · contract **7/7**（27/27） |
| typecheck / blocks | 0 错 / 14 规则 **0** |
| ipc | **12/12（35 通道）** |
| **overlay electron 检查** | **34/34 PASS**（含重启持久化） |
| **editor:electron 红项复核** | **PASS red=0**，2-shift-split dStart/dEnd=100 afterSplit=4 → 红项确属满载串行输入时序抖动，非代码回归 |
| features/live | 13 文件 1295 行，page 131 行，app 层 0 改动 |
| **KB run-delta** | sha `fd2b57e1…`/size 2224530 跑前跑后一致（内容零写入） |

c-9 权威轮（子模型）：全量 34 项 **32 pass / 1 红 / 1 skip**；55 受保护文件 0 新增漂移；build main 51/preload 6/renderer 181。
- 唯一红 = editor:electron 2-shift-split 时序抖动（主模型单跑复验 PASS）。
- 唯一 skip = test:ui（W4 `_atomic_write` 钉死 APP_DIR，tools env 无法重定向，需 kb-sync-isolation.patch 落地恢复）。

## ⚠️ 普适性硬要求未满足（关键 pending，用户先前明确）

用户要求：任何 Windows 用户开箱可用，不能依赖开发机特殊环境，「缺依赖→asr_unavailable 降级」不是产品常态。
本轮现状：`tools/live_engine` 不存在、外网禁用，**真实 ASR 转写 + 真实 loopback/mic 采集端到端未覆盖**，fixture/fake-asr 只验协议与链路。
**待补（见 round8 后普适性方案）**：soundcard 自动补装 + crispasr/faster-whisper 本地引擎 ensure_* 补装 + 本地优先默认 backend + 首跑引导补装 UX + 净机 real-path smoke。I7 在普适性补齐前**不算产品级完成**。

## KB 写入事故归因（如实，非 I7 所为）

c-8 KB-GUARD changed + endfield.py +3652B **不是 I7 测试写的**，是**另一会话在共享工作树做 Brax 校准**：data/tmp 16:53–17:22 出现 brax_seg.wav/apply_calib_brax.py/brax_pass2_script.srt/brax_v2_regress.srt，17:22:38 学习库被写、17:21:24 endfield.py 重写。KB 差异：2244 键 0 增 0 删，唯一变化 bi|Carta 一条。
反证三连：单跑 subtitle:python(23/23)/media:python(23/23) 指纹不变；runner isoEnv(含 CI=1) 复跑 calib→subtitle:python 仍 0 写入；真凶只在外部会话活动窗口出现（17:22:38 后已停）。
**I7「学习库零写入」通过**，但**未恢复任何基线字节**：当前 KB(fd2b57e1)+endfield.py 含他人进行中工作，安全快照 `kb-snapshots/subtitle_learned_kb.090459b0.json` 留档不动。已加逐项窗口指纹归因（record.kbItem + summary.kbWriteWindows，命中打 [KB!!]）。

## 用户已拍板（2026-11-30）

1. **kb-sync-isolation.patch：落地**。堵 W4 隔离缺口 + 恢复 test:ui 覆盖；落地后复跑 test:ui 验证。
2. **两组漂移：尝试恢复，新增内容先隔离→恢复基线→再补入**。即先把事故 a 类（KB/_doc.py/ko.py）与外部 b 类（endfield.py/Brax bi|Carta）的**新增内容导出隔离保存**，恢复基线字节，再把新增内容合并补回——既恢复干净基线又不毁他人工作。**前置条件：确认 Brax 校准会话已停止**（避免恢复时并发写入冲突）；安全快照 kb-snapshots/090459b0 留档。
3. **下一步优先：普适性补齐**（I7 产品级完成前提）。

## 偏差清单（累计 15，摘关键）

- **R-10**（真 bug 已修）：冻结附录 A.9 preload 命令是**嵌套** api.live.liveCommand，live-api.ts 按扁平读 → 页面命令从未到主进程（两张截图字节相同的真因）；外科适配「优先扁平、回退嵌套」。
- **R-11**（唯一产品源码补丁）：VAD 属性 min_rms ≠ 配置键 vad_min_rms 致整帧崩；service.py except 扩接 AttributeError。
- **R-9**：setIgnoreMouseEvents 第二参数实取 {forward:false}（任务书写 true，ADR D-3 记载）。
- R-1 stopped 事件源码实有 · R-2 history 连接符 · R-6 排除最新终版 · R-7 Qt 不持久化 x/y · R-8 start.params.wav 便利形 · R-12 拔插实测 8→7→8（差 1 来自设置页）· R-13 test:ui 隔离 skip · R-14 基线字节不可恢复→登记漂移 · R-15 共享工作树 before/after 局限→逐项窗口归因。

## 未覆盖 / 本机不可验证

真实 ASR + 真实 loopback/mic（普适性核心）；test:ui（R-13）；W4 同步合并隔离（补丁待批）；sync_calib_to_github（需 token 仅手动）；真实双屏/多 DPI overlay 定位（本机 1360×900 CSS×DPR2）。

## 下一步

1. **普适性补齐**（最高优先，用户硬要求）：soundcard/crispasr/faster-whisper 补装流水线 + 本地优先默认 + 首跑引导 + 净机 real-path smoke。
2. 两项用户决定（patch 落地 / 漂移登记）。
3. test:ui 恢复（依赖 patch）。
4. I8 自动化投稿 / I9 打包双轨（含删除替换式跨架构更新 + 壳迁移）。

## 证据索引

- 维度：live-inventory.md(77 条)、live-adr.md(D-1…D-7+附录 A.1–A.10)、contracts/live-service.schema.json(54 defs/7op/7 事件/22 examples)
- 包报告：c-0…c-4-report.md、env-harness-probe.md、c-9-gate.md
- 事故：kb-write-incident.md(§11 外部并发)、logs/kb-incident-repro.json、patches/kb-sync-isolation.patch、kb-snapshots/
- 门禁：logs/c-4-regression-summary.json、c-4-kb-guard.json、c-4-overlay-check.json、c-4-live-plug-evidence.json、c-9-gate.json
- 本终验：主模型亲跑 live 27/27 + overlay 34/34 + editor 红项复验 PASS + KB run-delta
- I7 普适性补齐：`i7-universal/acceptance-report.md`（真实补装 / fresh Python real-path / TS daemon real ASR / 门禁 / 已知限制），I9 清单：`i9/live-deps.manifest.json`