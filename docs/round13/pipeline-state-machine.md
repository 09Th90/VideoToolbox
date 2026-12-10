<!-- @version 4.22.5 -->

# 流水线调度状态机（2026-12-09 修复）

适用代码：`engine/src/features/pipeline/pipeline.py`（daemon / Qt / CLI 共用）、
`engine/src/features/_pipeline_daemon.py`、`contracts/pipeline-service.schema.json`。

## 1. 状态与不变量

阶段状态（`StageStatus`）：`waiting / ready / running / done / failed / skipped / cancelled`。
任务状态（`JobStatus`）取链上第一个非 `done/skipped` 阶段的状态，七态同构。

| 编号 | 不变量 | 落点 |
| --- | --- | --- |
| I1 | 单 job 单飞：同一 job 同一时刻最多一个阶段线程 | `_pump()` 入口检查 `_running`；`add_link()` 运行中拒绝重排 |
| I2 | 槽位闭合：阶段结束必释放 `_running/_workers` | `_release_stage()`（`_run_stage.finally` 唯一出口） |
| I3 | 取消闭环：`cancel()` 对运行中/排队中/空闲三种情况都给出确定结果 | `cancel()` 三分支 |
| I4 | 事件不悬挂：取消标志只在有 running 阶段时存在，收尾即清 | `_release_stage()` 末段 |
| I5 | 状态自愈：`running` 但无对应线程时首次复位、二次失败 | `_reconcile_running()` |
| I6 | 持久化一致：状态文件与内存同源，`_load` 迁移旧版本 | `_load()` / `STATE_VERSION=3` |
| I7 | 诊断不撒谎：不能点火时按 failed/cancelled/bootstrap/waiting_input 分型 | `_next_actionable()` 返回 `block`；`_diag_skip()` |
| I8 | cancelled 与 failed 可区分：取消不是错误，UI 显示「已取消」可重试 | `cancel()` / `_run_stage()` / `job_status()` |

## 2. 关键路径

### 2.1 评估 → 点火

`evaluate()` 在锁外 `registry.refresh()`、`_reconcile_running()`、`_sync_jobs()`，然后对每个 job：

1. `_drop_after_run` / 取消标志置位 → 跳过（正常态，不打印诊断）。
2. `_next_actionable(job)` 返回 `(key, block)`：
   - `key` 非空：`waiting→ready`，入队；
   - 否则 `block` 说明卡点（`failed / cancelled / waiting_input / ready_error / no_stage / done`）。
3. 仅对 `failed / cancelled / no_stage / ready_error` 与非 watch 任务的 `waiting_input` 打一次诊断。

### 2.2 并发泵

`_pump()` 在锁内完成「清死线程 → 限额 → 单飞检查 → 置 running → 建线程 → start」。
同一 job 已有 running 时，队列中的重复阶段直接丢弃并记日志（`[调度] … 忽略重复入队`）。

### 2.3 阶段收尾

`_run_stage()` 的 `finally` 统一走 `_release_stage(jid, key, job)`：

- `_running.discard` / `_workers.pop`；
- `_job_procs.pop`（防 cancel 杀已死句柄）；
- `_drop_after_run` 时移除 job；
- 该 job 无其它 running 时 `_cancel_events.pop`（防取消标志残留）；
- `_save()` + `_emit_jobs()`（均为指纹去抖）。

异常分支：`ctx.cancel.is_set()` → `CANCELLED`，否则 `FAILED`。

### 2.4 取消

`cancel(jid)`：

- 运行中：置取消标志 + `kill_process_tree(_job_procs[jid])`，阶段收尾写 `cancelled`；
- 仅排队：出队、把 `waiting/ready` 阶段写 `cancelled`（不产生取消标志）；
- 都没有：`{"ok": true, "cancelled": false}`。

### 2.5 重启恢复

`_load()` 把 `running` 复位为 `ready`（日志 `[恢复] … 上次未收尾，已自动复位`），
`ready` 复位为 `waiting`；v2 的 `failed + error=="用户已取消"` 迁移为 `cancelled`；
`dismissed` 与 `recover` 计数保留。daemon 启动后回放 `pipe.boot_notes`。

2026-12-10（开机不再自动重跑）：状态文件新增 `session`。desktop 每次应用启动生成新的
`sessionId`，经 `--session-id` 传给 daemon；`_load()` 发现文件里的 session 与当前不一致
（开机 / 重开应用）时，把仍有 `waiting/ready` 阶段的 job 标记为 `bootstrap`，只恢复看板、
不自动点火，日志为 `[恢复] … 上次会话未完成，已暂停；点「执行」继续`。同一 session 内
daemon 崩溃重启（supervisor 重启，session 不变）仍按上面的 `running → ready` 自动续跑。

## 3. 本轮修复的五个确定性缺陷

| # | 序列 | 旧行为 | 根因 | 现行为 |
| --- | --- | --- | --- | --- |
| 1 | 清空（运行中）→ 取消 → 重加同链接 | 新任务带取消标志，永久不点火 | `clear_jobs` 只打 `_drop_after_run`；`add_link` 仅「已存在」分支清事件 | 收尾统一清事件；`add_link` 无条件清；运行中重加直接拒绝 |
| 2 | 已入队未开跑点取消 | 返回 `cancelled:false`，仍会开跑 | `cancel` 只看 `_running` | 排队分支出队 + 标 `cancelled` |
| 3 | 失败任务重启 | 只报「无就绪阶段」 | `_next_actionable` 返回 None，诊断不分型 | 报「停在失败阶段「X」：原因」 |
| 4 | 全 DONE 任务重启 | 同样报「跳过点火」 | 同上 | 不打印（正常终态） |
| 5 | download DONE / transcribe 在跑时重加 | 全链刷回 waiting，同 job 两阶段并行 | `add_link` 只看 download；`_pump` 无单飞 | 运行中拒绝；`_pump` 单飞丢弃重复项 |

