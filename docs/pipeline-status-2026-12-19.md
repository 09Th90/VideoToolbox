# 本轮流水线状态记录（2026-12-19）

- 记录时间：2026-12-19 21:56（UTC+8）
- 本轮实例：`启动.bat dev`（修复 `启动.bat` 后启动的开发模式实例）
- 数据来源：`data/pipeline_state.json`、`logs/launcher.log`、`logs/mihomo.log`、Windows 进程表

## 一句话

本轮仅有 1 个流水线任务 `link_589f581704`「The 1st Annual Video Game Music Awards」；当前处于 **下载** 阶段，进度 **约 52%**（frag 568/1102，约 1.1–1.9 MiB/s，ETA 约 7–9 分钟），后续 `transcribe → translate → calib1 → calib2 → publish → package` 均等待中，应用与各组件运行正常。

## 程序健康（21:55–21:56 采样）

| 组件 | PID | 状态 |
| --- | --- | --- |
| 启动器窗口 cmd（`启动.bat dev`） | 68152 | 运行中 |
| npm / workspace 调度 node | 45040 | 运行中 |
| Vite dev server node（127.0.0.1:5173） | 66928 | LISTENING，Responding=True |
| Electron 主进程（窗口「视频工具箱 v4.26.1」） | 61636 | Responding=True，约 142 MB |
| Electron 子进程（renderer/gpu/utility 等） | 68284 / 53092 / 59232 / 54600 | 运行中 |
| Agent Host（electron 子进程） | 68520 | 运行中，`vt-agent-host started` |
| 流水线 daemon（python） | 64284 | 运行中，daemon 已就绪（启动耗时 1457.76 ms） |
| yt-dlp 下载进程 | 62304 → 65288 | 运行中（HLS 分片下载） |

## 本轮时间线（2026-12-19）

| 时间 | 事件 |
| --- | --- |
| 21:42:23 | `启动.bat dev` 启动（cmd 68152） |
| 21:42:26 – 21:42:55 | npm predev：10 个子包构建，agent-host sha256=c0b39b9e… |
| 21:42:58 | electron-vite dev 启动；主进程/preload 构建完成 |
| 21:42:59 | Electron 启动；dev server `http://127.0.0.1:5173/` |
| 21:43:16 | Agent Host 启动（pid=68520） |
| 21:43:17 | 流水线 daemon 就绪（pid=64284，启动耗时 1457.76 ms）；诊断 6 条存量任务（未自动点火） |
| — | 已清空任务进度：7 个历史任务 |
| 21:45:22 | 新任务：`https://www.youtube.com/live/X5uZGdLUZJQ?si=IoZ3BuG8LmniYtLT` → 进入「下载」阶段 |
| 21:45:26 | 提取视频信息经代理 `http://127.0.0.1:7890`；yt-dlp 切 HLS 分片源 614（并发 5，共 1102 片） |
| 21:45:36 | 封面下载完成（`The 1st Annual Video Game Music Awards.jpg`，71,724 B） |
| 21:45:38 | 开始 HLS 分片下载（`.f614.mp4.part`） |
| 21:48:47 | pipeline_state 持续落盘，进度 15.2% |
| 21:53:16 | 进度 36.8% |
| 21:56:04 | 进度 51.9%（当前记录点） |

## 流水线任务

| 字段 | 值 |
| --- | --- |
| id | `link_589f581704` |
| 名称 | The 1st Annual Video Game Music Awards |
| kind / url | link / `https://www.youtube.com/live/X5uZGdLUZJQ?si=IoZ3BuG8LmniYtLT` |
| 输出目录 | `D:\原片\The 1st Annual Video Game Music Awards` |
| chain | download → transcribe → translate → calib1 → calib2 → publish → package |
| session | `733e3196-e546-4f7d-8993-df2670bd582d` |
| 创建时间 | 21:45:22 |
| 状态文件保存 | 21:56:04（`saved` 实时更新，约每秒落盘） |

