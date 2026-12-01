# B-0 盘点：流水线（I6）现状与冻结依据

- 日期：2026-11-29
- 范围：**只读盘点 + 冻结**；本包不改任何业务代码，`pipeline.py` 一行不动。
- Python 生产根：`D:\Agent Work\软件开发\视频工具箱`；TS 根：`D:\Agent Work\软件开发\视频工具箱-TypeScript`。
- 证据口径：每条结论附 `文件:行号`；行号以盘点时磁盘为准。
- 关联文档：`docs\plaintext\改造计划-逐页搬迁.txt` §3 I6（L128）、§4 依赖表（L165）、§5 DoD（L171-181）、§6 门禁（L184-204）；`docs\round7\r7-closeout-report.md`。

## 0. 关键实测结论（先读）

| 问题 | 实测结论 | 证据 |
|---|---|---|
| `import features.pipeline.pipeline` 是否拉 PySide6/shiboken | **会连带拉 30 个 Qt 模块**（全新子进程实测，见下）。`pipeline.py:56 from features.library.media_registry import KIND_BY_EXT`，registry 在本机 PySide6 已安装环境下加载 `PySide6.QtCore` + `shiboken6` 等 30 个；`features.pipeline.page` 再追加 `QtGui/QtSvg/QtWidgets`（共 33）。**注意**：B-0 早先「同进程顺序测量得 pipeline qt=0」是测量假象（第二次测量被第一次已加载模块污染），该 0 值已弃用，不留错版本。 | `logs\b-1-qt-probe.log`（一模块一全新子进程）；旧 `logs\b-0-import-chain.log` 仅留档、结论作废 |

**Qt 实测（B-1 修正，每模块独立子进程，exit 0）**：

| 模块 | 新增模块总数 | Qt 模块数 | 导入耗时 ms |
|---|---:|---:|---:|
| `features.library.media_registry` | 191 | 30 | 1449.98 |
| `features.pipeline.pipeline` | 193 | **30** | 1406.49 |
| `features.pipeline.page` | 217 | 33 | 1800.54 |

Qt 模块清单：`PySide6`、`PySide6.QtCore`、`PySide6.support.*`、`shiboken6`、`shibokensupport.*`（page 另加 `QtGui/QtSvg/QtWidgets`）。不创建 QApplication、不建事件循环即可 headless；B-1 必须实测 daemon 冷启动耗时并在报告给数字（>3s 标红说明取舍）。
| daemon 可否直接包 `Pipeline` | **可以**。`Pipeline.__init__` 已接受 `state_path=None` 参数（`pipeline.py:1524-1532`），可指向临时状态文件，无需改 `pipeline.py`；禁止 import `page.py`（QtWidgets 层） | `pipeline.py:1524` |
| 是否需要复制状态机 | **不需要**。8 阶段定义、状态机、并发泵、持久化、崩溃恢复全部在 `Pipeline` 内且与 Qt 控件解耦（`_Emitter` 的 Signal 有可选 shim，见 §12） | `pipeline.py:102`、`1484-1519`、`1521` |
| 跨页存活是否成立 | **成立**。`Pipeline` 由 `MainWindow._start_pipeline` 构造一次并挂在 `self.pipeline`，页面经 `defer(attach)` 惰性绑定；切页不卸载，仅 `closeEvent` 调 `registry.stop()` + `pipeline.close()` | `main_window.py:1268-1331`、`1335-1349` |

## 1. 八个阶段、执行体与产物契约

阶段常量 `pipeline.py:70-75`；阶段标签 `STAGE_LABELS` `pipeline.py:76-79`；阶段定义表 `STAGES` `pipeline.py:747-768`；`StageDef(key, label, ready, run, jump, optional)` `pipeline.py:730-744`。

