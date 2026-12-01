# B-2 报告：TS 接线与流水线积木（I6 · Round8）

- 日期：2026-11-30
- 范围：**B-2 主进程接线 + 渲染积木 + mock 退役**；不含 B-3 集成验收（离线全链 / 外网证明 / 拔插 / 三态截图 / 全量回归）。
- TS 根：`D:\Agent Work\软件开发\视频工具箱-TypeScript`；Python 生产根：`D:\Agent Work\软件开发\视频工具箱`（本包零改动）。
- 依据：`docs/round8/pipeline-adr.md`（D1–D11 冻结）、`docs/round8/b-0-report.md` §8（33→34 执法点）、`docs/round8/b-2-interface-freeze.md`（并行施工的接口与文件归属冻结）、`contracts/pipeline-service.schema.json`。

## 0. 回执摘要

| 项 | 结果 |
|---|---|
| 业务通道 | **33 → 34**（新增唯一 invoke 通道 `pipeline:command`；`pipeline:state` / `pipeline:log` 为独立事件平面，不计） |
| 主进程 daemon 客户端 | 新增 `pipeline-daemon.ts`（1169 行）spawn / 握手 / requestId 关联 / seq 差分 / 重启预算 ≤3 / quit 收口 / 杀进程树 / 参数白名单 |
| 渲染积木 | 新建 `features/pipeline/**`，页面 **139 行**（上限 600），真实调 `pipeline:command` |
| mock 退役 | `PipelinePage.tsx`、`legacy-pages.tsx`、`PIPELINE_JOBS`、`PIPE_LOGS`、pipeline 专属 CSS 全部删除；grep 0 命中 |
| 门禁 | typecheck / build / syntax / home / blocks / ipc / subtitle-contract / library-contract / pipeline:daemon / pipeline:python 全绿（§6） |
| 七页巡检 | 导航 **7**，`#page-pipeline` 在场（textLength 293），**consoleErrors=[]**，exit 0 |
| 生产状态 | `pipeline_state.json` 跑前/跑后 sha256+size+mtime 逐位一致；无锁、无崩溃标记、无残留进程 |

## 1. 接口冻结（并行施工前提）

`src/shared/types.ts` L1168–1368 的 pipeline 类型（`PipelineCommandAction` / `PipelineCommandResult` / `PipelineStatus` / `PipelineApi` / `PipelineStateEvent` / `PipelineLogEvent` / `PipelineControlsApi`）在 B-1 已冻结，本包**只接线不改形状**。为了让三个工作包并行且互不冲突，先落盘 `docs/round8/b-2-interface-freeze.md`：

- 通道与事件名唯一取值表；
- 渲染层可见 API（`window.api.pipelineCommand`、`window.pipelineControls.onPipelineState/onPipelineLog`）；
- 主进程 daemon 客户端的冻结导出签名（`configure/get/terminate/reset` + `pipelineCommand` + `PIPELINE_RESTART_LIMIT`）；
- 文件归属表（三个工作包互斥）与门禁口径。

## 2. 新增 / 改动文件

### 2.1 契约与 IPC（33 → 34）

| 文件 | 行数 | 改动 |
|---|---:|---|
| `src/shared/ipc-contract.ts` | 305 | `IpcContract` 增 `pipeline:command`；`IPC_CHANNELS.pipelineCommand`；`FEATURE_IPC_CHANNELS.pipeline`；`PRELOAD_INVOKE_CHANNELS.pipelineCommand`；`SubtitleInvokeMethod` 追加 `& PipelineApi`；计数注释 33→34 |
| `src/shared/pipeline-contract.ts` | 29 | 新建：`PIPELINE_EVENT_CHANNELS`（state/log）+ 类型 + 列表；注明独立平面口径 |
| `src/preload/index.ts` | 173 | `apiImpl` 并集加 `PipelineApi`；`pipelineCommand`；`pipelineControls`（`exposeInMainWorld`，事件走 `subscribeRaw`） |
| `src/renderer/src/env.d.ts` | 32 | `Window.api & PipelineApi`；`pipelineControls: PipelineControlsApi` |
| `src/main/ipc/features/pipeline.ts` | 20 | 新建：单通道 handler 转调 `pipelineCommand` |
| `src/main/ipc.ts` | 127 | 装配表末尾挂 `pipeline`；计数注释 33→34 |
| `src/main/index.ts` | 208 | daemon 生命周期：configure（state/log 广播到全部窗口 + 主进程日志）、首屏后懒启动、退出收口 |

