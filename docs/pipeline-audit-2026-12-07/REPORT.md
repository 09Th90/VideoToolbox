<!-- @version 4.22.5 -->

# 视频工具箱「流水线」深度审计报告

- 审计日期：2026-12-07
- 审计对象：VideoToolbox 4.20.5 流水线（Python daemon + TS supervisor + IPC/preload + 渲染 UI + 生产状态）
- 代码根：`D:\Agent Work\软件开发\视频工具箱`（Python）、`D:\Agent Work\软件开发\视频工具箱-TypeScript`（TS）
- 运行环境：Windows、Python 3.12.10、Node 24.22.3
- 生产状态指纹：`pipeline_state.json`，SHA256 `6CD06B04643EE51C6D9D3222EC767EAF1ECDB371145EF96ADF621B0396E3D023`，125,952 B，mtime/saved `2026-12-03T14:41:30`

**一句话结论：流水线的编排骨架在假阶段下是通的，9 个 op 都能调用；但“状态可信度”和“崩溃后自恢复”这两个生产底线没有守住——生产副本 19 张卡全部显示“已完成”，其中 12 条原生状态并不是完成；daemon 崩溃后还可能被残留锁挡住，无法自动重启。**

---

## 0. 结论摘要

### 0.1 严重度清单

| 级别 | 编号 | 问题 | 直接影响 |
|---|---|---|---|
| P0 | P0-1 | Job 总状态映射错误：任意阶段 done 就判整条 done | 未完成任务显示“已完成”，进度 100% 与 1/7、2/7 自相矛盾 |
| P0 | P0-2 | 崩溃重启竞态：死亡 PID 被误判存活，残留锁拒绝新实例 | 崩溃后可能起不来；supervisor 出现未处理 Promise rejection |
| P1 | P1-1 | 下载目录来源分裂：UI 读 TS config，Python 读 settings/config | `D:\原片` 真实存在，UI 仍提示“未配置下载目录” |
| P1 | P1-2 | 等待/存量任务没有逐条“执行”入口 | 自动关闭或任务停滞时，用户无法手动点火 |
| P1 | P1-3 | 验收测试与当前 UI/导航脱节 | shots 1/4、IPC 12/13、plug 失败，文档却称全绿 |
| P2 | P2-1 | retry 语义与契约不一致 | `retried` 恒为 1；已有任务的 waiting 阶段返回 `ok:false` |
| P2 | P2-2 | 协议边界过松 | 缺 requestId 回 null、错误版本/额外参数被接受、`[]` 直接崩 daemon |
| P2 | P2-3 | `quit.saved` 固定 true | 落盘失败也声称已保存 |
| P2 | P2-4 | 失败态同时显示“守护不可用”和“暂无任务” | 用户无法判断是没任务还是服务坏了 |
| P2 | P2-5 | 生产状态是陈旧的“幽灵任务” | 19 条目录全不存在、42 个 done 产物缺失 |
| P3 | P3-1 | 只跑了 `--fake-stages`，未验证真实媒体阶段 | 编排可信，但真实下载/ASR/翻译/校准/发布/打包质量未验证 |

### 0.2 已经确认可用的部分

- 9 个冻结 op 均可调用并返回成功信封：`status / addLink / retry / clear / scan / setAuto / setWorkers / start / quit`。
- 假阶段全链可推进到终态；`start({igniteExisting:true})` 能点火存量任务。
- 并发槽有效：`workers=1` 实测最大 running=1；`workers=4` 实测最大 running=4。
- 运行中清空有效：`clear` 返回 `now=7, deferred=1`，正在跑的任务跑完后被移除，最终 jobs=0、running=[]。
- 单实例保护、损坏状态备份、陈旧锁回收、quit 退出码 0 / 锁释放，均有实测。
- 渲染层能正常渲染成功态、空态、失败态和生产副本；事件流与日志平面可用。
- 三套流水线自动化测试通过：`python.test.ts` 6/6、`daemon.test.ts` 20/20、`e2e.test.ts` 7/7。

---

## 1. 测试范围与方法

### 1.1 覆盖范围