| # | 阶段 key | 标签（L76-79） | ready 判定 | 执行体 run | optional | 产物契约（out 落盘物） |
|---|---|---|---|---|---|---|
| 1 | `download` | 下载完成 | `_stage_download_ready` `pipeline.py:320` | `_stage_download_run` `pipeline.py:328`（链接分支 `_download_link_run` `:1050` / 作业包装 `_download_link_run_job` `:1004`；目录分支见 watch 链） | 否 | 下载目录：原片视频 + 字幕 + 封面 + 信息文件；`job.video` 指向成品视频 |
| 2 | `merge` | 智能合并 | `_stage_merge_ready` `pipeline.py:382` | `_stage_merge_run` `pipeline.py:412` | 否 | 工作目录合并后的成片 mp4（多片段合并） |
| 3 | `transcribe` | 语音转录 | `_stage_transcribe_ready` `pipeline.py:438` | `_stage_transcribe_run` `pipeline.py:470`（API 封装 `_run_transcribe_api` `:445`） | **是** | `.asr.srt`，收尾拷贝到目标 `.srt` |
| 4 | `translate` | 字幕翻译 | `_stage_translate_ready` `pipeline.py:498` | `_stage_translate_run` `pipeline.py:503`（行级翻译 `_translate_srt_file` `:1400`） | **是** | `.zh.srt` 双语字幕 |
| 5 | `calib1` | 字幕校准 | `_stage_calib1_ready` `pipeline.py:513` | `_stage_calib1_run` `pipeline.py:532` | 否 | `.calib.srt` |
| 6 | `calib2` | 二次校准 | `_stage_calib2_ready` `pipeline.py:566` | `_stage_calib2_run` `pipeline.py:571` | **是** | `.calib2.srt` |
| 7 | `publish` | 发布素材 | `_stage_publish_ready` `pipeline.py:605` | `_stage_publish_run` `pipeline.py:614` | **是** | 素材文件夹 + `投稿信息.txt`（标题/10 tag/10 段时间轴/简介） |
| 8 | `package` | 成品输出 | `_stage_package_ready` `pipeline.py:638` | `_stage_package_run` `pipeline.py:693` | 否 | 交付字幕写回原片目录；确认原片在位 |

产物复用判定：`_reusable` `pipeline.py:142`、`_mark_reusable` `:159`、`_same_path` `:167`；DONE 产物丢失回退重做见 `_load` `:2231-2233`。

## 2. LINK 链与 WATCH 链

定义 `pipeline.py:87-90`：

- **CHAIN_LINK** `pipeline.py:87-88`：`download → transcribe → translate → calib1 → calib2 → publish → package`（**无 merge**；用户填链接全自动）。
- **CHAIN_WATCH** `pipeline.py:89-90`：`download → merge → translate → calib1 → calib2 → publish → package`（**无 transcribe**；目录里新出现的已有字幕/成片视频接管）。

选择规则：

- 链接任务：`add_link(url)` `pipeline.py:1689` 建 `kind="link"` 作业；`Job.chain` 取 `CHAIN_LINK`（`pipeline.py:780` 起 `Job.__init__`）。
- 目录任务：registry 同步进来的视频为 `kind="watch"`，chain 取 `CHAIN_WATCH`。
- 两条链都以 `download` 起、`package` 收；差异仅在中段：LINK 走「转录」，WATCH 走「合并」。

## 3. STAGE_LABELS / STAGE_JUMP 映射

- `STAGE_LABELS` `pipeline.py:76-79`：圆点/日志展示名（下载完成 / 智能合并 / 语音转录 / 字幕翻译 / 字幕校准 / 二次校准 / 发布素材 / 成品输出）。
- `STAGE_JUMP` `pipeline.py:81-84`：点击圆点跳转的功能页 key（`MainWindow.page_by_key`）：

| 阶段 | jump key | 目标页 |
|---|---|---|
| download | `download` | 下载 |
| merge | `merge` | 合并 |
| transcribe | `subtitle` | 字幕处理 |
| translate | `subtitle` | 字幕处理 |
| calib1 | `calib` | 校准 |
| calib2 | `calib` | 校准 |
| publish | `publish` | 发布素材 |
| package | `library` | 视频库 |

## 4. 任务状态机

状态常量 `pipeline.py:59-60`：`WAITING / READY / RUNNING / DONE / FAILED / SKIPPED`。

转移条件与触发点：

