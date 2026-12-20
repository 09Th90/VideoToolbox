# ADR-110：主进程统一 Job 抽象（首批下载 / 切片）

- 状态：Accepted
- 日期：2026-12-20
- 关联：已批准实施计划《统一任务抽象与五项体验补齐实施计划》
- 代码：`apps/desktop/src/shared/job-contract.ts`、`apps/desktop/src/main/services/jobs/`、`apps/desktop/src/main/ipc/job-plane.ts`

## 背景

下载、切片、后续的转录 / 翻译 / 合并各自维护状态机与取消路径，带来两个直接问题：

1. 下载已有可暂停/续传的 Python 核心，但 media-service 只上报百分比，TS 侧没有暂停/恢复入口与速度 / ETA；
2. 切片默认走 TS 原生执行器且不接收 `AbortSignal`，运行中无法取消（不能杀进程、清半成品）。

## 决策

1. **共享契约**：`shared/job-contract.ts` 定义 `JobSnapshot` / `JobStatus` / `JobCapabilities` / `JobCommand` / `JobEvent`；渲染层只拿可序列化快照，`AbortController`、runner 闭包与进程句柄只留在主进程。
2. **独立 IPC 平面**：新增 `job:command`（invoke：list / get / cancel / pause / resume / retry）与 `job:event`（主 → 渲染快照）。按 `player` / `pipeline` 口径，不进入 `ipc-contract.ts` 的业务通道表与计数；preload 冻结暴露 `window.jobControls`。
3. **JobManager**：按 `pool` 分池调度（下载默认 2、1–6；切片默认 1），排队 FIFO，重复 id 拒绝。暂停释放槽位；恢复先重新拿槽再调用 `runner.resume()`；排队阶段暂停不占槽。
4. **状态机**：`queued → running → succeeded | failed | canceled`；可暂停任务支持 `running → pausing → paused → resuming → running`。取消优先，`canceling` 覆盖并发 pause/resume；终态吸收迟到进度；每次新 attempt 递增 generation，旧回调结果丢弃。
5. **事件节流**：进度上报按 job 合并（默认 250ms），状态变化立即发；终态清空 speed/eta。
6. **旧入口兼容**：`download:start` / `download:cancel` / `split:run` 保持调用方式和结果 DTO；内部委托 JobManager。`SplitRunOptions` 增加可选 `jobId`，让切片工作区在 `split:run` 未返回时就能通过 `job:command cancel` 取消。
7. **首批适配器**：
   - 下载：`capabilities` 支持暂停/恢复/取消/重试；暂停经跨进程控制文件通知 Python `download-run` 进程，恢复后在同一目录续传；进度事件新增可选 `speed` / `eta` / `stage`。
   - 切片：取消经 `AbortSignal` 杀当前 ffmpeg/ffprobe 进程树，删除正在写的半成品并保留已完成分段，返回 `status: 'canceled'`（不与 `partial` 混淆）。仅尚未产出分段时开放重试，避免重复分段。

## 后果

- 正面：下载/切片共用一条状态、事件与取消口径；后续转录 / 翻译 / 合并只需提供 runner 工厂与结果映射，UI 可复用 `jobControls`。
- 约束：Job 历史仅内存保存最近 200 条终态记录；不持久化跨重启恢复；翻译队列暂不迁入 JobManager。
- 测试：`tools/jobs/job-manager.test.ts` 覆盖池并发/FIFO、排队取消、运行取消优先、暂停/恢复重占槽、重试 attempt 与 generation 隔离、进度节流、cancelAll。