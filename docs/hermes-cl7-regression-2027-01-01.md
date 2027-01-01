# Hermes 内置字幕校准全链路回归验收（CL-7）

- 日期：2027-01-01
- 范围：主仓 `D:\Agent Work\软件开发\视频工具箱-TypeScript`，基于 CL-6 提交 `55317e9`
- 实际运行环境：Electron 45.5 主程序 + 测试数据根（`VT_DATA_ROOT`，与主仓目录隔离），
  `VT_HERMES_VENDOR_DIR=G:\hermes-agent`，`VT_KERNEL_PYTHON_EXE` 指向既有 Python 3.14 Hermes 运行环境，
  MCP 工具面使用主仓 `engine\tools\python\python.exe`。真实模型为 `deepseek-v4.1-flash-1214`（high）。
- 测试样本：从 `D:/原片` 的中英双语 SRT 截取 30 / 400 / 3000 条 cue；原文件中每个块的结构（序号、时间轴、英文参考行）保持不变。

## 1. 作业链路结果

| 场景 | 作业号 | 状态 | 耗时 | 改动 cue | 结构校验 | 输入 tokens | 输出 tokens | cacheRead | 缓存命中率* |
|---|---|---|---:|---:|---|---:|---:|---:|---:|
| 短 30 条·一校 | 20270101-113712-a02a | done | 90.5s | 9 / 30 | verified=true | 51,942 | 8,046 | 367,296 | 87.6% |
| 短 30 条·二校 | 20270101-113845-1db4 | done | 59.6s | 3 / 30 | verified=true | 33,661 | 7,092 | 348,544 | 91.2% |
| 中 400 条·一校 | 20270101-114610-007e | done | 234.0s | 115 / 400 | verified=true | 103,130 | 36,471 | 1,718,848 | 94.3% |
| 中 400 条·二校 | 20270101-121052-3901 | done | 269.1s | 21 / 400 | verified=true | 99,761 | 21,807 | 1,992,000 | 95.2% |
| 长 3000 条·一校 | 20270101-115120-726c | done | 443.1s | 233 / 3000 | verified=true | 267,368 | 62,405 | 8,639,232 | 97.0% |
| 长 3000 条·二校（首次） | 20270101-115954-0cc9 | failed | 559.0s | — | 未产出 | — | — | — | — |
| 长 3000 条·二校（重试） | 20270101-121614-fcb4 | done | 591.2s | 226 / 3000 | verified=true | 572,458 | 67,154 | 16,947,392 | 96.7% |
| 长 3000 条·取消 | 20270101-114148-6733 | cancelled | 53.8s | — | 未产出 | — | — | — | — |
| 音画绑定 30 条·取消 | 20270101-120152-2cf5 | cancelled | 45.7s | — | 未产出 | — | — | — | — |

\* 缓存命中率口径：`cacheRead / (input + cacheRead)`；`total` 为 `input + output + cacheRead`。

- 中 400 条二校的输入为长 3000 条一校产物的前 400 条切片（`medium-400.pass1.srt`），属于真实一校产物；原中等一校作业目录在后续重置测试数据根时被清空，因此以切片重建。
- 长 3000 条二校首次运行在提交 4/8 块后，Python 内核进程以 `3221225477`（0xC0000005）退出；相同输入在无其他并行测试作业时重试一次完整成功（8/8 块、verify ok）。属于一次未复现的内核进程异常，需在本机/打包运行时继续观察稳定性。
- 全部 done 作业的最终产物均通过引擎 `calib_verify`：cue 数、时间轴、英文参考行保持一致；产物与 `.report.md` 均落盘。
- 所有测试作业未修改仓库受控 KB：测试会经目录联接写主仓 `kb/`，验证后已恢复 `kb/calib/wuthering-waves/calib.sqlite` 并清理测试生成的 `kb/calib/wuthering/`、`kb/wiki/wuthering-waves/`、`kb/wiki/wuthering/`；`kb/manage.py verify --json` 恢复通过（1532 条 / confirmed 376 / wikiScopes 1）。

## 2. 取消、强杀与清理

- 取消：取消请求返回 `ok=true, cancelled=true`；本次实现在高负载整块推理期间约 45–54s 才收口到 `cancelled`（看门狗 45s 生效），无残留 python。
- 强杀：启动长片作业后强杀 Electron 主进程，匹配测试根目录的 python 进程数归零；重启应用后 `probe({warmup:true})` 返回 ok=true（31 个工具），`status()` jobs=0（当前 HermesRunner 不跨进程持久化/续跑内存 jobs）。
- 正常退出：每次 Electron `winControls.close()` 退出后，匹配测试根目录的 python 进程均为空。
- 缺失 `VT_HERMES_VENDOR_DIR`：校准页显示中文错误「未配置 VT_HERMES_VENDOR_DIR：请将环境变量指向 Hermes-Agent 内核目录（如 G:\hermes-agent）」，不崩溃、渲染层无异常。

## 3. 音画证据与集群模式

- 音画证据开关：带同名源视频启动作业后，主进程日志实际打印「音画证据：已绑定源媒体 …\clip30.mp4」，完成事件 `mediaPath` 回传；该次验证在模型调用证据工具前取消，未做真实音画工具回包采样。CL-4 Python 扩展单测已通过。
- 集群模式：
  - 预检：开启集群但未填成员模型时 `start` 返回明确中文错误（不启动作业）。
  - 降级：`bridge/config_render.py` 的 `cluster_plan` 对开启集群但成员仅含主模型/重复项的场景返回 `(enabled=True, models=[], main)`，`render_config` 不写入 `moa:` 与 `calib-cluster` provider，即按单模型配置运行；成员列表会过滤主模型与重复项并最多保留 8 个。
  - 未执行真实多模型 MoA 作业调用（避免额外多模型账单）。

## 4. 设置/前端与其它页面回归

- 设置页「设置 → 字幕引擎与校准」：新增字段各渲染且仅出现一次（片源模式、音画证据、集群模式、集群成员模型、启用内置 Hermes 内核、后台复盘）。
- UI 持久化：设置页保存 `modeKey=endo-bi` 回读成功、`clusterModels=model-a, model-b, model-a` 去重为 `["model-a","model-b"]`、`hermes.backgroundReview` 切换保存为 false；校准页切换「音画证据」后 `settingsGet` 回读 `mediaEnabled=true`。
- 校准工作台：三面板渲染正常；片源下拉 35 项、选中当前项、320px 最大高度、窄窗向上展开（openUp 生效）；`calibAiNote` / `calibStage` / `calibProgress` DOM id 均在；无 `window.vt` 直调（只在 `features/subtitle/api.ts` 适配层）。
- 其它页面冒烟：语音转录、字幕翻译、字幕校准三页签，及字幕编辑、AI 托管、自动化页面均成功切页渲染，无渲染层异常。
- 字幕总结：`window.api.summaryRun` 对 30 条样本真实返回 `ok=true`，生成 10 章节摘要并落盘 `.总结.md`（1091 B，27.4s）。
- 自动化门禁（CL-6 已跑并保持）：`typecheck`、`build`、`npm run test:ipc`（18 条目，含 settings 98 子项）、`npm run gate`（7 条目）、settings schema/routing smoke、subtitle/editor/runtime 单测全部通过。