| 转移 | 条件 | 触发点（行号） |
|---|---|---|
| 初始 → `WAITING` | 新建 / 从状态文件恢复 | `add_link` `:1705-1712`；`_load` `:2220-2234` |
| `WAITING` → `READY` | `ready` 判定为真且可入队 | `evaluate` `:1835-1837`；SKIPPED 复活 `:1888-1891` |
| `READY` → `RUNNING` | 并发泵取队列项 | `_pump` `:1940-1948` |
| `RUNNING` → `DONE` | 执行体正常返回产物路径 | `_run_stage` `:1966-1971` |
| `RUNNING` → `SKIPPED` | 执行体抛 `SkipStage` | `_run_stage` `:1973-1981`；`SkipStage` 定义 `:102-113` |
| `RUNNING` → `FAILED` | 执行体抛其它异常 | `_run_stage` `:1983-1989` |
| `FAILED`/`SKIPPED` → `WAITING` | 用户重试 | `retry` `:2162-2168` |
| `RUNNING` → `READY`（重启恢复） | 崩溃重启时残留 RUNNING | `_load` `:2226-2227` |
| `READY` → `WAITING`（重启恢复） | 崩溃重启时残留 READY | `_load` `:2228-2229` |
| `DONE` → `WAITING` | 产物文件已被删（download 除外） | `_load` `:2231-2233` |

关键判定：`_next_actionable` `pipeline.py:1863-1917`——`DONE` 跳过；`SKIPPED` 仅 `optional` 且 `auto_skip=True` 时重判 ready 复活，执行体主动 `SkipStage`（`auto_skip=False`）不复活，防死循环；`RUNNING`/`FAILED` 返回 `None`（阻塞本链后续阶段）；`READY` 直接返回；`WAITING` 调 `ready`，不满足且 `optional` 则置 `SKIPPED(auto_skip)`，否则保持等待（顺序推进）。

## 5. 并发槽 1–8 实现

- 配置：`DEFAULT_WORKERS=3`、`MIN_WORKERS=1`、`MAX_WORKERS=8` `pipeline.py:97-99`；`max_workers` `:1535-1536`；钳制 `_clamp_workers` `:1571-1577`。
- 结构：FIFO 队列 `self._queue`、槽位表 `self._workers`（`(job_id, stage_key) -> Thread`）、在跑集合 `self._running` `pipeline.py:1541-1543`。
- 泵：`_pump` `pipeline.py:1919-1952`——锁内清理死线程 → 队列非空且 `len(workers) < limit` 时弹出队首、置 `RUNNING`、建 daemon 线程 `Thread(target=self._run_stage, daemon=True, name=f"stage-{key}")` 并在锁内 `start()`。**不是线程池复用，也不是信号量；每槽一个一次性 daemon 线程**。
- 单槽串行：单条 job 内部严格顺序——`_next_actionable` 每次只返回一个可执行阶段；`FAILED` 即停本链（`:1895-1896`）。多槽并发：不同 job / 不同阶段可并行；槽位上限 `max_workers`。
- ASR 全局互斥：`_ASR_LOCK = threading.Lock()` `pipeline.py:352`；转录阶段串行持锁 `:478-485`，避免并发 ASR 抢占模型/显存。

## 6. 事件驱动评估（触发点 / 轮询 / 节流）

- 三个外部事件入口：`on_files_changed` `pipeline.py:1765`、`on_stage_finished` `:1771`、`manual_evaluate` `:1775`，全部汇入 `_schedule_evaluate` `:1779-1799`。
- 评估线程：`_evaluate_loop` `:1801-1815`——合并 pending，单线程循环 `evaluate()`；无线程池。
- `evaluate` `pipeline.py:1818-1861`：`registry.refresh()` → `_sync_jobs()` → 逐 job 找下一可执行阶段入队 → 落盘节流 → `_emit_jobs()` → 自动则 `_pump()`。
- **阶段推进没有独立定时器**；事件源是目录变更 + 阶段完成回调 + 手动刷新。
- 节流：下载进度 `_set_progress` 1s 节流 `:1719-1728`；落盘 0.5s 节流 `:1855-1858`；registry 侧 watcher 800ms 去抖、轮询 5s、落盘稳定 2.0s（见 §11）。