### 阶段状态

| 阶段 | state | 说明 |
| --- | --- | --- |
| download | **running** | 约 52%（见下） |
| transcribe | waiting | — |
| translate | waiting | — |
| calib1 | waiting | — |
| calib2 | waiting | — |
| publish | waiting | — |
| package | waiting | — |

### 下载明细

- 视频：时长 5947 s（约 1:39:07），上传者 MarcoMeatball，`filesize_approx` 约 96.5 MB（代理估算口径）
- 实际下载体量：约 1.34–1.35 GiB（1102 个 HLS 分片，`hlsnative`）
- 当前：frag **568 / 1102**，速度 **1.11–1.87 MiB/s**，ETA **约 9 分钟**（yt-dlp 实时行：`51.7% of ~1.35GiB at 1.11MiB/s ETA 08:59 (frag 568/1102)`）
- 策略：`[策略] 直链单条服务能力有限，改用 HLS 分片源 614（分片并发 5）`
- 成品输出并发：2

## 本轮日志里的提示 / 风险

- `[gpu] 检测到渲染进程反复崩溃，已自动关闭硬件加速（软件渲染兜底）` —— 每次启动都会打印（20:52、21:35 的成功启动日志里也有同一条），属既有兜底逻辑，本轮照常启动成功。
- `[daemon] RuntimeWarning: line buffering ...` —— Python 子进程 stdout 的无关警告。
- yt-dlp 自身提示版本 2026.08.19 已超过 90 天，仅提示，不影响下载。
- `logs/mihomo.log` 21:45:26：`[代理锁定] 未生效：找不到可用的代理控制口（已试 40 个候选）`。下载期间若代理节点切换，已签发的分片 URL 可能失效（表现为 EOF / `_ssl.c:1007`）。当前速度正常，无需处理；如中途反复中断，可按该日志提示配置 `VT_MIHOMO_API` / `VT_MIHOMO_SECRET` 启用防漂移。

## 关键文件

- 状态：`data/pipeline_state.json`
- 运行日志：`logs/launcher.log`（本轮自 21:42 起持续追加，21:56 已约 8 千行）
- 代理日志：`logs/mihomo.log`
- 下载目录：`D:\原片\The 1st Annual Video Game Music Awards\`
## 稳定性评估（23:14 更新）

结论：截至 23:14（运行约 1 小时 32 分），本轮流水线**稳定**——无阶段失败、无进程重启、无人工干预；仅校准阶段有少量内部校验重试，均由内建机制自愈。

| 指标 | 数据 |
| --- | --- |
| 阶段失败 / 取消 | 0（done 4：download、translate、calib1、calib2；skipped 1：transcribe 属正常分支） |
| 进程连续性 | electron 61636 / agent-host 68520 / node 66928 / python 64284 / 校准 Agent Host 50092 全程同一 PID，无重启 |
| calib1 重试 | 28 块：propose 失败 1（3.6%，cue 越界）、validate 拒绝 3、裁决 8；28/28 块提交成功；事件最大间隔 186s |
| calib2 重试 | 55 块：propose 失败 5（9.1%：cue 越界 1、JSON 解析失败 1、LLM fetch failed 3）、validate 拒绝 1、裁决 5；55/55 块提交成功；事件最大间隔 87s |
| 日志告警 | 仅无害告警（daemon RuntimeWarning、yt-dlp 版本提示 ×2、Node SQLite ExperimentalWarning），无 Traceback / [错误] / [失败] |
| 监控连续性 | watch jsonl 67 条，最大间隔 61s（心跳 60s），无断档 |

风险提示：二校重试率高于一校（9.1% vs 3.6%），主因 3 次瞬时 LLM 网络错误（fetch failed）；下载期 mihomo 代理锁定未生效（下载已于 22:06 完整结束，不再影响）；publish / package 尚在进行，待观察。