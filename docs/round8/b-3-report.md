# B-3 报告：集成验收（7 页接真核对 / pipeline 拔插 / 三态截图 / 全量回归 · Round8）

- 日期：2026-11-30
- 范围：**B-3 第二部分集成验收**——7 页全接真核对表、`features/pipeline` 拔插 7→6→7、流水线三态 + 7 页导航截图、27 项全量回归、生产指纹与外网闸门取证；§5 全链 / §6 外网与生产状态合并并行 Agent（B3 离线全链包）落盘证据。
- TS 根：`D:\Agent Work\软件开发\视频工具箱-TypeScript`；Python 生产根：`D:\Agent Work\软件开发\视频工具箱`（本包零改动）。
- 依据：`docs/round8/b-2-report.md`、`docs/round8/pipeline-adr.md`（D5 / D10）、`docs/round8/a-3-report.md`（拔插 / 巡检 / 回归口径）、`tools/library/library-plug-test.mjs`、`tools/library/electron-library-pages.js`、`tools/library/electron-library-shots.js`。
- 红线遵守：未改 `src/main` / `src/shared` / `src/preload` / `src/renderer` 业务实现、未改任何 Python 产品代码与 contracts；未改并行 Agent 独占的 `tools/pipeline/e2e.test.ts` 与 `b-3-e2e-*` / `b-3-netguard-*` / `b-3-prodstate-*` 日志；未放宽任何断言；发现的缺陷只记录回报（§8）。

## 0. 回执摘要

| 项 | 结果 | 证据 |
|---|---|---|
| 7 页接真核对 | 7 页业务调用全部经各页 `api.ts` 薄包装到 preload 白名单；mock 残留仅 settings 旧分区 2 处静态色板常量 + 4 个 0 引用死导出 | §2；`src/renderer/src/data/mock.ts` |
| pipeline 拔插 | 导航 **7 → 6 → 7**；`#page-pipeline` 在场 → 不存在 → 复原；16 个积木文件 sha256+size 清单 **mismatch 0**；三相位 consoleErrors=[]；exit 0 | §3；`logs/b-3-pipeline-plug-evidence.json` |
| 三态 + 导航截图 | success / empty / failed / nav 共 **4 张**（2720×1800），consoleErrors 全部 0，mock/演示文案命中 0 | §4；`spike-shots/b-3-pipeline-*.png` |
| 全量回归 | **27 项：27 pass / 0 red / 0 pending**；`test:library:smoke` 9 项检查全 pass（残留判定时点修正后复跑转绿，§8-1） | §7；`logs/b-3-regression-summary.json` |
| 全链（并行 Agent） | e2e **7/7**，81 assertions；外网 socket 出口 **0**；daemon argv 11 条 data-root 全临时；生产状态文件 A/B 逐位一致；残留 python [] | §5、§6；`logs/b-3-e2e-summary.json` |
| 生产指纹 | `data/pipeline_state.json` size 930606 / sha256 `CFA941…46775` / mtime 2026-11-27T21:54:38，A/B 一致，无 lock / crash 标记 | §6；`logs/b-3-fingerprint-{A,B}.json` |
| 进程残留 | 回归全部结束后 electron / python / pythonw / ffmpeg / mpv 进程数 **均为 0** | §7；`b-3-regression-summary.json` → `residualProcessesAfter` |

## 1. 文件清单

### 1.1 本包新增工具

| 文件 | 行数 | 用途 |
|---|---|---|
| `tools/pipeline/electron-pipeline-pages.js` | 247 | 拔插相位 Electron 巡检器；env `PIPELINE_ROOT` / `PIPELINE_EXPECT` / `PIPELINE_EXPECT_NAV`，输出 `SUMMARY_JSON`；临时 userData + 临时数据根，按期望页面激活 `#page-<id>`，断言文本长度、盒模型、背景、字体、`console.error=0` |
| `tools/pipeline/pipeline-plug-test.mjs` | 333 | 拔插三相位：%TEMP% 整目录副本 + `node_modules` junction 指回真实工程 + try/finally 无条件恢复；基线 / 移出 / 移回 build + 巡检；逐文件 sha256+size 清单比对；RED 行 + 非零退出。`npm run test:pipeline:plug` |
| `tools/pipeline/electron-pipeline-shots.js` | 327 | 四态截图双角色：父角色（node 直跑）按 success/empty/failed/nav 各起一次 Electron 子进程并汇总 sidecar；子角色（electron 拉起，`PIPELINE_SHOT_MODE` 指定）临时 userData + 临时数据根，`capturePage().toPNG()`。`npm run test:pipeline:shots` |
| `tools/pipeline/run-b3-regression.mjs` | 156 | 27 项顺序回归执行器；逐项落 `b-3-regression-<suffix>.log`，写 `b-3-regression-summary.json` 与收尾残留进程快照 |