## 7. `pipeline_state.json`：路径 / 字段 / 写入时机 / 幂等 / 损坏恢复

- 路径：`STATE_FILE = os.path.join(engine.DATA_DIR, "pipeline_state.json")` `pipeline.py:63`；`Pipeline` 构造可覆盖 `state_path` `:1532`。**生产真实文件：`D:\Agent Work\软件开发\视频工具箱\data\pipeline_state.json`，930,606 B，mtime 2026-11-27 21:54:38，属用户数据（见 ADR §生产状态文件保护）。**
- 顶层字段（`_save` `pipeline.py:2193-2199`）：`version`（`STATE_VERSION=1` `:62`）、`saved`（时间戳）、`auto`、`ai_calib`、`workers`、`dismissed`（job_id → 视频指纹）、`jobs`（job_id → job 字典）。
- 阶段子字段（`Job.to_dict` / `_load`）：`state / error / reason / out / ts / auto_skip / no_content`（实测样例见 `logs\b-0-state-sample.log`）。
- 写入时机：配置变更、入队、阶段收尾、`clear_jobs`、`retry`、`remove_job`、`close()` 强制落盘 `:1753-1755`；evaluate 路径 0.5s 节流。原子写：`engine._atomic_write` `:2201`。
- 幂等 / 崩溃恢复（`_load` `:2206-2234`）：
  - 文件缺失 → 空状态起步 `:2208-2209`；
  - 损坏（JSON 解析失败/非 dict）→ 改名 `*.broken` 备份后重建，不让程序起不来 `:2212-2214`、`:2236-2241`；
  - `RUNNING → READY`、`READY → WAITING` 重新排队 `:2226-2229`；
  - `DONE` 产物缺失（download 除外）→ 回退 `WAITING` 重做 `:2231-2233`；
  - `dismissed` 按指纹恢复 `:2217-2219`。

## 8. 失败隔离

- 单 job 某阶段 `FAILED`：`_next_actionable` 对该 job 返回 `None`，本链后续阶段不再点火（`pipeline.py:1895-1896`）；**不影响其它 job**，其它 job 照常入队并发。
- 执行体异常被 `_run_stage` 捕获为 `FAILED` 并记录 `error`，线程在 `finally` 释放槽位、补泵 `:1990-2002`，不会因单阶段崩溃卡死并发泵。
- `SkipStage`（`optional` 阶段条件不满足 / 无内容）记 `SKIPPED`，不视为失败，链继续 `:1973-1982`。

## 9. `retry` / `clear` / `remove` 确切语义

| 操作 | 方法 | 语义（行号） | 是否删文件 |
|---|---|---|---|
| `retry(jid, stage=None)` | `pipeline.py:2151-2176` | 把指定阶段（或全链）`FAILED/SKIPPED` 重置为 `WAITING`，清 error/reason；撤销 `dismissed` 隐藏；`bootstrap=False`（手动点火不再当存量）；落盘 + 广播 + 重新评估。无失败项且不传 stage 时 n=1 仅重新评估一次 | **否**，只改内存状态 + 状态文件 |
| `clear_jobs()` | `pipeline.py:1630-1657` | 清空任务进度：移除全部历史 job 记录；在跑 job 打 `_drop_after_run`，阶段跑完整条消失且不续接；全部记入 `_dismissed`（视频指纹）防下轮原地重建；返回 `(立即清理数, 延后清理数)`；队列清空 | **否**，不删下载/字幕/产物文件；仅状态记录 |
| `remove_job(jid)` | `pipeline.py:2178-2185` | 弹单条 job 记录 + 清其队列项；在跑线程由 `finally` 自行摘槽；落盘 + 广播 | **否**，不删文件 |

## 10. 配置键 `auto` / `ai_calib` / `workers`