## 4. 文案

- `STAGE_LABELS[download]`：`下载完成` → `下载`（阶段标签与「失败：下载」不再自相矛盾）。
- 点火日志：`[流水线] {name}：进入「下载」阶段`。
- 取消：`已取消：下载`（青色圆点 + 短横，不再是红色失败）。
- 诊断：`[诊断] {name}：停在失败阶段「下载」：原因（点「重试」重跑）`。

## 5. 调度开销

- `_save()`：内容指纹相同不写盘（`saved` 不入指纹）。
- `_emit_jobs()`：快照指纹相同不推 `jobs` 事件（首帧仍推）。
- `_sync_jobs()`：链接任务目录列举按「mtime + 2s TTL」缓存。
- `_diag_skip()`：每 `(job, code, stage, detail)` 只报一次，上限 512 条。

## 6. 测试

- `engine/scripts/dev/_selftest_pipeline_sched.py`：53 项断言，覆盖上述 5 个缺陷、
  取消三分支、单飞、清空收尾、retry、自愈、诊断分型、v2→v3 迁移、去抖。
  运行：`engine\tools\python\python.exe engine\scripts\dev\_selftest_pipeline_sched.py`。
- 真实 daemon + fake stages 集成：`清空→取消→重加` 全序列 16 项通过。

## 7. 兼容性

daemon 与渲染层必须同版：`cancelled` 新增到 `JobStatus/StageStatus` 枚举与
`PipelineStageState`；旧渲染层遇到未知状态会回退为空文案，但不会崩。
状态文件 v3 向下兼容 v2；回滚旧代码时未知字段被忽略。

## 8. 附录：daemon 子进程 stdin 死锁（2026-12-09 实机定位）

**现象**：daemon 里点火的链接任务停在「进行中：下载 / 获取标题中」，yt-dlp 子进程
CPU 0.03s、工作集 10~13MB、输出 0 字节、无任何 TCP/UDP 连接，线程停在
`EventPairLow/UserRequest`；同一 exe、同一参数、同一环境变量在控制台里 5~10s 返回。

**定位**：逐项排除 TEMP 重定向、工作目录、`PYTHONPATH`、隐藏窗口、无控制台、
预检被杀残留、cookie 来源（换 `--cookies` 文件仍复现）。差异只剩「子进程继承了
宿主 daemon 的 stdin 管道」——daemon 的 stdin 是 Electron 的管道，PyInstaller
onefile 的 yt-dlp 拿到该句柄后卡在 Python 启动阶段，连版本警告都不输出。

**修复**：`core/shared/proc.py::popen_process()` 默认 `stdin=subprocess.DEVNULL`。
GUI/daemon 场景的子进程都无交互需求；`taskkill`、`ffmpeg`、`yt-dlp` 均不受影响。
修复后同一任务 5.9s 拿到标题、随即进入下载，进度正常增长。

**连带**：`data/user_cookies.txt` 已由已登录 Chrome 导出（Netscape 格式），
`cookie_mode=auto` 会优先走 `--cookies` 文件，不再每次读浏览器库；文件过期后
自动回退浏览器来源（此时 stdin 已修好，回退也安全）。

## 9. 同一根因的第二处：字幕翻译子进程

实机日志：`19:32:44 [翻译] 必应翻译 607 行` 之后 10 分钟没有任何输出。

- 现场：`agent_cli.py translate … --engine bing` 子进程工作集 9.7MB、1 个线程、
  CPU 0s、无任何网络连接——和 yt-dlp 一样死在解释器启动阶段。
- 原因：`_run_cancellable_cli()` 用的是裸 `subprocess.Popen`，没有指定 stdin，
  继承了 daemon 的 IPC 管道。校准链里的 `_detect_calib_mode()`（`subprocess.run`）
  同样暴露。
- 修复：两处显式 `stdin=subprocess.DEVNULL`；daemon 启动时再对
  `subprocess.Popen` 做一层「未指定 stdin 就 DEVNULL」的兜底，显式
  `stdin=PIPE` 的 agent-host stdio 协议与 `subprocess.run(input=…)` 不受影响。
- 效果：重启后翻译 8 秒完成（607 行 → 53KB 双语 srt），随即进入一校。

## 10. 界面停在「字幕翻译」：渲染层 seq 水位没跟 daemon 重启

19:42 重启 daemon 后，状态文件已是 `translate=done / calib1=running`，任务卡片仍显示
「进行中：字幕翻译」、一校是空心点，持续十几分钟。

- 机制：daemon 每次重启，`pipeline:state` 的 `seq` 从 1 重新计数。主进程
  `attachTransport()` 会把 `lastStateSeq` 归零，但渲染层 `usePipelineWorkspace`
  的 `lastSeqRef` 只在首拉 / 命令响应时归零，daemon 重启时无人通知它；
  新周期的帧全部命中 `seq <= lastSeqRef`，被当过期帧丢弃，界面冻结在重启前最后一帧。
- 修复：渲染层遇到 `seq` 回退（或 seq 不涨但 `ts` 变新）判为新 daemon 周期，
  1.5s 节流地全量重拉 `pipeline.status`；`refresh()` 加单飞，避免重复拉取。
- 验证：`npm run typecheck` 通过；之后 daemon 重启，卡片会自己追到当前阶段。