| 层 | 覆盖内容 | 方法 |
|---|---|---|
| Python daemon | 9 op、握手、状态/日志事件、锁、恢复、并发、协议边界 | 真 daemon + 临时数据根 + `--fake-stages` |
| Python Pipeline | 链推进、retry、clear、scan、start、持久化、状态语义 | daemon 驱动 + 预置状态夹具 |
| TS supervisor | 启动、ready 握手、退出码分类、重启、dispose | 真 supervisor + 真 daemon；崩溃注入 |
| IPC/preload | `pipeline:command`、`pipeline:state`、`pipeline:log` | 现有 `daemon.test.ts` / `e2e.test.ts` |
| 渲染 UI | 成功/空/失败/打开目录/生产副本 | 隔离 Electron + 临时 userData + 真 daemon |
| 生产状态 | 19 条任务、配置、目录/产物存在性 | 只读复制；未写生产 |
| 自动化门禁 | python/daemon/e2e/ipc/shots/plug | 原脚本重跑并留日志 |

### 1.2 没有覆盖的范围

- 真实下载（YouTube/yt-dlp 网络）、真实 ASR、真实翻译、真实字幕校准、真实发布、真实打包的产物质量与超时。
- 打包后的安装器、代码签名、自动更新。
- 多用户/权限隔离、恶意输入的安全边界。
- 真实生产 daemon 长时间运行（本次未在生产根启动 daemon）。

### 1.3 生产保护

所有会写状态的测试都使用 `%TEMP%` 下的临时数据根或生产状态副本；没有在生产根启动 daemon，也没有改 `D:\Agent Work\软件开发\视频工具箱\data\pipeline_state.json`。审计结束时生产状态 SHA256 仍为 `6CD06...D023`，mtime 仍为 2026-12-03，生产 `data` 下没有 `pipeline_daemon.lock/crash.json`。

---

## 2. 自动化测试结果

| 测试 | 结果 | 说明 |
|---|---|---|
| `python.test.ts` | **6/6 PASS** | 握手、status、9 op、RUNNING→READY 恢复、单实例、fake×生产状态拒绝、隔离指纹 |
| `daemon.test.ts` | **20/20 PASS** | 握手、req-resp 关联、state 差分、日志、退出码 1/2/3/0、重启上限、dispose、argv 白名单 |
| `e2e.test.ts` | **7/7 PASS** | B-3-1 入队推进、B-3-2 失败重试、B-3-3 清空、B-3-4 落盘、B-3-5 重启幂等、B-3-6 单实例、B-3-7 quit 收口 |
| `ipc-contract.test.ts` | **12/13，1 FAIL** | 失败在 `ipc-contract.test.ts:563`：期望 `webContents.send(...maximized)` 1 次，实际 0；实现已改 `sendToWindow(mainWindow, WINDOW_EVENT_CHANNELS.maximized)`，属测试漂移 |
| `electron-pipeline-shots.js` | **1/4 PASS** | success PASS（1 卡、8 done 点）；empty/failed/nav FAIL，原因见下 |
| `pipeline-plug-test.mjs` | **未完成** | EBUSY：运行中的 Electron 占用 `userData/Network/Cookies`；最终重建在临时副本里找不到 `tsc` |

### 2.1 shots 的三处过时断言

| 模式 | 当前实现 | 测试仍期望 | 结果 |
|---|---|---|---|
| empty | `.pp-empty-line`：“暂无任务：下载目录里出现视频后会自动建卡” | `.pp-empty-title`：“当前没有任务” | 超时 FAIL |
| failed | `.pp-banner`：“流水线守护不可用…” | `.pp-empty-title` + “重试连接”按钮 | 超时 FAIL |
| nav | 10 页：首页/视频处理/视频库/实时字幕/字幕处理/字幕编辑/流水线/AI 托管/自动化/设置 | 7 页 | `导航数=10，期望 7` FAIL |

success 模式仍能通过：1 张卡、8 个 done 点、截图 2720×1800、201,981 B。说明“能渲染”没问题，坏的是验收脚本的选择器和页数假设。

### 2.2 测试门禁的整体判断