| 键 | config.json 键 | 默认 | 读取 | 写入 / 热更新 |
|---|---|---|---|---|
| 自动执行 | `CFG_AUTO = "pipeline_auto"` `:93` | `True` `:1534` | `engine.load_config()` `_cfg` `:1553-1558` | `set_auto` `:1599-1608`：改内存 + `_set_cfg` 持久化 + 广播 `{type:"auto"}` + 打开时补评估 |
| AI 校准 | `CFG_AI = "pipeline_ai_calib"` `:94` | `True` `:1533` | 同上 `_cfg` | `set_ai_calib` `:1610-1614`：改内存 + 持久化；无广播 |
| 并发槽 | `CFG_WORKERS = "pipeline_workers"` `:95` | `DEFAULT_WORKERS=3` `:98` | `_cfg_int` `:1561-1569` | `set_workers` `:1616-1627`：钳制 1–8 + 持久化 + 广播 `{type:"workers"}` + 广播 jobs + 自动时立即补泵 |

持久化走全局 `data\config.json`（`engine.save_config` `:1580-1597`）；**不是** pipeline_state.json。

## 11. `media_registry` 目录事件如何喂给流水线

- 导入：`pipeline.py:56` `from features.library.media_registry import KIND_BY_EXT as _KIND_BY_EXT`。
- 装配（Qt 侧）：`main_window.py:1289` `MediaRegistry(use_watcher=True)` → `:1292` `Pipeline(reg)` → `:1297-1298` 挂到 `self.pipeline_registry / self.pipeline`；registry 变更回调接 `pipe.on_files_changed`；`:1330` `reg.start()`、`:1331` `pipe.manual_evaluate()`。
- 双通道感知（`media_registry.py`）：
  - watcher：`QFileSystemWatcher` + 800ms 单次 `QTimer` 去抖合并突发 `:177-191`、`:331-343`；
  - 轮询：5.0s `POLL_INTERVAL` `:56`、`QTimer` `:304-307`；
  - 落盘稳定判定：`SETTLE_SECS=2.0` `:58`、`is_stable` `:574`；
  - 扫描放后台合并式线程 `_scan_loop` `:367-371`；监听回调 `add_listener` `:78`；`refresh(force=True)` `:391`。
- 去抖：watcher 通道 800ms；轮询通道 5s；扫描本身合并 pending。
- **headless 注意**：watcher/timer 是 Qt 对象，无 QApplication / Qt 事件循环时不触发；daemon 路径需自行周期调 `registry.refresh()` + `pipeline.manual_evaluate()`（ADR §事件推送）。

## 12. Qt 页面层行为（`page.py`）

- 硬依赖：`page.py` 顶部直接 import PySide6 widgets（QtWidgets/QtGui/QtSvg）；**daemon 禁止 import 本模块**。`pipeline.py` 自身的 QObject/Signal 虽有可选 shim（L45-53），但 `:56` 传递 import registry 仍会连带加载 QtCore + shiboken6（见 §0 实测 30 个）。
- 控件与按钮（`page.py`）：
  - 链接输入 `link_edit` + `add_btn`「添加任务」`:183-186` → `_add_link` `:322`；
  - 自动开关 `auto_switch` `:190-192` → `_on_auto` `:420`；
  - `scan_btn`「立即扫描」`:193-194` → `_scan` `:363`；
  - `retry_btn`「重试失败项」`:195-196` → `_retry_all` `:349`；
  - `open_btn`「打开下载目录」`:197-198` → `_open_download_dir` `:412`；
  - `clear_btn`「清空任务进度」`:199-200` → `_clear_jobs` `:368`；
  - 并发槽 `workers_spin`（范围 1–8）`:202-206` → `_on_workers` `:408-410`；
  - 日志 `LogView("流水线日志", 130, ...)` `:232`；
  - 每条 job 卡片：阶段圆点 + `执行/重试` 按钮 `:107-110`，圆点跳转 `_jump` `:114`/`:118`。
- 状态呈现：`attach(pipe)` `:242` 绑总线消息；`_on_bus_message` `:237` 按 `jobs / auto / workers / log` 刷新；`_rebuild(jobs)` `:299` 重建卡片；日志走 bus `log` 消息。
- **页面卸载是否停止流水线：否（跨页存活）**。`Pipeline` 生命周期归 `MainWindow`（§0），页面只是 `defer(attach)` 绑定；切页不调 `pipeline.close()`，仅应用退出 `closeEvent` 收口（`main_window.py:1343-1346`）。

