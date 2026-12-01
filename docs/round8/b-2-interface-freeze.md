# B-2 接口冻结（并行施工唯一基准）

- 日期：2026-11-30；性质：B-2 三个并行工作包的**接口与文件归属**约定，只冻结接口与分工，不替代 `pipeline-adr.md` 的 D1–D11。
- 类型事实源：`src/shared/types.ts` L1168–1368 已冻结 `PipelineStage/Job/Status`、`PipelineCommandAction`、`PipelineCommandResult`、`PipelineApi`、`PipelineStateEvent`、`PipelineLogEvent`、`PipelineControlsApi`。**任何人不得改这些类型的形状**，只接线。
- 契约事实源：`contracts/pipeline-service.schema.json`（9 op / 2 事件 / 10 错误码）。

## 1. 通道与事件名（唯一取值）

| 用途 | 常量位置 | 值 | 计不计业务通道 |
|---|---|---|---|
| 业务 invoke | `src/shared/ipc-contract.ts` `IPC_CHANNELS.pipelineCommand` | `pipeline:command` | 计（33 → **34**） |
| 主→渲染 状态 | `src/shared/pipeline-contract.ts` `PIPELINE_EVENT_CHANNELS.state` | `pipeline:state` | 不计（独立事件平面） |
| 主→渲染 日志 | `src/shared/pipeline-contract.ts` `PIPELINE_EVENT_CHANNELS.log` | `pipeline:log` | 不计 |
| 归属 | `FEATURE_IPC_CHANNELS.pipeline` | `['pipeline:command']` | — |
| preload 方法 | `PRELOAD_INVOKE_CHANNELS.pipelineCommand` | → `pipeline:command` | — |

- `pipeline:state` / `pipeline:log` **不进** `IpcContract` / `IpcEventContract` / `PRELOAD_EVENT_CHANNELS`，照 `player:state` 口径由 `pipeline-contract.ts` + `contextBridge.exposeInMainWorld('pipelineControls', …)` 暴露。
- 打开目录不新增通道，复用 `shell:open`；选下载目录复用 `settings:pickDirectory`。

## 2. 渲染层可见 API（preload 暴露面，冻结）

```ts
// window.api 追加（apiImpl 类型并集加 PipelineApi）
pipelineCommand(action: PipelineCommandAction): Promise<PipelineCommandResult>

// window.pipelineControls（独立平面，Object.freeze）
onPipelineState(cb: (payload: PipelineStateEvent) => void): () => void
onPipelineLog(cb: (payload: PipelineLogEvent) => void): () => void
```

`src/renderer/src/env.d.ts` 的 `Window` 增 `pipelineControls: PipelineControlsApi`，`api` 类型改为 `SubtitleApi & MediaApi & EditorApi & PlayerApi & LibraryApi & PipelineApi`（与 preload 的 `apiImpl` 并集逐项一致）。

## 3. 主进程 daemon 客户端（`src/main/services/pipeline-daemon.ts`，冻结导出）

仿 `player-daemon.ts` 的 configure/get/terminate/reset 形状，**函数名与形状不得改**：

```ts
export const PIPELINE_RESTART_LIMIT = 3
export type PipelineDaemonState = 'idle' | 'starting' | 'ready' | 'restarting' | 'failed'

export interface PipelineDaemonDeps {
  onState: (payload: PipelineStateEvent) => void
  onLog: (payload: PipelineLogEvent) => void
  log?: (scope: string, text: string, level?: 'info' | 'warn' | 'error') => void
}

export function configurePipelineDaemon(deps: PipelineDaemonDeps): void
export function getPipelineDaemon(): PipelineDaemonService
export function terminatePipelineDaemon(reason?: string): Promise<void>
export function resetPipelineDaemonForTest(): void
/** 供 IPC handler 直接调用的门面：等价 getPipelineDaemon().command(action)。 */
export function pipelineCommand(action: PipelineCommandAction): Promise<PipelineCommandResult>

export class PipelineDaemonService {
  readonly state: PipelineDaemonState
  readonly lastError: string | null
  start(): void                                       // 懒启动，幂等
  command(action: PipelineCommandAction): Promise<PipelineCommandResult>
  dispose(reason?: string): Promise<void>             // quit → 宽限 → killProcessTree
}
```

行为硬约束（来自 ADR，B-2 落地）：