- 流水线核心（Python/daemon/e2e）是绿的。
- UI 验收（shots）和跨模块契约（IPC）是红的。
- `plug` 是环境阻塞，不是产品功能失败；但它会让“27 项全绿”的报告失真。
- Round8 B-3 报告声称“7 页导航、三态截图 PASS、27 项回归全绿”，与当前实际不符——流水线验收测试没有随 Round8 之后的导航/选择器演进维护。

---

## 3. 九个 op 手工验证

以下结果来自临时数据根 + 真 daemon + `--fake-stages`；启动耗时约 250–450 ms。

| op | 正常路径 | 边界/异常 | 判定 |
|---|---|---|---|
| `pipeline.status` | 返回 auto/workers/running/jobs 全量快照；初始 0 job | 额外 params 被接受；`version:"9.9.9"` 被接受；缺 requestId 回 `requestId:null` | 基本可用，协议校验缺失 |
| `pipeline.addLink` | 合法 https 链接建 job；同链接在 WAITING/READY/RUNNING 时复用 jobId | `ftp://`→`invalid-url`；空 URL→`invalid-request`；缺 url→`invalid-url`；done 后重复提交 sameId 但 `existing:false`（符合“仅 WAITING/READY/RUNNING 才算 existing”） | 功能可用，错误码不统一 |
| `pipeline.retry` | 失败阶段可重置并重跑（e2e B-3-2 通过） | 不存在 job→`job-not-found`；两个 failed 阶段都重置但 `retried:1`；已有 job 的 waiting 阶段→内层 `ok:false,retried:0` | 语义与契约不一致 |
| `pipeline.clear` | 空闲 `now=1,deferred=0`；运行中 `now=7,deferred=1`；最终 jobs=0 | `removed` 事件包含被删 jobId | 通过 |
| `pipeline.scan` | 空目录 0；放入 `Probe Video/Probe Video.mp4` 后建 1 条 watch job，dir/video 正确 | auto=false 时 job 停在 waiting；auto=true + start 后跑完 | 通过 |
| `pipeline.setAuto` | false/true 均生效，state 差分含 `auto` | 缺 `flag` 时默认 false（契约要求必填，建议收紧） | 基本通过 |
| `pipeline.setWorkers` | 1–8 生效；`workers=1` 最大 running=1，`workers=4` 最大 running=4 | 0/9/3.5/"4"/None 均 `workers-out-of-range` | 通过 |
| `pipeline.start` | 空任务 0；`igniteExisting:true` 可点火存量并跑完 | auto=false 时只评估不执行；UI 没有入口 | API 通过，产品入口缺失 |
| `pipeline.quit` | 退出码 0；lock 释放；可再次启动 | state-file 指向目录时仍返回 `saved:true`，实际没写盘 | 收口流程通过，saved 语义错误 |

### 3.1 并发与事件

- `workers=1` + 8 条慢链：最大 running=1；运行中 clear 返回 `now=7,deferred=1`；3 秒后 jobs=0、running=[]。
- `workers=4` + 8 条慢链：最大 running=4。
- `pipeline:state` 的 seq 严格递增；空闲 2.5 秒无心跳；clear 后 `removed` 含被删 jobId。
- 损坏状态文件：生成 `.broken` 备份，daemon 正常启动，jobs=0。
- 陈旧锁 pid=999999：回收并重占；外部存活进程（pwsh）锁：因镜像不是 python，按陈旧回收。

---

## 4. 生产现状

### 4.1 状态文件

| 项 | 值 |
|---|---|
| 路径 | `D:\Agent Work\软件开发\视频工具箱\data\pipeline_state.json` |
| SHA256 | `6CD06B04643EE51C6D9D3222EC767EAF1ECDB371145EF96ADF621B0396E3D023` |
| 大小 / mtime | 125,952 B / 2026-12-03 14:41:30 |
| auto / workers | true / 5 |
| job 数 | 19，全部 `watch` |
| dismissed | 247 |
| 原生状态 | 已完成 7；素材缺失 3；等待文件 8；进行中：字幕校准 1 |
| 目录存在 | 0/19 |
| 视频存在 | 0；16 条缺失、3 条为空 |
| 阶段状态 | done 83、waiting 41、skipped 8、running 1 |
| done 产物 | 42 个缺失、41 个存在 |
| 混合 done+waiting 的任务 | 12 |