## 13. TS 现有 mock 影响面（B-2 退役清单候选）

| 位置 | 假位 | 调用点 / 条数 |
|---|---|---|
| `src\renderer\src\pages\PipelinePage.tsx`（112 行） | 整页静态演示：链接输入框无接线；「添加任务」`toast('演示界面')` `:29-35`；自动开关本地 `useState(true)` `:8`；日志本地 `PIPE_LOGS` `:9`；三个操作按钮 toast 占位 `:45-57`；任务卡遍历 `PIPELINE_JOBS` `:63-100`；日志 `LogView` `:105` | 唯一渲染点：`legacy-pages.tsx:12,24` |
| `src\renderer\src\app\legacy-pages.tsx` | legacy 登记：`id:'pipeline'`、`navLabel:'流水线'`、`icon:'sync'`、`order:50`、`section:'bottom'`、`render: <PipelinePage/>` `:14-26`；import `:12` | 注册表消费 `getLegacyPageDefinitions()` |
| `src\renderer\src\data\mock.ts` | `BG_PAGES` pipeline 条目 `:19`；`PIPE_LOGS` 8 条 `:23-32`；`StageState` 联合 `:51`；`PipelineJob` 接口 `:53-59`；`PIPELINE_JOBS` 3 条作业 `:61-100` | 仅 `PipelinePage.tsx:3` 引用 `PIPE_LOGS/PIPELINE_JOBS` |
| `src\renderer\styles\pages.css` | `job-card` `:26-34`、`job-head` `:35`、`job-name` `:36`、`job-status` `:37`、`job-stages` `:38`、`stage-link` `:39-40`、`stage-connector` `:41` | 作业卡布局 |
| `src\renderer\styles\components.css` | `stage-dot` 五态 `:394-406`、`sd-label` `:407`、`stage-wrap`/`sd-text` `:408-409` | 阶段圆点 |

- 影响面：除上述外无其它 `pipeline/PIPELINE/JOB` 引用（grep 全 `renderer/src` 仅命中 `PipelinePage` 与 `legacy-pages`）。
- 退役时同步处置：`PipelinePage.tsx` 整页替换为 features 积木；`legacy-pages.tsx` 删 pipeline 登记行；`mock.ts` 删 `PIPE_LOGS/PIPELINE_JOBS/StageState/PipelineJob` 与 `BG_PAGES` 条目；CSS 中 pipeline 专属类随新组件重写（旧类若无其它消费者则删）。

## 14. fake-stages 可 monkeypatch 切点（不改 `pipeline.py`）

每个 `StageDef.run` 是模块级函数引用（`STAGES` 表 `pipeline.py:747-768`）。测试/daemon `--fake-stages` 模式可在**导入后、实例化前**替换 `STAGE_BY_KEY[key].run` 或对应模块级函数，无需改源文件。

| 阶段 | 干净切点（模块级 / 方法） | 切点质量 | 说明 |
|---|---|---|---|
| download | `pipeline._stage_download_run` `:328`（内部分派 `_download_link_run_job` `:1004` / `_download_link_run` `:1050`） | 有切点 | 链接/目录两分支在 run 内部分派；替换 `run` 整体最干净；细分可替 `_download_link_run_job` |
| merge | `pipeline._stage_merge_run` `:412` | 干净 | 单一切点 |
| transcribe | `pipeline._stage_transcribe_run` `:470`（底层 `_run_transcribe_api` `:445`） | 干净 | 替 run 或替 API 封装均可 |
| translate | `pipeline._stage_translate_run` `:503`（行级 `_translate_srt_file` `:1400`） | 干净 | 替 run；需要假字幕文件可只替 `_translate_srt_file` |
| calib1 | `pipeline._stage_calib1_run` `:532` | 干净 | 单一切点 |
| calib2 | `pipeline._stage_calib2_run` `:571` | 干净 | 单一切点 |
| publish | `pipeline._stage_publish_run` `:614` | 干净 | 单一切点 |
| package | `pipeline._stage_package_run` `:693` | 干净 | 单一切点 |