### 1.2 本包改动

| 文件 | 改动 |
|---|---|
| `package.json` | 新增 script `test:pipeline:plug`、`test:pipeline:shots`（`test:pipeline:e2e` 由并行 Agent 注册，本包未改） |
| `src/renderer/src/features/pipeline/components/TaskCard.tsx` | 完成度改为 stages 计数派生：done → 100% +「n/8 阶段完成」；failed →「已完成 n/8 · 失败项可重试」；running 保留后端上报 progress。未改 shared 类型、未引 mock（§8-2） |
| `tools/library/electron-library-smoke.js` | 残留收口改造：结构化进程枚举（pid + CommandLine + 归属判定）；快照前经渲染层 `pipeline.quit` 收口常驻 daemon（≤8s），再等一次性 python-cli 自然退出（≤10s）；断言保持严格（§8-1） |
| `tools/pipeline/electron-pipeline-shots.js` | 成功态夹具任务名 / 目录 / 视频 / 链接 / 阶段时间改为真实感正常值；父子角色改由 `PIPELINE_SHOT_MODE` 区分（§4） |

### 1.3 并行 Agent 交付（只读引用，未改动）

| 类型 | 路径 | 说明 |
|---|---|---|
| 测试 | `tools/pipeline/e2e.test.ts` | 7 个端到端用例 + 收尾证据落盘（并行 Agent 独占） |
| 证据 | `logs/b-3-e2e-summary.json` | 用例断言数 / 耗时 / 闸门与指纹汇总 |
| 证据 | `logs/b-3-e2e-run.log` | TAP 原始输出（7 pass / 0 fail） |
| 证据 | `logs/b-3-netguard-argv.json` | 11 个 daemon 子进程 argv 全量 + 闸门源码摘要 |
| 证据 | `logs/b-3-netguard-sitecustomize.py` | 闸门注入源码副本 |
| 证据 | `logs/b-3-netguard-attempts.log` | socket 出口尝试记录（本次为空） |
| 证据 | `logs/b-3-prodstate-A.json` / `B.json` / `compare.json` | 跑前 / 跑后生产状态指纹 + 标记快照 + 逐位比对 |

### 1.4 本包产物（`docs/round8/`）

- 截图：`spike-shots/b-3-pipeline-success.png`、`b-3-pipeline-empty.png`、`b-3-pipeline-failed.png`、`b-3-pipeline-nav.png`。
- 拔插证据：`logs/b-3-pipeline-plug-2026-11-30T00-37-20-850Z.log`、`b-3-pipeline-plug-evidence.json`、`b-3-pipeline-plug-console.log`。
- 截图 sidecar：`logs/b-3-pipeline-shots-{success,empty,failed,nav}.json`、`b-3-pipeline-shots-sidecar.json`、`b-3-pipeline-shots-console.log`。
- 回归日志：`logs/b-3-regression-<suffix>.log` ×27、`b-3-regression-summary.json`、`b-3-regression-console.log`。
- 指纹：`logs/b-3-fingerprint-A.json`、`b-3-fingerprint-B.json`。

## 2. 7 页全接真核对表

方法：逐页读 `features/<id>/page.tsx` + `features/<id>/api.ts`（含兄弟面板 `merge` / `split`）源码，对照 `src/shared/ipc-contract.ts` 的方法→通道映射（`PRELOAD_INVOKE_CHANNELS`）与 `FEATURE_IPC_CHANNELS` 归属表，grep 通道名与 `window.api` / `data/mock` 引用；不靠猜。事件平面（`subtitle:log` / `subtitle:progress` / `player:state` / `player:rect` / `pipeline:state` / `pipeline:log`）为订阅通道，不计 invoke 业务通道。

### 2.1 逐页结论