1. spawn 参数**永不含** `--fake-stages` / `--allow-prod-state`；spawn 前做参数白名单校验（出现即拒启并记 error 日志）。
2. 数据根用 Python 生产默认（不传 `--data-root`），即与 Qt 同源 `DATA_DIR`；测试通过注入 transport / launch 配置改指 `%TEMP%`。
3. `pipeline:state` 差分帧按 `seq` 单调，收到乱序/过期帧丢弃；`pipeline:log` 逐条转发。
4. 崩溃重启预算 **≤3**（`PIPELINE_RESTART_LIMIT`），按 daemon 退出码计数：0 干净退出不重启；2 `already-running`、3 `refuse-prod-state` 不重启（配置性失败）；1 或其他非零计一次重启，超预算转 `failed` 并在 `lastError` 留原因。
5. **页面卸载不 terminate**；只有 `terminatePipelineDaemon()`（应用退出）与 `dispose()` 收口。
6. 首启失败（找不到 Python / ready 超时）→ `state='failed'`，`command()` 返回 `{ok:false,status:'failed',error:{code:'engine-error'|'internal',…}}`，**不伪造 ready**。
7. `startupMs` 从 ready 帧取，记 info 日志（B-1 冷启动 878–1053ms 已实测，此处只记录不设阈值）。

## 4. 主进程 IPC handler（`src/main/ipc/features/pipeline.ts`）

```ts
export const pipelineHandlers: FeatureIpcHandlers = {
  'pipeline:command': (_event, action) => pipelineCommand(action)
}
```

- 不在此文件做参数重校验之外的业务判断；op 合法性由 `PipelineCommandAction` 类型 + daemon 的 `invalid-request` 兜底。

## 5. 渲染层积木布局（`src/renderer/src/features/pipeline/`）

```
feature.json                 id=pipeline / nav 流水线 / section top / order 45 / icon sync
api.ts                       createPipelineApi(bridge) → { command(action), onState(cb), onLog(cb), openPath(path,reveal), browseDir(current) }
hooks/usePipelineWorkspace.ts 连接态 + 全量 status + seq 差分合并 + 操作封装（≤ 400 行）
page.tsx                     组合（≤ 600 行，硬上限）
components/…                  TaskCard / Toolbar / LogPanel / EmptyState / ConfirmDialog 等
styles/pipeline.css          本页私有样式（基类搬自 pages.css/components.css 的 pipeline 专属类）
```

- `api.ts` 是**唯一**接触 `pipeline:command` / `pipelineControls` 的文件；页面与组件不出现通道名字面量。
- 页面必须真实调 `pipeline.command`（`pipeline.status` 首拉 + `pipeline:state` 增量），不允许任何 mock 数据源。

## 6. 文件归属（互斥，避免并行冲突）

| 工作包 | 独占文件 |
|---|---|
| S1 契约与 IPC | `src/shared/ipc-contract.ts`、`src/shared/pipeline-contract.ts`(新)、`src/preload/index.ts`、`src/renderer/src/env.d.ts`、`src/main/ipc.ts`、`src/main/ipc/features/pipeline.ts`(新)、`src/main/index.ts`、`src/main/ipc/ipc-registry.test.ts`、`tools/settings/ipc-contract.test.ts`、`tools/subtitle/contract.test.ts`、`tools/library/contract.test.ts` |
| S2 daemon 客户端 | `src/main/services/pipeline-daemon.ts`(新)、`tools/pipeline/daemon.test.ts`(新)、`package.json` 仅新增 `test:pipeline:daemon` 一行 |
| S3 渲染层 | `src/renderer/src/features/pipeline/**`(新)、删 `src/renderer/src/pages/PipelinePage.tsx`、`src/renderer/src/app/legacy-pages.tsx`、`src/renderer/src/app/App.tsx` 的 legacy 合并路径、`src/renderer/src/data/mock.ts`、`src/renderer/styles/pages.css`、`src/renderer/styles/components.css`、`tools/home/home-contract.test.ts` |

- 跨包只允许通过 §3 / §2 / §4 的冻结签名互认；**不得**改别人的文件。若必须改，先停并回报。
- `_pipeline_daemon.py` / `pipeline.py` / `pipeline-service.schema.json` 三包皆只读。

## 7. 门禁（B-2 自审口径）

`npm run typecheck` → 0 错；`npm run build` → exit 0；`test:syntax` 0 失败；`test:home` 4/4（导航 7、legacy 0）；`test:blocks:scan` 0 违规；`test:ipc` 12/12（**34**）；`test:subtitle:contract` 34；`test:library:contract` 9/9（34）；`test:pipeline:python` 6/6 不回退。