- 通用替换点：`STAGE_BY_KEY[key].run = fake_fn`（`STAGE_BY_KEY` `:769`）；假实现签名 `(job, ctx) -> out_path`，返回产物路径或抛 `SkipStage`，与真实执行体同契约。
- ready 判定（`*.ready`）一般**不需要**替换：假阶段若要绕过输入条件，可在 fake run 内自建夹具产物；若需强制就绪，可同样替换 `sd.ready`。
- 无干净切点的阶段：**未发现**。唯一注意：download run 内部按 `job.kind` 分派两个子函数，替换 run 整体时不要漏目录分支语义；B-1 测试夹具按链接 / 目录两类分别造样例。

## 15. 八阶段真实外部工具 / 网络依赖（供 B-3「真实外网 0 请求」证明）

| 阶段 | 本地工具 | 网络 / 外部服务 | 代码位置 |
|---|---|---|---|
| download | ffmpeg（封面/封装）、yt-dlp 本地二进制 | **外网**：视频站点下载（URL 拉流/CDN）；代理/ cookies；`ai_detect_language` 可能走 AI | `_run_ytdlp` `:945`、`_ytdlp_with_retry` `:967`、`_fetch_subs_for_job` `:1185` |
| merge | ffmpeg / ffprobe 本地 | 无 | `_stage_merge_run` `:412` |
| transcribe | ffmpeg 抽音频；ASR 引擎 | 按配置：本地模型 或 远端 ASR 端点 | `_run_transcribe_api` `:445`、`_stage_transcribe_run` `:470` |
| translate | 无 | **外网**：bing 翻译端点 `_bing_translate_lines` `:1310`；google gtx 兜底 `_google_translate_lines` `:1264`；请求 `_gt_request` `:1245` | `_translate_srt_file` `:1400` |
| calib1 | 校准脚本 `CALIB_SCRIPT` `:68`（本地） | AI 校准：LLM 网络调用（`calib_ai_run` / `calib_ai_chat`，base_url/api_key/model） | `_stage_calib1_run` `:532` |
| calib2 | 同上本地脚本 | 同 AI LLM 网络 | `_stage_calib2_run` `:571` |
| publish | 本地字幕解析/文件写 | AI chat 生成标题/tag/章节（`generate_material(chat=...)`，缺省 `calib_ai_chat`）；规则兜底补足 tag 数量 | `_stage_publish_run` `:614`；`publish_material.py:290-309` |
| package | ffmpeg 封面、本地文件拷贝 | 无 | `_stage_package_run` `:693` |

B-3 外网证明口径：fake-stages 下 download/transcribe/translate/calib1/calib2/publish 全部替换为本地夹具，merge/package 仅本地 ffmpeg；需同时证明「未对生产状态起 daemon」（ADR §生产状态文件保护 §4）。

## 16. 与冻结方向的冲突点自查（V 编号，供 ADR 核对）

- **V1（无冲突）**：`Pipeline` 可被 daemon 直接包装，状态机/并发/持久化均在类内，无需复制。
- **V2（需注意，非冲突）**：传递依赖 registry 在本机拉 `PySide6.QtCore + shiboken6`；daemon 不 import `page.py` 即可避开 QtWidgets/QtGui/QtSvg。QtCore 绑定在无 QApplication 下仅加载模块、不建事件循环；headless 下 watcher/timer 不触发，评估需 daemon 自持周期 tick（ADR §事件推送）。
- **V3（需注意，非冲突）**：`Pipeline` 构造即 `_load()`（`:1549`），若状态路径指向生产文件会读入真实 232 条作业；daemon 必须经 `state_path` 指向临时文件，且默认值仍指生产 `STATE_FILE`（与 Qt 同源），测试禁止用默认值。
- **V4（无冲突）**：`close()` 只停发声/停点火并落盘，不强制杀在跑线程（`:1740-1762`）；daemon `quit` 语义应在此基础上补单实例锁回收与进程退出，不改变 `Pipeline` 内部语义。
- **V5（无冲突）**：配置持久化在全局 `config.json`，与状态文件分离；daemon 的 `setAuto/setWorkers` 走既有 `set_auto/set_workers`，不另建第二份配置。