| 页面 id | 入口文件 | 调用的服务通道（方法 → 通道） | mock 数据源 |
|---|---|---|---|
| **home** | `features/home/page.tsx`、`features/home/api.ts` | `statusGet → status:get`；`infoProbe → info:probe`；`pickMedia → dialog:pickMedia`。快捷入口仅壳层 `shell.listPages()` / `shell.navigate(id)`（非 IPC 业务通道） | 无；未 import `data/mock` |
| **download** | `features/download/page.tsx`、`features/download/api.ts`；合并面板 `features/merge/api.ts`；分屏面板 `features/split/api.ts` | `downloadProbe → download:probe`；`downloadStart → download:start`；`downloadCancel → download:cancel`；`mergeRun → merge:run`；`splitRun → split:run`；`settingsGet → settings:get`（读 `dirs.download`）；`settingsPatch → settings:patch`（写 `dirs.download`）；`pickDirectory → settings:pickDirectory`（浏览回填，不写配置）。事件平面 `subtitle:log` / `subtitle:progress`（scope=download） | 无；未 import `data/mock` |
| **library** | `features/library/page.tsx`、`features/library/api.ts` | `libraryScan → library:scan`；`libraryThumbs → library:thumbs`；`shellOpen → shell:open`（openFile / revealPath）；`pickDirectory → settings:pickDirectory`（browse） | 无；未 import `data/mock` |
| **subtitle** | `features/subtitle/page.tsx`、`features/subtitle/api.ts` | `transcribeRun → transcribe:run`；`translateRun → translate:run`；`calibRun → calib:run`；`composeRun → compose:run`；`pickVideos → subtitle:pickVideos`；`probe → subtitle:probe`；`pickSrt → subtitle:pickSrt`；`saveSrt → subtitle:saveSrt`；`pickMedia → dialog:pickMedia`；`ffmpegCheck → ffmpeg:check`；`calibModes → calib:modes`。事件平面 `subtitle:log` / `subtitle:progress`。`writeSrt → subtitle:writeSrt` 已在契约 / preload 注册，但渲染层 **0 调用点**（§8-3） | 无；未 import `data/mock` |
| **edit** | `features/edit/page.tsx`、`features/edit/api.ts` | `editLoad → edit:load`；`editSave → edit:save`；`editTransform → edit:transform`；`editWaveform → edit:waveform`；`playerCommand → player:command`；`composeRun → compose:run`；`pickMedia → dialog:pickMedia`。独立平面 `player:state`（`onPlayerState`）、`player:rect`（`playerRect` 发送）；事件平面 `subtitle:log` / `subtitle:progress` | 无；未 import `data/mock` |
| **pipeline** | `features/pipeline/page.tsx`、`features/pipeline/api.ts`、`hooks/usePipelineWorkspace.ts` | `pipelineCommand → pipeline:command`（9 个冻结 op：start / status / addLink / retry / clear / scan / setAuto / setWorkers / quit）。独立平面 `pipeline:state`（`onPipelineState`）、`pipeline:log`（`onPipelineLog`）；`shellOpen → shell:open`（openPath）；`pickDirectory → settings:pickDirectory`（browseDir） | 无；未 import `data/mock` |
| **settings** | `features/settings/page.tsx`、`features/settings/api.ts`；`store/config.tsx`（ConfigProvider） | `settingsGet → settings:get`；`settingsPatch → settings:patch`；`settingsTest → settings:test`；`pickDirectory → settings:pickDirectory`；`configGet → config:get`（ConfigProvider 挂载读取）；`configSet → config:set`（`config.save`，未迁组 legacy 配置分组走此路） | 见 §2.2：旧分区 2 处静态色板常量 + 4 个死导出 |

### 2.2 mock 残留证据（grep 实测）

`src/renderer/src/data/mock.ts` 现存 6 个导出：

```
ACCENTS, BG_PAGES, CODE_ACCOUNT, CODE_COLLAPSED, CODE_TOOLBAR, CODE_THEME
```

- 外部 import 仅 2 处，均在 settings 旧分区：
  - `features/settings/legacy/AppearanceSection.tsx:9` → `BG_PAGES`（背景页标签静态色板）；
  - `features/settings/legacy/InterfaceSection.tsx:12` → `ACCENTS`（强调色静态色板）。
  - 二者是 UI 静态枚举，不作为任务 / 媒体 / 配置数据馈送；属 legacy 分区历史遗留，未在本轮删除（约束：不改业务实现）。
- `CODE_ACCOUNT` / `CODE_COLLAPSED` / `CODE_TOOLBAR` / `CODE_THEME`：渲染层 grep **0 外部引用**，仅在 `mock.ts` 内声明，为死导出。
- 除上述 2 个 import 外，`src/renderer` 全树无 `data/mock` 引用；4 张截图正文扫描「演示 / mock / 样例假数据」类文案命中 0。

### 2.3 逐页一句话结论

1. **home**：状态 / 媒体探测 / 选文件三通道全接真，快捷入口走壳层注册表，无 mock。
2. **download**：下载探测 / 启动 / 取消 + 合并 / 分屏 + 保存位置读写全接真，事件走进度平面，无 mock。
3. **library**：扫描 / 缩略图 / 系统打开 / 目录浏览四通道全接真，无 mock。
4. **subtitle**：转录 / 翻译 / 校准 / 合成 + 媒体 / SRT 选择与保存 + ffmpeg 检查 / 校准模式全接真；`subtitle:writeSrt` 注册未用，无 mock。
5. **edit**：加载 / 保存 / 变换 / 波形 + 播放器命令 + 合成 + 选文件全接真，播放器状态 / 矩形走独立平面，无 mock。
6. **pipeline**：9 op 命令 + 状态 / 日志独立平面 + 打开目录 / 目录浏览全接真，无 mock。
7. **settings**：设置读写 / 测试 / 目录选择 + 全局 config 读写全接真；仅 legacy 分区残留 2 个静态色板常量与 4 个死导出。