### 4.2 只读副本的 UI 实测

把生产状态复制到临时数据根，并将 RUNNING/READY 降为 WAITING 以防测试触发执行；启动真 daemon 后渲染：

- 卡片数：19
- `statusCounts`：`{"已完成": 19}`
- 进度分布：10 张 `5/7 阶段完成`、8 张 `1/7 阶段完成`、1 张 `2/7 阶段完成`
- 所有卡片状态文案都是“已完成”，进度条都按 done 判 100%

![生产状态副本：19 张全部“已完成”，但进度只有 1/7、2/7、5/7](evidence/ui-prodcopy.png)

这张图就是 P0-1 的直观证据：状态说“完成”，阶段轨道说“只完成了 1/7 或 5/7”。

> 说明：副本把 1 条 RUNNING 降成了 WAITING 以防跑；真实启动时 `_load` 会把它改回 READY，因此真实 UI 可能是 18 张“已完成”+1 张“就绪”，但 3 条素材缺失 + 8 条等待文件仍会被误判为 done。核心问题不变。

### 4.3 为什么 19 条会全绿

daemon 的 `_job_status` 只按固定优先级取第一个命中的状态：

```text
running → failed → ready → done → skipped → waiting
```

只要链上有任意一个 `done`，整条任务就返回 `done`。生产 19 条任务的 `download` 阶段全部是 `done`，所以 19 条全部变成 `done`。它没有看：

- `download done` 但 `video` 不存在 → Qt 会返回“素材缺失（原视频已不在下载目录）”；
- 还有阶段没完成 → Qt 会返回“等待文件”；
- 有阶段在跑 → Qt 会返回“进行中：字幕校准”。

契约 `JobStatus` 明确要求“对齐 Qt status_text 口径”，Qt 的 `status_text()` 在 `pipeline.py:833-860` 已经实现了正确逻辑；daemon 没有复用这套语义。

### 4.4 生产目录与“幽灵任务”

`D:\原片` 真实存在，但审计时只有 6 个 2026-12-07 19:09–19:28 新建的目录和 1 个 2026-12-04 的 `哈 被狗配了.avi`；19 条旧任务的 `dir` 一个都不存在。状态文件停在 12-03，12-07 的新下载没有进入这 19 条任务。

这说明当前 19 条是历史遗留的“幽灵任务”：不能继续跑，也没有被清理。UI 仍把它们当“已完成”展示，用户会误以为历史任务都成功了。

---

## 5. 关键缺陷

### P0-1 Job 总状态映射错误

**证据链**

1. 生产副本 daemon 快照：19 条全部 `done`，但 `native_vs_mapped` 有 12 条不一致（3 条素材缺失、8 条等待文件、1 条进行中）。
2. 独立 retry 探针：`download=done`，其余 6 个阶段全 `waiting`，daemon 仍返回 `status:"done"`。
3. UI 生产副本：19 张卡状态“已完成”，进度 10×5/7、8×1/7、1×2/7，进度条 100%。

**影响**

- 用户无法从 UI 判断哪些任务真的完成、哪些缺素材、哪些还在等文件。
- “重试失败项”不会覆盖这些被误判为 done 的任务；它们既不会重跑，也不会被标记失败。
- 任何依赖 `pipeline.status` 的自动化（日报、清理、通知）都会把 12 条未完成任务当完成。

**建议修法**

在 daemon 中实现与 Qt `status_text()` 等价的状态推导，而不是对阶段集合做优先级投票：

1. 有 `running` → `running`；
2. 有 `failed` → `failed`；
3. 有 `ready` → `ready`；
4. `download done` 且 `video` 为空/不存在 → 用一个明确的“素材缺失”状态（契约目前只有六态，需要扩展或加 `reason` 字段）；
5. 不是所有阶段都 done/skipped → `waiting`；
6. 全 done/skipped → `done`；若有 `no_content` 型 skipped，返回 `skipped` 或带原因的 done；
7. `bootstrap` 且未开始 → 存量态。