### 2.2 主进程 daemon 客户端

- `src/main/services/pipeline-daemon.ts`（**1169 行**，仿 `player-daemon.ts`）：transport 可注入、按 `requestId` 关联响应、`seq` 水位丢弃过期帧、ready 帧取 `startupMs`、`pipeline.quit` → stdin EOF → 1500ms 宽限 → `killProcessTree`。
- **重启预算 ≤3 归本层**（ADR D3 分工）：退出码 0 干净退出不重启；2 `already-running` / 3 `refuse-prod-state` 判配置性失败，不重启、错误码透传；1 及其他非零计一次重启，超预算转 `failed` 并留原因。
- **参数白名单**：`assertProductionArgvAllowed` 在 spawn 前校验，产品 argv 永不含 `--fake-stages` / `--allow-prod-state` / `--data-root`；仅测试注入的 `testIsolation` launch 可带 fake 旗标。
- 未配置 Python 根 / 握手超时 / daemon 已失败时，`command()` 返回 `ok:false` 失败信封（`engine-error` / 配置性错误码），**不抛异常、不伪造 ready**。

### 2.3 渲染积木 `src/renderer/src/features/pipeline/`

| 文件 | 行数 | 职责 |
|---|---:|---|
| `feature.json` | 40 | id `pipeline`、nav top/`流水线`、order 45、icon `sync`；services：`pipeline.command`(必需)、`shell.open`(必需)、`settings.pickDirectory`(可选) |
| `api.ts` | 127 | 唯一接触通道：`command / onState / onLog / openPath / browseDir / streamAvailable`；桥缺方法如实返回失败信封 |
| `hooks/usePipelineWorkspace.ts` | 334 | 连接态（idle/starting/ready/failed+原因）、首拉全量 status、差分按 `seq` 合并（过期帧丢弃、jobs 按 id 去重/剔除 removed）、9 op 封装、响应全量覆盖、日志环形缓冲 300 |
| `page.tsx` | **139** | 三态装配、阶段跳转编排、确认框 |
| `stages.ts` / `types.ts` / `index.ts` | 34 / 39 / 9 | `STAGE_JUMP` 与文案、类型、出口 |
| `components/` | 8 个文件 | Toolbar / TaskCard / StageTrack / LogPanel / EmptyState / ConfirmDialog / PageNotice / ui |
| `styles/pipeline.css` | 325 | `pp-` 私有样式，复用既有 CSS 变量，无紫/靛蓝主色 |

页面行为：链接入队、自动开关、并发槽 1–8（越界本地钳制并提示）、任务卡（名称/kind/状态/8 阶段点/进度/重试）、批量重试失败项、清空进度（二次确认，明示不删文件）、立即扫描、打开下载目录（`shell:open` reveal）、浏览下载目录（`settings:pickDirectory`）、手动点火、日志面板（折叠/错误高亮）、ai_calib 只读说明。加载 / 空 / 失败三态齐全；事件流不可用时顶部横幅如实提示。阶段点跳转按 `STAGE_JUMP` 走既有跨页导航事件，**未新增通道**。

### 2.4 退役清单

| 对象 | 处理 |
|---|---|
| `src/renderer/src/pages/PipelinePage.tsx`（104 行） | 删除（`pages/` 目录一并移除） |
| `src/renderer/src/app/legacy-pages.tsx`（28 行） | 删除；`feature-registry.ts` / `feature-types.ts` / `App.tsx` / `app/index.ts` 清理 legacy 合并路径与类型 |
| `data/mock.ts` | 删 `PIPELINE_JOBS` / `PIPE_LOGS` / `StageState` / `PipelineJob` 与 `BG_PAGES` 的 pipeline 条目；其余 mock 保留 |
| `styles/pages.css` / `components.css` | 删 job-card / job-head / job-name / job-status / job-stages / stage-link / stage-connector 与 stage-dot 五态 / sd-label / stage-wrap / sd-text |
| 测试工具适配 | `tools/home/home-contract.test.ts`（legacy 1→0、pipeline top/order 45、新增退役断言）、`tools/home/home-electron-check.js`、`tools/library/electron-library-pages.js`（legacy 文件不存在时按 0 条处理）、`check-blocks.mjs` 提示语 |