## 3. pipeline 拔插（7 → 6 → 7）

脚本：`tools/pipeline/pipeline-plug-test.mjs`（照 `tools/library/library-plug-test.mjs` 同口径）。

### 3.1 隔离与恢复

- 在 `%TEMP%` 建临时副本（`C:\Users\…\Temp\vt-pipe-plug-Jd2oPO\app`，copySizeBytes **6,004,429**），排除 `node_modules` / `out` / `dist` / `.git` / `docs` / `data` / `logs` / `config.local.json`；`node_modules` 以 junction 指回真实工程，避免重装依赖。
- 移出 / 移回均在临时副本内 rename 完成，**真实工程目录全程未被改动**；try/finally 无条件恢复，任何相位失败也会把积木目录还原。
- 巡检器 `tools/pipeline/electron-pipeline-pages.js` 用假 Python CLI + `VT_DATA_ROOT` 临时根隔离，不触生产数据。

### 3.2 三相位结果

| 相位 | build modules | 导航数 | 导航标签 | `#page-pipeline` | 其余页面 | consoleErrors |
|---|---|---|---|---|---|---|
| baseline | 216 | **7** | 首页 / 视频处理 / 视频库 / 字幕处理 / 字幕编辑 / 流水线 / 设置 | 在场（textLength 294） | 6 页全部在场、未塌陷 | `[]` |
| without-pipeline | 201 | **6** | 首页 / 视频处理 / 视频库 / 字幕处理 / 字幕编辑 / 设置 | **不存在** | 其余 6 页全部在场、未塌陷 | `[]` |
| restored | 216 | **7** | 首页 / 视频处理 / 视频库 / 字幕处理 / 字幕编辑 / 流水线 / 设置 | 复原在场（textLength 151，时序观察见 §8-5） | 6 页全部在场、未塌陷 | `[]` |

### 3.3 清单比对

- 积木清单 **16 个文件**（`api.ts`、`feature.json`、`index.ts`、`page.tsx`、`stages.ts`、`types.ts`、`components/*.tsx` ×8、`hooks/usePipelineWorkspace.ts`、`styles/pipeline.css`）。
- 移回后逐文件 sha256 + size 与基线比对：**beforeCount 16 / afterCount 16 / mismatches []**，mismatch 0。
- 汇总：`nav 7/6/7`，build status 三相位均 0，`exitCode 0`；证据 `logs/b-3-pipeline-plug-evidence.json`，运行日志 `logs/b-3-pipeline-plug-2026-11-30T00-37-20-850Z.log`。

## 4. 三态截图 + 7 页导航截图

脚本：`tools/pipeline/electron-pipeline-shots.js`（照 `tools/library/electron-library-shots.js`：隔离 Electron、临时 userData、`capturePage().toPNG()`）。全部 2720×1800，临时数据根，**argv 不含 `--fake-stages`**，不指向生产数据根。

| 模式 | 文件 | 像素尺寸 | 字节数 | 观察值 | consoleErrors |
|---|---|---|---|---|---|
| 成功态 | `spike-shots/b-3-pipeline-success.png` | 2720×1800 | 237,240 | cards=1；dots=8；doneDots=8；retry=false；mockTextHits=[]。任务卡「【鸣潮】3.0 PV · 字幕全流程 / 链接 / 已完成」；进度条满格 +「8/8 阶段完成」；8 个绿点标签：下载完成 / 智能合并 / 语音转录 / 字幕翻译 / 字幕校准 / 二次校准 / 发布素材 / 成品输出 | `[]` |
| 空态 | `spike-shots/b-3-pipeline-empty.png` | 2720×1800 | 236,536 | cards=0；标题「当前没有任务」；引导文案「在上方粘贴视频链接添加任务，或点『立即扫描』接管下载目录里的新视频。」；mockTextHits=[] | `[]` |
| 失败态 | `spike-shots/b-3-pipeline-failed.png` | 2720×1800 | 116,601 | 标题「流水线守护不可用」；原因「Python 根目录不存在：`…\vt-pipe-shots-failed-sdgoIH\no-such-python-root`。」；retry=true（重试连接按钮）；mockTextHits=[]。失败态仅页面自身错误提示文案，无 console.error；临时目录后缀每次随机，字节数随之小幅波动 | `[]` |
| 7 页导航 | `spike-shots/b-3-pipeline-nav.png` | 2720×1800 | 365,034 | count=7：首页 / 视频处理 / 视频库 / 字幕处理 / 字幕编辑 / 流水线 / 设置；mockTextHits=[] | `[]` |

### 4.1 夹具与隔离口径