如果契约坚持六态，至少把“素材缺失/等待文件”映射为 `waiting`，绝不能映射为 `done`；UI 再用 `reason` 或新字段展示具体原因。

### P0-2 崩溃重启竞态

**现象**

同一段 `[]` 非对象 JSON 崩溃注入，连续 6 次 supervisor + 真 daemon 重启：

- 5 次成功：`state=ready`、`restarts=1`、新 pid 生效；
- 1 次失败：`state=failed`、错误“另一个流水线 daemon 实例正在运行（单实例冲突，退出码 2）”、`unhandled` 捕获到 `PipelineDaemonError`。

此前另一组 2 次中也有 1 次失败；合计 8 次出现 2 次失败。

**根因**

`_pid_alive` 只在 `OpenProcess` 失败且 `GetLastError()==87` 时判死；实测已退出 PID 返回 `ERROR_INVALID_HANDLE=6`，被误判为“存活”。随后 `_pid_exe_name` 返回 `None`，`_Lock.acquire` 在“pid 存活但镜像未知”时保守返回 `conflict`，新 daemon 以退出码 2 拒绝启动。

**放大因素**

`handleClose` 中：

```ts
const previous = this.activeReady ?? Promise.resolve()
this.activeReady = previous.then(
  () => this.startCycle(),
  () => this.startCycle()
)
```

`startCycle()` 的 rejection 没有被 `.catch`，`activeReady` 变成一个 rejected promise；probe 里直接出现未处理 rejection。Electron 主进程在 Node 默认 `--unhandled-rejections=throw` 下存在崩溃风险。

**建议修法**

- `_pid_alive`：把 `ERROR_INVALID_HANDLE(6)` 也当作“不存在”；或者更稳地使用 PID + 进程创建时间 + 镜像名三元组。
- `_Lock.acquire`：`old_exe is None` 时不要直接 conflict；先判断 PID 是否真的存在（可用 `GetProcessTimes`/`WaitForSingleObject(0)`），无法确认时才保守。
- `handleClose`：`activeReady = ...catch(err => { this.currentState='failed'; ... })`；不要让 rejected promise 悬挂。
- 启动失败后清理 `activeReady`，允许下一次命令重试。
- 增加“崩溃 20 次连续重启”自动化，作为 release gate。

### P1-1 下载目录来源分裂

流水线页的 `openDownloadDir/browseDownloadDir/downloadDir` 读的是 TS `config.values.dirs.download`（`usePipelineWorkspace.ts:287-310,320`），而 Python daemon 的 `download_root()` 读 `engine.get_saved_download_dir()`（Python `data/config.json` 的 `download_dir`）。当前：

- TS `userData/config.json`：`dirs.download=""`
- TS `userData/settings.json`：`dirs.download="D:\原片"`
- Python `data/config.json`：`download_dir="D:\原片"`

所以 `D:\原片` 明明存在，UI 仍提示“未配置下载目录 / 请先在设置中指定下载目录”。`feature.json` 已经声明 `settings: ["dirs.download"]`，但页面没有走 `settings:get`，而是直接读 ConfigProvider 的 TS 配置。

**影响**：打开目录、浏览目录与 Python 实际扫描根不一致；用户无法从流水线页定位真实下载目录；后续如果做“在文件夹中显示产物”，也会指错根。

**建议**：流水线页统一通过 `settings:get` 读取 `dirs.download`，或由主进程提供一个“Python 设置”桥；不要直接读 TS config。短期至少在 `openDownloadDir` 为空时回退到 Python 设置。

### P1-2 等待/存量任务没有逐条“执行”入口

`usePipelineWorkspace` 定义了 `start()`（调用 `pipeline.start`），但 `page.tsx` 从未使用；`TaskCard` 只在 `job.status === 'failed'` 时显示“重试”。结果是：

- 自动流水线关闭时，waiting/ready 任务没有按钮；
- 存量任务（bootstrap）没有“执行”；
- 生产 8 条“等待文件”任务在 UI 上没有任何操作入口；
- 用户只能打开自动开关或点“立即扫描”，无法对单条任务手动点火。