**grep 证据（`src` + `tools`，排除 docs/out）**：`PIPELINE_JOBS` 0 / `PIPE_LOGS` 0 / `PipelinePage` 0 / `getLegacyPageDefinitions` 0 / `LegacyPageDefinition|LegacyPageContext` 0；`legacy-pages` 仅 4 处，全部在 `tools/home/home-contract.test.ts` 的「断言该文件不存在」退役校验里。

## 3. 通道 33 → 34 执法点核对（对照 b-0 §8）

| 文件 | 处理 |
|---|---|
| `src/shared/ipc-contract.ts` | 计数注释 ×2、`IpcContract` 新键、`IPC_CHANNELS`、`FEATURE_IPC_CHANNELS`、`PRELOAD_INVOKE_CHANNELS`；`IPC_CHANNEL_LIST` 由常量派生自动含新通道 |
| `src/main/ipc/ipc-registry.test.ts` | 注释 33→34 / 17→18；新增 `PIPELINE_CHANNELS` 并入 `ALL_CHANNELS`；`REAL_FEATURES` 增 pipeline；长度 / owned / Set / preload keys / handlers.size 全改 34；标题改「18 个功能 / 34 通道」 |
| `tools/settings/ipc-contract.test.ts` | 全部计数 33→34；新增 pipeline 常量/归属/preload 对齐与归属互斥断言；mounts 顺序与 preload 方法清单补 pipelineCommand |
| `tools/subtitle/contract.test.ts` | 标题与四处 34 |
| `tools/library/contract.test.ts` | 注释、标题、list / Set 34 |
| `src/main/ipc.ts` | L87/L90 注释 34 + 装配表 |

- `pipeline:state` / `pipeline:log` 未进入 `IpcContract` / `IpcEventContract` / `PRELOAD_EVENT_CHANNELS`，业务通道计数只增 1。

## 4. 生命周期（ADR D4）

- 懒启动：`app.whenReady()` → `createWindow()` 之后 `ensurePipelineDaemon().start()`，失败降级 `failed`，不阻塞首屏、不伪造 ready。
- 跨页存活：页面挂载/卸载不发 quit、不 terminate；daemon 生命周期归主进程。
- 退出收口：`window-all-closed` 的 `Promise.allSettled` 追加 `terminatePipelineDaemon('应用退出')`，与下载队列、播放器 daemon 并行收口。
- `pipeline:state` 广播到全部存活窗口；`pipeline:log` 同时广播渲染层并写主进程日志（两路都留）。

## 5. 生产状态文件保护

- 本包未对生产状态起过 daemon：全程只跑静态测试、`test:pipeline:python`（子进程数据根均指 `%TEMP%`）与七页巡检（`VT_DATA_ROOT=%TEMP%` 隔离）。
- 指纹 A/B（size / sha256 / mtime_ns）**逐位一致**：

| 对象 | 值 |
|---|---|
| size | `930606` |
| sha256 | `CFA941A7945996E1F7D24C8EE523F16A9E9CE8AD54FA39072C72D7243AA46775` |
| mtime | `2026-11-27T21:54:38.3341664+08:00` |

- 生产 `data/` 无 `pipeline_daemon.lock`、无 `pipeline_daemon.crash.json`；系统无 python / pythonw / electron / ffmpeg / mpv 残留。

## 6. 门禁数字