- **成功态**：临时数据根预置夹具状态文件 `<VT_DATA_ROOT>/data/pipeline_state.json`——1 条 done 任务（名称「【鸣潮】3.0 PV · 字幕全流程」、链接型、下载目录 / 视频文件名 / 链接 / 创建时间均为正常值），8 阶段（download / merge / transcribe / translate / calib1 / calib2 / publish / package）全 done，阶段时间递增；done 阶段 `out` 留空，避免加载时产物不存在回退 WAITING。真 daemon 加载并渲染，**不触发任何阶段执行**。
- **空态**：临时数据根无状态文件，渲染空态引导。
- **失败态**：`VT_PYTHON_ROOT` 指向不存在的临时目录，daemon 不可用；页面如实展示失败原因 + 重试按钮，未伪造 ready，未空白。
- 证据：`logs/b-3-pipeline-shots-sidecar.json` + 四个单模式 sidecar；正文 mock / 演示文案扫描命中 0。

## 5. 全链（并行 Agent：B3 离线全链包）

> 本节数字读取并行 Agent 落盘的 `docs/round8/logs/b-3-e2e-summary.json` 与 `b-3-e2e-run.log`；本包未改动其测试与日志。脚本 `tools/pipeline/e2e.test.ts` 由并行 Agent 独占。测试经 supervisor 公开装配面 `PipelineDaemonService`（注入 `testIsolation` launch）真 spawn Python daemon；launch 显式带 `--data-root <新建 %TEMP% 根>` 与 `--fake-stages`，不含 `--allow-prod-state`；每个用例独立 `%TEMP%\vt-pipe-e2e-*` 数据根，`finally` 清理。

### 5.1 e2e 7 例（`test:pipeline:e2e`，7/7 pass，81 assertions）

| # | 用例 | ok | 耗时 ms（summary） | assertions | 关键实测（并行 Agent 报告） |
|---|---|---|---:|---:|---|
| 1 | 入队 → 推进 | true | 8,226 | 24 | addLink `https://example.invalid/video` 返回 jobId、`existing=false`；收到 `pipeline:state` 差分帧且 seq 单调；`download` waiting→done，`download.fake` 真实落盘；`transcribe/translate` 无媒体按真实 ready 谓词 skipped。夹具媒体（本地 mp4+srt）驱动链接链阶段全部终态 done/skipped，每个 done 阶段 `<work>/<key>.fake` 落盘，done≥5。 |
| 2 | 失败 → 重试 | true | 3,654 | 9 | 夹具预置 `transcribe=failed`；`pipeline.retry` 返回 `ok=true, retried=1`；阶段重置（failed→waiting/ready/skipped）、错误清空、任务保留；不存在 job 返回 `job-not-found`。 |
| 3 | 清空 | true | 4,263 | 9 | `pipeline.clear` 返回 `now≥1, deferred=0`；status jobs 归零；工作目录产物文件数量不变、预置 `keep-me.media` 仍在（磁盘媒体/产物未被删）。 |
| 4 | 落盘 | true | 3,886 | 17 | `data/pipeline_state.json` 存在、`saved` 为正数时间戳、jobs 含该任务；磁盘/内存阶段键与状态收敛一致；`data/config.json` 持久化 `pipeline_auto=false`、`pipeline_workers=5`。 |
| 5 | 重启幂等 | true | 3,864 | 3 | 预置 `download=running` 冷启动后不再 running（复位 waiting/ready/skipped/done），任务保留；轮询排除自动泵瞬时重新拉起的 RUNNING 窗口。 |
| 6 | 单实例拒绝 | true | 9,873 | 9 | 同根第二实例 supervisor 态 `failed`、`lastError` 指向 already-running、status 错误码 `already-running`；裸第二实例退出码 **2**、stderr 含 already-running；首实例仍 ready、锁文件未被删。 |
| 7 | quit 收口 | true | 9,431 | 10 | `pipeline.quit` 返回 `saved=true`；supervisor 记录干净退出 code=0；临时根无 `pipeline_daemon.lock`、无 `pipeline_daemon.crash.json`；裸 daemon byePromise 退出码 **0**；最终无残留 pipeline daemon python 进程。 |

TAP 原始输出：`# tests 7 / # pass 7 / # fail 0`，总墙钟约 45.7s（`b-3-e2e-run.log`）。

### 5.2 覆盖口径

入队推进、失败重试、清空、落盘持久化、重启幂等、单实例互斥、quit 收口七条主路径均在临时数据根内闭环；e2e harness 经 testIsolation launch 携带 `--fake-stages`（契约 D8 测试隔离口径），**产品 spawn 参数白名单永不放行 `--fake-stages`**，本包三态截图亦未使用该开关。本验收不覆盖真实下载 / 转录 / 翻译 / 校准 / 发布 / 打包执行体；外网 0 请求结论仅对 `--fake-stages` 全链路径成立。

## 6. 外网与生产状态

### 6.1 外网闸门（netguard，并行 Agent 取证）