Round8 B-2 报告第 62 行明确把“手动点火”写成页面行为，但当前实现没有这个入口——这是功能/文档漂移，不只是“未实现”。

`pipeline.start` 在 daemon 侧是有效的：`start({igniteExisting:true})` 能点火存量任务并跑完；`pipeline.retry` 无 stage 也能强制评估一次。问题是 UI 没暴露。

**建议**：waiting/ready/bootstrap 卡片增加“执行/重试”按钮；工具栏增加“执行全部等待项”；失败卡片保留“重试”。

### P1-3 验收测试与当前 UI/导航脱节

已在上文列出：shots 1/4、IPC 12/13、plug 环境失败。这里补充影响：

- `electron-pipeline-shots.js` 仍按 7 页导航写死；当前 10 页，nav 必失败。
- empty 仍找 `.pp-empty-title`/`.pp-empty-text`；当前空态是 `.pp-empty-line`。
- failed 仍找 `.pp-empty` + “重试连接”；当前是 `.pp-banner`，且没有“重试连接”按钮。
- IPC 断言仍找 `webContents.send(...maximized)`；实现已改为 `sendToWindow`。
- `plug` 在 app 运行时复制 `userData/Network/Cookies` 必 EBUSY；finally 重建又因临时副本没有 `tsc` 失败。
- `docs/round8/b-3-report.md:15-16` 声称“三态 4 张截图全 PASS、27 项回归 27 pass”；当前实际是 shots 1/4、IPC 12/13、plug 失败。

**建议**：选择器用 `data-testid` 或稳定 class；导航数从注册表读；IPC 断言跟实现同步；plug 测试在 app 关闭时跑，或复制 userData 时跳过 Cookies/Network；CI 区分“产品失败”和“环境失败”。

### P2-1 retry 语义

`pipeline.retry` 的 `retried` 由 `1 if ok else 0` 固定生成（`_pipeline_daemon.py:450`），而 `Pipeline.retry` 实际会把所有 FAILED/SKIPPED 阶段重置为 WAITING，并返回 bool。实测两个 failed 阶段都重置，`retried` 仍是 1。契约要求 `retried` 是“被重置为 WAITING 的阶段数”。

另外，`retry(jobId, stage="calib2")` 对存在但阶段为 waiting 的任务返回内层 `ok:false,retried:0`；契约说 `ok:false` 仅代表 jobId 不存在。调用方会误判任务丢失。

**建议**：daemon 返回实际 `n`；`ok` 表示“job 是否存在/请求是否被接受”，不要用 `ok` 表示“有没有阶段被重置”；契约与实现二选一统一。

### P2-2 协议边界

实测：

- 缺 `requestId`：daemon 返回 `requestId:null, ok:true`，不符合 RequestId 必填；
- `version:"9.9.9"`：被接受，响应回 `1.0.0`；
- 额外 params：被接受，违反 `additionalProperties:false`；
- 非对象 JSON `[]`：`AttributeError: 'list' object has no attribute 'get'`，退出码 1，写 `pipeline_daemon.crash.json`，锁保留。

**影响**：一行坏帧就能让 daemon 崩溃并留下锁，和 P0-2 叠加；客户端无法关联 null requestId 的响应；版本/参数错误被静默吞掉。

**建议**：帧解析后先校验 object/version/requestId/op/params；缺 requestId 回 `invalid-request`；非对象帧回错误并继续，不抛到主循环外；对 params 做 schema 白名单。

### P2-3 quit.saved 固定 true

`pipeline.quit` 直接返回 `{"saved": True}`，但 `Pipeline._save()` 会吞掉写盘异常。实测把 `--state-file` 指向一个目录，quit 仍返回 `saved:true`、exit=0，实际 `stateFileExists=false`。

**建议**：`_save` 返回 bool 或抛错；quit 的 `saved` 反映真实结果，失败时回 `ok:false` 或 `saved:false + error`。

### P2-4 失败态文案矛盾

失败态 UI 同时渲染：