| # | 门禁 | 命令 | 结果 |
|---:|---|---|---|
| 1 | 类型 | `npm run typecheck` | **0 错**（node + web） |
| 2 | 构建 | `npm run build` | exit 0；main **47** / preload **5** / renderer **164** modules（B-1 基线 44/4/151） |
| 3 | 语法 | `npm run test:syntax` | 41 脚本，失败 **0** |
| 4 | home | `npm run test:home` | **5/5**（导航 **7**、legacy **0**；较基线 4 项新增 1 条退役断言） |
| 5 | blocks | `npm run test:blocks:scan` | 14 规则，violations **0**，files 0 |
| 6 | ipc 契约 | `npm run test:ipc` | **12/12**，业务通道 **34** |
| 7 | subtitle 契约 | `npm run test:subtitle:contract` | **7/7**，通道 **34** |
| 8 | library 契约 | `npm run test:library:contract` | **9/9**，通道 **34** |
| 9 | ipc-registry 回归 | `node --import tsx --test src/main/ipc/ipc-registry.test.ts` | **58/58** |
| 10 | daemon 客户端单测 | `npm run test:pipeline:daemon` | **20/20** |
| 11 | pipeline python | `npm run test:pipeline:python` | **6/6**（不回退） |
| 12 | 七页巡检 | `electron tools/library/electron-library-pages.js` | exit **0**，导航 7，`#page-pipeline` textLength **293**，consoleErrors **[]** |

七页巡检明细（956×689 视口）：home 1134 / download 721 / library 102 / subtitle 1588 / edit 640 / **pipeline 293** / settings 3767 字符；除 edit 既有透明底外背景均 `rgb(23,27)`、字体非空、盒模型未塌陷。

daemon 客户端单测覆盖：ready 握手与 `startupMs`、并发按 requestId 关联、state `seq` 单调与过期帧丢弃、log 逐条透传（字段不重包）、退出码 1 连崩 3 次后 failed 且不再新建 transport、退出码 2/3 不重启且错误码透传、启动期 config 失败不进入重启循环、干净退出不重启、dispose 序列 write→end→kill 且幂等、常量冻结（1500ms / 3）、产品 argv 白名单（不含 fake/prod/data-root）、非法 action 本地 `invalid-request` 且不 spawn、非 JSON 行降级为日志。

## 7. 偏差与风险

1. **daemon 客户端单测全部走 fake transport**：真 Python spawn 路径由 `test:pipeline:python`（6/6）与 B-3 全链覆盖，本包未重复。
2. **七页巡检环境用假 Python CLI**：流水线页在该环境呈现「不可用」失败态（textLength 293），非 ready。ready 态与全链行为须由 B-3 用真 daemon + 临时数据根证明；本包只证明页面在场、非空、无 console 错误、真实走 IPC。
3. **`ai_calib` 只读**：冻结的 `PipelineStatus` 快照不含该字段，页面以只读说明呈现，**未编造取值**。若后续要在页面显示真实开关值，需在 daemon `status` 结果补字段——属扩冻结范围，单独回来批（ADR D6）。
4. **`env.d.ts` 口径**：基线 `Window.api` 原本只声明 `SubtitleApi`（Media/Editor/Player/Library 此前靠防御性收窄），本包只按冻结追加 `& PipelineApi`，未顺手回填历史交集，避免牵连其他页类型。
5. **测试侧适配**：`home-contract.test.ts` 断言由 4 项增至 5 项；两个 electron 检查器在 `legacy-pages.tsx` 不存在时按 0 条 legacy 处理（仅放宽该文件读取，不放宽其他断言）。
6. **out/ 已重建**：构建产物从旧 bundle 刷新，renderer 模块数 151→164。

## 8. 移交 B-3

- 离线全链（临时数据根 + 临时下载目录 + fake-stages）：入队 → 阶段推进 → 失败 → 重试 → 清空 → 落盘 → 重启幂等 → 单实例 → quit / 0 残留。
- 真实外网 0 请求的三证据（状态 A/B 指纹 + 启动参数日志 + 0 网络调用）。
- 7 页全接真核对表（逐页服务清单、无 mock 数据源）。
- pipeline 拔插 7→6→7 + 逐文件 sha256 复原。
- 全量回归（含 library 4 组 / editor 4 组 / pipeline python）。
- 流水线成功 / 空 / 失败三态截图 + 7 页导航截图。