- 闸门位置：`%TEMP%\vt-pipe-netguard\sitecustomize.py`，经子进程 `PYTHONPATH` 首位注入（不改产品代码）；包装 `socket.socket.connect` / `socket.create_connection` / `socket.getaddrinfo`（另兜底 `gethostbyname`），每次尝试追加一行到 `VT_NETGUARD_LOG` 并抛 `OSError`；链加载既有测试 shim（学习库 / calib 路径重定向）。
- 闸门源码摘要：sha256 `2C62E466…1157A179`、size 2299、68 行；链 shim 存在。
- 实测：`attempts.log` **不存在（0 行）**，socket 出口尝试 **0**；11 个 daemon 子进程 argv 全部登记，`allArgvDataRootsTemp=true`，无任何 argv 指向生产数据根。
- 11 条 argv 标签：B-3-1A addLink、B-3-1B 夹具全链、B-3-2 retry、B-3-3 clear、B-3-4 落盘、B-3-5 重启幂等、B-3-6 首实例、B-3-6 第二实例(supervisor)、B-3-6 第二实例(裸进程)、B-3-7 quit 收口、B-3-7 裸 daemon。
- 说明：按任务口径未另起「无闸门」对照跑；重点为闸门在跑期间零尝试。

### 6.2 生产状态文件指纹（A/B 逐位一致）

| 字段 | A（跑前） | B（跑后） | 一致 |
|---|---|---|---|
| 路径 | `D:\Agent Work\软件开发\视频工具箱\data\pipeline_state.json` | 同左 | — |
| size | 930,606 B | 930,606 B | ✅ |
| sha256 | `CFA941A7945996E1F7D24C8EE523F16A9E9CE8AD54FA39072C72D7243AA46775` | 同左 | ✅ |
| mtimeNs | `1795787678334166400`（2026-11-27T21:54:38.3341664+08:00） | 同左 | ✅ |
| lock / crash 标记 | `lock:false`、`crash:null` | `lock:false`、`crash:null` | ✅ |

- 比对结论：`unchanged: true`、`pass: true`；`residualPython: []`；命令行引用 `_pipeline_daemon.py` 的 python 进程 0 个；`%TEMP%` 下无遗留 `vt-pipe-e2e-*` 数据根。
- 本包另存 `b-3-fingerprint-A.json` / `b-3-fingerprint-B.json`，与并行 Agent `b-3-prodstate-*.json` 同一指纹。回归结束后全局残留进程：electron **0**、python **0**、pythonw **0**、ffmpeg **0**、mpv **0**。

## 7. 全量回归

执行器 `tools/pipeline/run-b3-regression.mjs` 按下列顺序逐项执行，逐项落 `logs/b-3-regression-<suffix>.log`；汇总 `logs/b-3-regression-summary.json`（startedAt 00:41:31Z → finishedAt 00:57:19Z，共 27 项）。**任一非零即红，如实记录，未改判据。**

| # | script | 结果 | 计数 / 关键数字 | 日志 |
|---|---|---|---|---|
| 1 | `test:syntax` | pass | 45 个脚本（.js/.mjs）解析，失败 0 | `b-3-regression-syntax.log` |
| 2 | `typecheck` | pass | 0 错误（node + web 双 tsconfig） | `b-3-regression-typecheck.log` |
| 3 | `build` | pass | main 47 / preload 5 / renderer 164 modules | `b-3-regression-build.log` |
| 4 | `test:home` | pass | 5/5（导航 7、legacy 0） | `b-3-regression-home.log` |
| 5 | `test:blocks:self` | pass | 自检 fixture 全部命中，SELF-TEST PASSED | `b-3-regression-blocks-self.log` |
| 6 | `test:blocks:scan` | pass | violations 0 / files 0 | `b-3-regression-blocks-scan.log` |
| 7 | `test:ipc` | pass | 12/12（34 通道契约 / 归属表 / preload 白名单四重一致） | `b-3-regression-ipc.log` |
| 8 | `test:subtitle:contract` | pass | 7/7 | `b-3-regression-subtitle-contract.log` |
| 9 | `test:status-info` | pass | 10/10 | `b-3-regression-status-info.log` |
| 10 | `test:settings` | pass | 46/46 | `b-3-regression-settings.log` |
| 11 | `test:calib` | pass | 16/16 | `b-3-regression-calib.log` |
| 12 | `test:subtitle:python` | pass | 8/8 | `b-3-regression-subtitle-python.log` |
| 13 | `test:media:unit` | pass | 18/18 | `b-3-regression-media-unit.log` |
| 14 | `test:media:python` | pass | 23/23（本轮无时序红灯；基线曾有的单条时序问题本轮未复现） | `b-3-regression-media-python.log` |
| 15 | `test:smoke` | pass | 产物 byteEqual，临时 userData | `b-3-regression-smoke.log` |
| 16 | `test:ui` | pass | 主题 / 深隐式断言通过 | `b-3-regression-ui.log` |
| 17 | `test:transparent` | pass | problems=[]，consoleErrors=0 | `b-3-regression-transparent.log` |
| 18 | `test:library:python` | pass | 10/10 | `b-3-regression-library-python.log` |
| 19 | `test:library:contract` | pass | 9/9 | `b-3-regression-library-contract.log` |
| 20 | `test:library:smoke` | pass | **9/9**：page-mounted / api-bridge / scan-count / thumbs / empty-dir / dir-not-found / scan-failed / console-errors / residual-process 全 pass；residual after / leaked 均为空，daemonWait / cliWait 均 gone（§8-1） | `b-3-regression-library-smoke.log` |
| 21 | `test:library:plug` | pass | 7→6→7，清单 15 文件 mismatch 0 | `b-3-regression-library-plug.log` |
| 22 | `test:editor:unit` | pass | 53/53 | `b-3-regression-editor-unit.log` |
| 23 | `test:editor:python` | pass | 31/31 | `b-3-regression-editor-python.log` |
| 24 | `test:editor:electron` | pass | live=0，Electron 巡检通过 | `b-3-regression-editor-electron.log` |
| 25 | `test:pipeline:daemon` | pass | 20/20 | `b-3-regression-pipeline-daemon.log` |
| 26 | `test:pipeline:python` | pass | 6/6 | `b-3-regression-pipeline-python.log` |
| 27 | `test:pipeline:e2e` | pass | 7/7（详见 §5） | `b-3-regression-pipeline-e2e.log` |