- `.pp-banner`：“流水线守护不可用：Python 根目录不存在…；可点「立即扫描」重试。”
- `.pp-empty-line`：“暂无任务：下载目录里出现视频后会自动建卡”

用户看到“服务坏了”和“没任务”两条矛盾信息；且没有独立的“重试连接”按钮，只有工具栏“立即扫描”。

**建议**：`conn=failed` 时隐藏空态引导，改为错误态 + “重试连接”按钮；不要同时渲染 empty 文案。

### P2-5 生产状态陈旧 / 幽灵任务

19 条任务全部是 `watch`，但 19 个 `dir` 都不存在，16 个 `video` 缺失、3 个为空；83 个 done 阶段中 42 个产物缺失。状态文件停在 12-03，12-07 的新目录没有进入状态。

这不是单个代码 bug，而是“历史状态 + 目录迁移/删除”叠加后的数据现状。它让 UI 看起来有很多任务，实际上都不能继续。建议提供“清理失效任务/重新扫描”入口；清理前先按 Qt 语义显示素材缺失/等待文件，不要显示“已完成”。

### P3-1 真实阶段覆盖缺口

所有全链、并发、恢复探针都用 `--fake-stages`；e2e 也是假阶段。已经验证的是编排、状态、并发、协议、UI，未验证：

- 真实下载（网络、yt-dlp、分片、字幕）；
- 真实 ASR（模型、耗时、失败重试）；
- 真实翻译/校准（API 配额、超时、错误）；
- 真实发布/打包（产物完整性、路径、清理）。

**建议**：增加 staging 冒烟：本地短视频 + 真实 download/merge/package，ASR/翻译用本地 stub 或显式配额开关；记录每阶段产物、耗时、失败重试。不要用假阶段结果宣称“全链质量通过”。

---

## 6. 修复优先级建议

| 顺序 | 动作 | 理由 | 验收 |
|---|---|---|---|
| 1 | 修 P0-1 状态映射 | 生产状态不可信，影响所有 UI/自动化 | 用生产副本/夹具断言：download done + waiting → waiting；video 缺失 → 素材缺失；全 done → done；bootstrap → 存量态 |
| 2 | 修 P0-2 锁/重启 | 崩溃后可能起不来，且有未处理 rejection | 连续 kill -9/`[]` 崩溃 20 次，全部自动 ready；无 unhandled；锁 pid 正确 |
| 3 | 修 P1-1 下载目录来源 | 用户无法打开真实下载目录 | UI 显示 `D:\原片`，打开/浏览成功；与 Python `download_root()` 一致 |
| 4 | 补 P1-2 手动执行入口 | 等待/存量任务目前无法操作 | waiting/ready/bootstrap 卡片有“执行”；点击后状态推进 |
| 5 | 修 P1-3 测试门禁 | 回归不绿，无法防回归 | shots 4/4、IPC 13/13、plug 可重复跑；CI 绿 |
| 6 | 修 P2-1/2/3/4 | 契约/协议/回执/错误态一致性 | retry 计数准确；坏帧不崩；quit.saved 真实；失败态不再显示空态 |
| 7 | 清理 P2-5 幽灵任务 | 生产 UI 减负 | 清理后 19 条失效任务不再显示，或明确标记“素材缺失/等待文件” |
| 8 | 补 P3-1 真实阶段冒烟 | 验证真实媒体质量 | staging 用例通过，产物可播放/可校验 |

**不建议**先做功能扩展（新阶段、新页面）——在 P0 修好之前，任何新功能都会继承“done 误判”和“崩溃起不来”的问题。

---

## 7. 非缺陷/已核实项

- `STAGE_JUMP.merge → 'download'` 不是缺陷：当前 TS 的 `merge` 是 `download` 宿主页上的 panel，不是独立导航页；跳到 `download` 能到达合并面板。此前 inventory 写“合并页”是旧口径。
- `addLink` 对 done 任务重复提交返回 `existing:false`、sameId，符合契约“仅 WAITING/READY/RUNNING 才算 existing”；不是 bug。
- `pipeline.start` 在 auto=false 时只评估不执行，是预期行为；配合 `setAuto(true)` 或 `igniteExisting` 才会跑。
- 单实例锁对“外部存活进程（pwsh）”按陈旧回收，是当前设计（镜像不是 python），不是误删本 daemon 锁。