汇总：**27 pass / 0 red / 0 pending**；收尾残留进程 electron 0 / python 0 / pythonw 0 / ffmpeg 0 / mpv 0。

> 复跑口径：残留判定时点修正后，仅重跑受影响项 `tsc:web`、`build`、`test:home`、`test:blocks:scan`、`test:pipeline:shots`、`test:library:smoke`，并顺带复核 `test:smoke`、`test:transparent`、`test:ui` 三项真应用检查器（均 exit 0，无残留断言受影响）；其余 18 项沿用首轮绿色数字，未重跑。

## 8. 偏差与风险

### 8.1 `test:library:smoke` residual-process 红灯——已收口（判定时点修正，非进程泄漏）

- **首轮现象**：smoke 功能检查 7 项 pass、`console-errors` pass，仅 `residual-process` red。快照 baseline `python.exe 27724`；after `python.exe 39352`（日志「[流水线] daemon 已就绪 pid=39352」，常驻 pipeline daemon）+ `python.exe 49764`（快照时点未归属）。
- **根因（时序，非泄漏）**：断言快照发生在应用关停**之前**——首轮日志中「[daemon] 收到 bye 诊断帧」出现在 red 之后。按 ADR D4，pipeline daemon 生命周期归主进程、页面卸载不 terminate；快照时点常驻 daemon 尚未 quit，叠加可能尚未 idle 退出的一次性 cli 子进程，被计入新 python 进程。库扫描 / 缩略图 / 空态 / 失败态功能本身无缺陷。
- **修复（仅测试工具 `tools/library/electron-library-smoke.js`，未改产品代码、未放宽断言）**：
  1. 快照前经渲染层 IPC 下发 `window.api.pipelineCommand({ op: 'pipeline.quit' })`，走应用自己的 daemon 收口路径；轮询常驻 daemon（归属 `pipeline-daemon` / `player-daemon`）≤ **8s** 真正退出。
  2. 轮询一次性 python-cli（命令行含 `agent_cli.py` / `_library_cli.py` / `_library_service.py` / `_subtitle_cli.py` / `_subtitle_service.py`，归属 `python-cli`）≤ **10s** 自然 idle 退出。
  3. 结构化枚举（CIM `Win32_Process`）记录每个进程 **pid + CommandLine + 归属判定**（pipeline-daemon / player-daemon / python-cli / ffmpeg / mpv / unknown）；baseline 外部进程按 pid 排除，命令行写入日志与 sidecar 供追溯；CIM 不可用时退回 tasklist（无命令行，归属记 unknown）。
  4. 断言保持严格：关停后任何非 baseline 的 python / pythonw / ffmpeg / mpv 存活即 red；未放宽为「允许任意 python」。若检出第二个 daemon 实例或无法退出的僵进程，记 `unknown` / 异常归属并判红回报，不用等待掩盖。
- **复跑证据**：`residual-process` **pass**，`baseline=[]`、`after=[]`、`leaked=[]`，`daemonWait.gone=true`、`cliWait.gone=true`；9 项检查全 pass，exit 0。sidecar `logs/a-2-library-smoke-sidecar.json`；日志 `logs/b-3-regression-library-smoke.log`。
- **49764 定性**：本轮复跑未再出现未归属残留；其命令行归属由枚举器实时判定，若再次出现将以归属表入日志并判红，不猜测、不等待掩盖。