---

## 附录 A：证据索引

| 文件 | 内容 |
|---|---|
| `findings.json` | 机器可读的 11 条结论（级别/证据/代码位置/建议） |
| `evidence/production-summary.json` | 生产状态只读摘要：19 job、目录/视频/产物、原生状态、配置、SHA |
| `evidence/daemon-probe-1.json` | 全 op、生产副本映射（19 done / 12 mismatch）、损坏状态、锁、quit |
| `evidence/daemon-probe-2.json` | 协议边界、非对象 JSON 崩溃、并发/延迟清空 |
| `evidence/daemon-probe-3.json` | 硬杀恢复、EOF、RUNNING 恢复、ignite |
| `evidence/daemon-probe-5.json` | scan 发现、start 点火、慢链 workers=1/4、clear deferred |
| `evidence/ui-empty.json` / `ui-empty.png` | 空态：`.pp-empty-line`“暂无任务…” |
| `evidence/ui-failed.json` / `ui-failed.png` | 失败态：banner + 空态文案矛盾，无重试连接 |
| `evidence/ui-prodcopy.json` / `ui-prodcopy.png` | 生产副本 19 卡全“已完成”，进度 1/7、2/7、5/7 |
| `evidence/ui-open.json` / `ui-open.png` | “未配置下载目录”，尽管 `D:\原片` 存在 |
| `evidence/shots-sidecar.json` / `shots-success.png` | 官方 shots 的 success 证据；empty/failed/nav 见日志 |
| `logs/test-python.log` | 6/6 |
| `logs/test-daemon.log` | 20/20 |
| `logs/test-e2e.log` | 7/7，B-3-1..7 |
| `logs/test-ipc.log` | 12/13，失败断言与行号 |
| `logs/test-shots.log` | success PASS，empty/failed/nav FAIL 的完整错误 |
| `logs/supervisor-restart-race.log` | 6 次崩溃重启，1 次 already-running + unhandled |
| `logs/dead-pid-lock-probe.log` | 12/12 死亡 PID 误判 + 残留锁 conflict |
| `logs/retry-semantics.log` | 两个 failed 阶段重置但 retried=1；waiting 阶段 ok=false |
| `logs/protocol-boundary.log` | 缺 requestId、错误版本、额外参数、非对象 JSON |
| `logs/quit-saved-probe.log` | state-file 为目录时 quit.saved=true 但未写盘 |
| `logs/probe1-console.log` / `probe2...` / `probe3...` / `probe5...` | 探针控制台原始输出 |

## 附录 B：复现命令

```powershell
# 三套核心测试
cd "D:\Agent Work\软件开发\视频工具箱-TypeScript"
node --import tsx --test tools/pipeline/python.test.ts
node --import tsx --test tools/pipeline/daemon.test.ts
node --import tsx --test tools/pipeline/e2e.test.ts

# IPC 契约（当前 12/13）
node --import tsx --test tools/settings/ipc-contract.test.ts

# 官方三态截图（当前 1/4）
node tools/pipeline/electron-pipeline-shots.js

# 全 op / 生产副本 / 恢复 / 并发（临时数据根，不写生产）
& "D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe" docs\pipeline-audit-2026-12-07\scripts\daemon-all-ops.py
& "D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe" docs\pipeline-audit-2026-12-07\scripts\daemon-scan-start-concurrency.py
& "D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe" docs\pipeline-audit-2026-12-07\scripts\retry-semantics.py
& "D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe" docs\pipeline-audit-2026-12-07\scripts\protocol-boundary.py

# 崩溃重启竞态（6 次，观察是否出现 already-running/unhandled）
node --import tsx docs\pipeline-audit-2026-12-07\scripts\supervisor-crash-restart.ts
```

---

**最终判断：流水线“能跑”，但还不能“可信地跑”。P0-1 让生产状态失真，P0-2 让崩溃恢复不可靠；这两个问题修好之前，不建议把流水线状态作为生产事实源，也不建议在此基础上继续加功能。**