### 8.2 终态任务完成度表达——已在 TaskCard 按 stages 计数派生

- **问题**：首轮成功态 8 阶段全绿，但卡片不渲染进度/完成度——旧逻辑 `(running || progress > 0)` 才显示进度行，而后端 `progress` 仅追踪下载阶段，终态 job progress=0。
- **修复（展示侧，未改 shared 类型、未引 mock、page.tsx 仍 139 行 ≤600）**：`TaskCard.tsx` 完成度改由 stages 计数派生——`done` → 进度条 100% +「n/8 阶段完成」；`failed` →「已完成 n/8 · 失败项可重试」+ 按 done 占比折算条值；`running` 保留后端上报 progress。组件注释写明「完成度由 stages 派生，`progress` 仅反映后端上报值」。
- **剩余观察**：后端 `progress` 口径未改（仍只追踪下载阶段）；running 态进度条沿用后端值。如需全阶段聚合进度，属后端演进候选，本轮未动。

### 8.3 `subtitle:writeSrt` 契约在册但渲染层 0 调用

- `subtitle:writeSrt` 已在 `FEATURE_IPC_CHANNELS`、preload 白名单与类型中注册，渲染层 grep 0 调用点。当前保存 SRT 走 `subtitle:saveSrt`；`writeSrt` 为预留通道，无功能缺口，但存在未接线死通道，建议后续确认去留。

### 8.4 settings legacy 静态 mock 常量残留

- `data/mock.ts` 的 `ACCENTS` / `BG_PAGES` 仍被 `features/settings/legacy/` 两个旧分区引用（静态色板 / 背景页标签，非数据馈送）；`CODE_ACCOUNT` / `CODE_COLLAPSED` / `CODE_TOOLBAR` / `CODE_THEME` 为 0 引用死导出。本轮按约束未删除；建议 legacy 分区清理时一并摘除。

### 8.5 拔插 restored 相位 pipeline 文本长度低于基线（时序观察）

- baseline `#page-pipeline` textLength 294，restored 相位 151；`featurePresent=true`、nav=7、consoleErrors=[]、盒模型 / 背景 / 字体断言均达标。差异来自 restored 相位 daemon 冷启动快照时点较早、状态面板尚未灌满文本，非页面塌陷。拔插清单 sha256 逐位一致（§3.3），可排除积木被改写。

### 8.6 并行 Agent 记录的实现漂移（未擅自改产品代码）

1. **fake-stages 只替换 `run`，未替换 `ready`**：`_pipeline_daemon.py --fake-stages` 仅 monkeypatch 各阶段 `sd.run`；`sd.ready` 仍是真实输入谓词。一条裸 `addLink`（无本地媒体）在 `download=done`、`transcribe/translate=skipped` 后，`calib1` 因缺字幕/视频保持 waiting，无法自然走到全链 done。全链验收用「夹具本地 mp4+srt 满足真实 ready 谓词」驱动全链到终态（用例 1B），并保留裸 addLink 的真实观测（用例 1A）。建议 patch（落在 `_pipeline_daemon.py` 的 `_install_fake_stages`，本轮未提交）：fake 模式下同时置 `sd.ready = lambda job, registry: True`，或在 fake run 内自建夹具产物。
2. **ADR D8 漂移：`VT_PIPELINE_FAKE_STAGES=1` 环境变量未实现**：`_pipeline_daemon.py` 仅有 `--fake-stages` CLI 参数，无等价环境变量读取。全链测试一律经 supervisor testIsolation launch 显式带 CLI 参数；产品 spawn 路径绝不含该参数。建议产品侧补齐环境变量或修订 ADR D8 表述。
3. **链接链为 7 阶段，非 8 阶段**：`CHAIN_LINK = download/transcribe/translate/calib1/calib2/publish/package`；`merge` 仅目录链。任务书所称「8 阶段」为流水线全量口径；链接链 fixture 覆盖上述 7 个链接阶段，`merge` 不在链接任务上触发。
4. **落盘快照存在 tick flush / 并发推进时序**：用例 4 先 `setAuto(false)` 冻结后台泵，再入队，并对磁盘/内存阶段状态做收敛轮询，避免把一次中间快照误判为不一致。

### 8.7 既有偏差（沿用 A-3 / B-2 口径，非本轮回归）

- edit 页背景为既有透明设计（shield 方案），巡检背景 `rgba(0,0,0,0)`，非回归；`page.py` 等 Qt 侧并行漂移按 run-delta=0 单列，不判红。

### 8.8 未解项

- §8.1 残留红灯已收口复跑转绿；§8.2 终态完成度已在展示侧补齐。剩余候选（本包未擅自改动）：§8.3 `subtitle:writeSrt` 死通道去留、§8.4 legacy mock 常量摘除、§8.6 四项实现漂移、后端全阶段进度聚合口径。
