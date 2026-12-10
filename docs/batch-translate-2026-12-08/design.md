<!-- @version 4.22.5 -->

# 字幕批量翻译方案（主进程队列）

- 状态：**草案，待确认后实施**
- 日期：2026-12-08
- 范围：`字幕处理 → 字幕翻译`；不改页面结构、组件、样式与路由
- 目标：拖入多个 `.srt` 或文件夹，自动识别、排队、逐个翻译，失败不拖垮整批，线程不拥堵

---

## 1. 结论先行

1. **批量能力放在 Electron 主进程**，新增一个单例队列服务；Python 字幕服务契约不动，仍按「一个文件一次 `translate` 请求」执行。
2. **所有翻译（单文件 + 批量）统一走同一个队列**，并发默认 1，彻底避免「批量跑着、用户又点开始」时多个 Python 进程抢线程。
3. 复用现有 `translate:run` 通道和 `TranslateRunResult` 形状，只扩展可选字段；**不新增 IPC 通道**，40 通道契约与 preload 白名单不动。
4. **页面一行不用改**；但「文件夹/多文件」在渲染层入口就被 `subtitleDropIssue()` 和「只取第一个」挡掉了，必须放开这 2 处判断，否则主进程永远收不到目录路径。这是唯一无法绕开的渲染层改动，不涉及任何 UI 结构与样式。
5. 进度与结果全部走现有 `translate` scope 的日志 / 进度条 / 日志折叠面板；不新增控件。

---

## 2. 现状链路与单文件瓶颈

| 环节 | 文件 | 现状 |
|---|---|---|
| 拖拽入口 | `apps/desktop/src/renderer/src/features/subtitle/page.tsx:37-45` | 整页接管 drop，按当前段分发 |
| 字幕落点 | `apps/desktop/src/renderer/src/features/subtitle/hooks/useSubtitleWorkspace.ts:1227-1261` | `paths[0]` 只取第一个；多文件直接警告丢弃 |
| 后缀闸门 | `apps/desktop/src/renderer/src/features/subtitle/api.ts:99-107` | `subtitleDropIssue()` 只允许 `.srt`，目录直接被判非法 |
| 单文件执行 | `apps/desktop/src/renderer/src/features/subtitle/api.ts:211-218` | `translateRun({ src, options })` |
| 主进程适配 | `apps/desktop/src/main/services/subtitle-python.ts:1050-1157` | 每次调用起一个 Python 进程；内部 `threads` 默认 4 |
| 契约 | `contracts/subtitle-service.schema.json:168-210` | `translate` 只接受单文件 `src`，`additionalProperties: false` |
| Python 实现 | `<Python 引擎根>/src/features/_api/commands/translate.py:44-85` | `ThreadPoolExecutor(threads)` 按块翻译，单文件内并行 |
| 队列范式 | `apps/desktop/src/main/services/download-queue.ts:163-466` | 已有成熟的 FIFO / 并发钳制 / 去重 / 取消 / 退出收口 |
| 退出收口 | `apps/desktop/src/main/index.ts:536-551` | `Promise.allSettled([... cancelAllDownloads ...])` |

结论：现有单文件链路本身是「一次 IPC = 一个 Python 进程」。批量不能靠并发狂起进程解决，必须主进程排队。

---

## 3. 为什么 100% 纯后端做不到「拖文件夹」

Electron 的拖拽路径由渲染层 `shell.filePathForDroppedFile` 解析后，才经 IPC 传给主进程。目录路径在渲染层就被两处拦下：

1. `subtitleDropIssue(path)`：只要不是 `.srt` 就返回错误，目录路径必然命中；
2. `dropSubtitleFiles()`：`paths.length > 1` 时只取 `paths[0]`，其余静默丢弃。

所以主进程根本收不到「第二个文件」或「目录路径」。要做到用户要的「拖一堆文件 / 拖文件夹」，必须放开这两处判断。

**这不是改页面**：`page.tsx`、`TranslatePane.tsx`、CSS、primitives 全部不动；只改 `api.ts` 与 `useSubtitleWorkspace.ts` 里两个入口函数，约 30 行。

如果确实一个字都不能动渲染层，只能退化为 **Plan B：固定收件箱监视**（主进程 `fs.watch` 一个 `translate_inbox` 目录，用户把字幕丢进资源管理器里的该目录）。体验差且不符合「拖到这里」，不推荐。

---

## 4. 总体方案

```
拖入 1 个 .srt ───────────────→ 维持现状：解析入表，点「开始」翻译
拖入 N 个路径 / 文件夹
        │
        ▼
渲染层入口放行（仅 2 处判断）
        │  translateRun({ src: paths[0], paths, recursive: true, options })
        ▼
主进程 translate:run handler
        │
        ├─ 单文件：直接入队（1 个 item）
        └─ 批量：扫描器展开目录 → item 列表
        ▼
TranslateQueueService（单例，全局 FIFO）
  ├─ 并发上限（默认 1）
  ├─ 去重（realpath + 大小写归一）
  ├─ 单文件优先（可选）
  ├─ 每 item 复用 translateSubtitle()
  ├─ 失败隔离 / 连续失败熔断
  └─ 进度映射 + 日志节流
        ▼
Python subtitle-service（原有 translate op，一次一个文件）
        ▼
产物：源字幕同目录 `<stem>.zh.srt`（unique 防覆盖）
```

---

## 5. 后端设计

### 5.1 扫描器：`main/services/subtitle-scan.ts`（新增）

职责：把用户拖入的「文件 + 文件夹混合列表」展开成确定的 `.srt` 任务列表。

```ts
export interface ScanInput {
  paths: string[]
  recursive?: boolean      // 默认 true
  target: string           // 用于识别「已有译文」
  maxFiles?: number        // 默认 1000
  maxDepth?: number        // 默认 8
}

export interface ScanItem {
  src: string
  origin: 'file' | 'dir'   // 显式文件 vs 目录扫描出来的
}

export interface ScanResult {
  files: ScanItem[]
  skipped: Array<{ path: string; reason: string }>
  totalSeen: number
}
```

规则：

| 规则 | 说明 |
|---|---|
| 显式文件 | 后缀 `.srt` 直接收；`.ass/.ssa/.vtt/.json` 记为跳过「当前只支持 .srt」；其它跳过「不是字幕」 |
| 显式文件夹 | 递归扫描；`recursive=false` 时只看一层 |
| 大小写 | `.SRT` 同样接受 |
| 排序 | 目录内按 `Intl.Collator('zh', { numeric: true })` 自然排序，保证「第2集」在「第10集」前 |
| 目录排除 | `.git`、`node_modules`、`$RECYCLE.BIN`、`System Volume Information`、以 `.` 开头的隐藏目录 |
| 链接 | 默认跳过符号链接 / junction，避免跨盘与环；需要时用环境变量打开 |
| 已有译文 | 目录扫描时，若同目录已存在 `siblingOutput(src, targetSuffix(target))`，记为跳过「已有译文」；**显式拖入的文件不跳过**，走 unique 重译 |
| 派生文件 | 目录扫描排除本应用产物：`.zh.srt` / `.zh-tw.srt` / `.en.srt` / `.ja.srt` / `.ko.srt`（按当前目标）、`.bilingual.srt`、`.calib*.srt`、`.ai.srt`，以及带 `(2)` 后缀的变体 |
| 空文件 | `size === 0` 记为跳过「空文件」 |
| 去重 | `fs.promises.realpath`（失败回退 `path.resolve`）+ Windows 小写，作为 key；扫描全程异步，避免阻塞主进程 |
| 上限 | 超过 `maxFiles` 直接报错，不做「悄悄只跑前 N 个」；错误信息带实际数量，提示缩小目录或调大 `VT_TRANSLATE_BATCH_MAX_FILES` |
| 盘符根 | 直接拖 `D:\` 这类根目录时拒绝，提示拖具体文件夹 |

> 只支持 `.srt` 是有意的：TS 侧预览、排布重写、保存读回都按 SRT 走；Python 虽能读 `.ass/.vtt`，但会让「批量产物能否回读」出现第二套语义。需要时可作为二期单独验证。

### 5.2 队列：`main/services/translate-queue.ts`（新增）

参照 `download-queue.ts` 的成熟结构，但任务体是 `translateSubtitle()`。

```ts
type EntryState = 'queued' | 'running' | 'done' | 'failed' | 'skipped' | 'canceled'

interface QueueEntry {
  id: string
  src: string
  origin: 'file' | 'dir' | 'single'
  options: Partial<TranslateConfig>
  out?: string                  // 仅显式单文件 out
  wantCues: boolean             // 仅单文件 true
  state: EntryState
  batch: BatchContext
  index: number                 // 批次内序号
  controller?: AbortController
  chunkPct: number              // 当前文件块进度 0-100
}
```

核心规则：

1. **单例**：在 `ipc/features/translate.ts` 模块级只创建一次，应用生命周期内唯一。
2. **并发**：`VT_TRANSLATE_BATCH_CONCURRENCY`，默认 **1**，钳制 1–4。默认 1 时，同一时刻只有一个 Python 进程、最多 `threads` 个翻译请求在飞。
3. **FIFO**：普通批次严格按入队顺序；显式单文件（用户点「开始」）进高优先级队列，避免 500 个文件的大批次把交互请求堵几小时。高优先级仍然受并发上限约束。
4. **去重**：key = 规范化绝对路径；在 `queued/running` 中存在即跳过，标记 `duplicate`，不占槽。支持同一文件被两个批次同时拖入。
5. **批次上下文**：每个 `translate:run` 调用创建一个 `BatchContext`，记录 `pending` 数量；每个 item 完成/失败/跳过时递减，归零时 resolve 该次 IPC，天然支持「多个批次同时在队列里」。
6. **限流间隔**：文件之间默认 250ms 间隔（`VT_TRANSLATE_BATCH_GAP_MS`），降低连续打满翻译端点的概率。
7. **批次顺序**：每个批次先入队一个 `scan` 占位任务，扫描完成后把本批 item 插到该占位任务的位置（`normal.unshift`），再释放占位。这样两批同时拖入时，不会因为「大文件夹扫得慢、小文件夹扫得快」而让小批次插队；同批内部仍按自然排序。
8. **取消**：`cancelAll(reason)`：
   - 排队 item → 移出队列，标记 canceled，resolve 所属批次；
   - 运行 item → `AbortController.abort()`，由 `python-cli` 的进程树终止逻辑收口；
   - 正在扫描的批次 → 置 canceled 标志，扫描循环每进入一层检查一次，尽快退出；
   - 最多等 5s，之后交给应用退出流程。
9. **退出收口**：`main/index.ts` 的 `window-all-closed` 里追加 `cancelAllTranslations('应用退出')`，与下载队列并列。
10. **状态查询**：`snapshot()` 返回 `{queued, running, batches}`，只含路径/状态/计数，**不含 options 与任何密钥**；供测试/诊断，不暴露 IPC。

### 5.3 执行：复用 `translateSubtitle()`，不复制业务

每个 item 的执行体就是现有函数：

```ts
await translateSubtitle(
  { src, out, options },
  {
    onLog: (scope, text, level) => queueLog(entry, text, level),
    onProgress: (scope, label, pct) => queueProgress(entry, pct),
    getConfig: () => batchConfigSnapshot,
    signal: entry.controller.signal
  }
)
```

需要给 `subtitle-python.ts` 补两处小能力：

1. `SubtitleAdapterDeps` 增加 `signal?: AbortSignal`；`invokeSubtitleService()` 的 options 增加 `signal`，并透传给 `runner({ ... signal })`。`python-cli.ts:507-511` 已实现 abort → 终止进程树，只差这一层透传。
2. 抽出 `resolveTranslatePlan()`（纯校验）：引擎白名单、DeepL 密钥、目标语言、线程钳制。批量在扫描前做一次预检，避免 1000 个文件逐个报「不支持的引擎」。`translateSubtitle()` 内部改为调用它，行为不变。

**所有 `translate:run` 都进队列**，包括单文件。这样不存在「批量 + 单文件」两条并发路径。单文件在队列空闲时立即执行，用户无感；队列忙时日志显示「排队中，前面还有 N 个」。

### 5.4 输出与跳过

| 场景 | 输出 | 策略 |
|---|---|---|
| 单文件（现有） | `<dir>/<stem>.<targetSuffix>.srt`（简体中文即 `.zh`） | `uniquePath`，不覆盖 |
| 单文件显式 `out` | 指定路径 | `overwrite`，保持现状 |
| 批量 · 显式拖入的文件 | 同目录 `<stem>.<targetSuffix>.srt` | `uniquePath`，允许重译出 `(2)` |
| 批量 · 目录扫描出的文件 | 同目录 `<stem>.<targetSuffix>.srt` | 已存在则跳过；不存在才翻 |
| 批量 + 显式 `out` | 忽略 | 记 `[override-ignored]`，产物仍写各源同目录 |

目标后缀复用 `subtitle-python.ts` 的 `SUFFIX` / `targetSuffix()`（需导出）。这样扫描器的「已有译文」判断与适配层实际落盘完全同源，不会出现「扫描以为没有、执行时又生成 (2)」。

### 5.5 进度与日志：不新增 UI

现有翻译页已经有进度条和可折叠日志（`TranslatePane.tsx:322-352`），批量直接复用：

- **进度**：`progress('translate', label, pct)`。
  - `totalFiles` = 扫描到的全部候选（含跳过）；分母 = `totalFiles - skipped`（真正要跑的文件数）。
  - `pct = floor(((已完成 + 当前文件块进度/100) / 可执行数) * 100)`，封顶 99，结束 100。
  - Python `translate.py` 每完成一块会输出 `[3/12] 块完成`；队列用正则解析这行，换算当前文件块进度。解析不到就退化为「文件级进度」。
  - 进度事件自身也要节流：同一批次最多 4 次/秒，且只有整数百分比变化时才发 IPC，避免 1000 个文件 × 几十个块把渲染层刷爆。
  - label 示例：`批量 3/34 · 8% · 第03集.srt`。
- **日志**：沿用 `translate` scope。
  - 批次开始：`[批次 B1] 发现 37 个 .srt（跳过 3 个，待翻译 34 个），并发 1，目标 简体中文`。
  - 每个文件：`[批次 B1 · 3/34] 开始 xxx.srt`；成功/失败各一行。
  - 批次结束：`[批次 B1] 完成：成功 32 / 失败 2 / 跳过 3；共 12,345 条，未译出 18 条；耗时 12m03s`。
  - 失败清单：前 10 个逐条列，剩余 `…另有 N 个`。
- **日志节流**（必须做）：UI 的 `logs` 数组没有上限，1000 个文件 × 每文件十几行会撑爆内存与渲染。
  - 批次 ≤ 20 个文件：保留适配层全部日志。
  - 批次 > 20 个文件：只保留每文件的开始/结束/失败 + 批次汇总；`[翻译] 引擎/线程/输出`、`[排布]` 等 `dim` 行不再转发；`[i/n] 块完成` 只用于进度，不写日志。
  - `warn` / `err` 永远保留。

### 5.6 失败隔离与熔断

- 单文件失败（不存在、解析失败、写盘失败、超时）→ 该 item `ok=false`，**队列继续**。
- 连续失败熔断：连续 3 个 item 因「引擎不可用 / 端点不可用 / 密钥缺失 / 设置未就绪」失败 → 停止剩余任务，标记为 skipped，批次返回明确错误：
  `翻译引擎连续失败 3 次，已停止剩余 34 个任务；请检查引擎设置后重试。`
- 判定依据：`translateSubtitle()` 增加可选 `errorCode`，从服务信封的 `error.code` 回填（`engine-error` / `engine-unavailable` / `secret-missing` / `settings-not-ready`）；不靠错误文案做字符串匹配。
- 解析失败、文件不存在属于「单文件问题」，不触发熔断。
- 超时沿用现有：单文件 30 分钟硬超时 + 180s 无输出心跳；超时只影响当前文件。
- v1 不做自动重试：失败项在总结里列出，把失败的字幕重新拖入即可重试；避免在端点限流时放大请求。

### 5.7 结果聚合：保持旧 `TranslateRunResult` 形状

`translate:run` 仍返回 `TranslateRunResult`，新增可选 `batch` 字段；旧渲染层不认识也会忽略。

```ts
export interface TranslateBatchItemResult {
  src: string
  out?: string
  ok: boolean
  total: number
  errors: number
  error?: string
  skipped?: boolean
  reason?: string
}

export interface TranslateBatchInfo {
  /** 扫描到的候选总数（含 skipped）；succeeded + failed + skipped = totalFiles。 */
  totalFiles: number
  succeeded: number
  failed: number
  skipped: number
  totalCues: number
  failedCues: number
  seconds: number
  items: TranslateBatchItemResult[]
}

export interface TranslateRunResult {
  ok: boolean
  error?: string
  /** 服务信封 error.code 的回填；队列按它判断是否熔断。 */
  errorCode?: string
  out?: string
  errors?: number
  total?: number
  cues?: CueDto[]
  batch?: TranslateBatchInfo   // 新增，仅批量
}
```

单文件：`cues` 照旧返回，表格行为不变。
批量：**不返回 cues**（避免 1000 个文件的全量 cue 走 IPC），`out` 取第一个成功产物，`total/errors` 为全批汇总；渲染层只更新日志/进度，不动表格。

---

## 6. 接口与类型改动

### 6.1 `shared/types.ts`

```ts
export interface TranslateRunOptions {
  src: string
  out?: string
  options?: Partial<TranslateConfig>
  /** 批量入口：文件/文件夹绝对路径；有值即批量扫描。 */
  paths?: string[]
  /** 文件夹是否递归，默认 true。 */
  recursive?: boolean
}
```

`TranslateRunResult` 增加上面的 `batch?` 与 `errorCode?`。

### 6.2 `ipc/features/translate.ts`

```ts
const queue = new TranslateQueueService({
  runner: translateSubtitle,
  onLog: log,
  onProgress: progress
})

export const translateHandlers = {
  [IPC_CHANNELS.translateRun]: (_event, options: TranslateRunOptions) =>
    queue.run(options)
} satisfies FeatureIpcHandlers

export function cancelAllTranslations(reason = '应用退出'): Promise<void> {
  return queue.cancelAll(reason)
}
```

**不新增通道**：`translate:run` 的 args 仍是 `[options: TranslateRunOptions]`，preload 的 `translateRun` 原样透传，40 通道契约测试不用改。

### 6.3 `main/index.ts`

在退出收口数组里加一项：

```ts
cancelAllTranslations('应用退出'),
```

---

## 7. 前端最小改动（不改页面）

只动两个逻辑文件，共约 30 行；`page.tsx` / `TranslatePane.tsx` / CSS / primitives 不动。

### 7.1 `api.ts`

```ts
/** 目录也放行：是否真的是目录由主进程 stat 判断。 */
export function subtitleDropIssue(path: string): string | null {
  const value = path.trim()
  if (!value) return '没有取到文件路径'
  if (/\.(ass|ssa|vtt|json)$/i.test(value)) {
    return '.ass / .ssa / .vtt 批量翻译暂不支持，请先转成 .srt'
  }
  return null   // 目录、.srt、未知后缀都交给后端判定
}

export async function runTranslateBatch(
  api: SubtitleApi,
  paths: string[],
  draft: TranslateDraft
): Promise<TranslateRunResult> {
  return api.translateRun({
    src: paths[0] || '',
    paths,
    recursive: true,
    options: buildTranslateRunOptions(draft)
  })
}
```

### 7.2 `useSubtitleWorkspace.ts` 的 `dropSubtitleFiles()`

翻译段分支改为：

```ts
const isBatch = paths.length > 1 || !/\.srt$/i.test(paths[0])

if (isBatch) {
  if (!window.confirm(
    `将批量翻译 ${paths.length} 个路径（文件夹内 .srt 会一并扫描）到「${tlOptions.target}」，继续？`
  )) {
    // 取消则退回旧行为：第一个是 .srt 就只载入它
    if (/\.srt$/i.test(paths[0])) { /* readSubtitlePath + applyTranslateFile */ }
    return false
  }
  setBusy((p) => ({ ...p, translate: true }))
  setTlProgress({ pct: 0, label: '扫描字幕…' })
  try {
    const result = await runTranslateBatch(api, paths, tlOptions)
    pushLog('translate', result.error || '批量翻译完成', result.ok ? 'ok' : 'warn')
    setTlProgress({
      pct: 100,
      label: result.ok
        ? `批量完成 ${result.batch?.succeeded ?? 0}/${result.batch?.totalFiles ?? paths.length}`
        : '批量结束（有失败，见日志）'
    })
    return result.ok
  } finally {
    setBusy((p) => ({ ...p, translate: false }))
  }
}
```

要点：

- **单文件 `.srt` 完全走原路径**：载入表格，点「开始」。
- **开关检查照旧**：批量分支先复用 `runTranslate` 的 `tlOptions.enabled` 前置检查；未开启「字幕翻译」时只提示，不扫描、不入队。
- **多文件 / 文件夹**：确认后直接批量执行（drop-to-run）。确认框用 `window.confirm`，与现有「强制重校」一致，不新增页面组件。
- **校准段不受影响**：`target === 'calib'` 分支仍保持原来的「单文件 + 必须 `.srt`」判断，目录与多文件照旧拒绝；批量只发生在翻译段。
- 若 `result.batch` 不存在（旧主进程 / 功能开关关闭），按单文件结果处理并提示「当前宿主未启用批量翻译」，不假装整批完成。
- 批量执行期间 **不覆盖 `tlCues` / `tlSrc`**，避免把 A 文件的译文显示在 B 文件名下，导致「保存」写错内容。
- 批量过程中用户再点「开始」：`busy.translate` 已为 true，按钮禁用；若通过其他入口触发，单文件会进高优先级队列，不会并发起第二个 Python 进程。
- 批量过程中再拖入新的一批：追加到同一全局队列，日志给出「前面还有 N 个」；进度条显示当前正在跑的那个文件，不会同时开两个批次。
- 因此 hook 里的 `busy.translate` 建议用 `batchDepthRef` 计数（进入 +1、finally -1，>0 即忙），不要用单个布尔：否则第一批的 `finally` 可能在第二批已开始时把按钮提前解锁。
- 第二批的扫描阶段不要把进度条重置成 0；只有队列空闲、且没有单文件在跑时才设置 `扫描字幕…`，否则只写一条 `[队列] 已接收新一批，扫描中…`。

> 本期只做「拖拽」入口；文件夹图标按钮仍走 `pickSrt(openFile)`，不改系统对话框，避免影响校准段对 `pickSrt` 的复用。需要「点按钮选文件夹」时，二期给 `pickSrt` 加 `allowDirectory` 选项即可。

---

## 8. 配置项（全部环境变量，不加设置页）

| 变量 | 默认 | 范围 | 作用 |
|---|---|---|---|
| `VT_TRANSLATE_BATCH` | `on` | `on/off` | 总开关；`off` 时 `paths` 直接报错，单文件不受影响 |
| `VT_TRANSLATE_BATCH_CONCURRENCY` | `1` | 1–4 | 同时跑几个文件（几个 Python 进程） |
| `VT_TRANSLATE_BATCH_MAX_FILES` | `1000` | 1–5000 | 单次批量扫描上限 |
| `VT_TRANSLATE_BATCH_DEPTH` | `8` | 1–32 | 文件夹递归深度 |
| `VT_TRANSLATE_BATCH_GAP_MS` | `250` | 0–5000 | 文件之间的间隔 |
| `VT_TRANSLATE_QUEUE_MAX` | `3000` | 1–10000 | 全局排队 item 上限 |

线程拥堵口径：**并发 × 单文件 threads = 同时在飞的翻译请求数**。默认 `1 × 4 = 4`；即使用户把界面线程数拉到 16，也只是一个进程内的 16 个请求，不会变成 16 个 Python 进程。

---

## 9. 异常矩阵

| 情况 | 行为 | 用户看到 |
|---|---|---|
| 拖入目录为空 | 不启动翻译 | `没有找到可翻译的 .srt 文件` |
| 目录里只有 `.zh.srt` | 全部跳过 | `发现 0 个待翻译；跳过 12 个已有译文` |
| 重复拖同一文件 | 第二次跳过 | `已在队列中，已跳过` |
| 文件被删除 / 改名 | 该 item 失败，继续 | `xxx.srt：字幕文件不存在` |
| 字幕解析失败 | 该 item 失败，继续 | `xxx.srt：字幕没有任何 cue` |
| 引擎不可用 | 连续 3 次后熔断 | `翻译引擎连续失败 3 次，已停止剩余 N 个任务` |
| 单个文件超时 | 该 item 失败，继续 | `xxx.srt：字幕服务超时` |
| 输出路径被占用 | `uniquePath` 生成 `(2)` | 日志给出实际产物名 |
| 应用退出 | 排队清空，运行中 abort | 下次启动无残留 `python.exe` |
| 批量中途想停 | 本期无取消按钮；退出应用即取消 | 二期可加 `translate:batchCancel` 通道与按钮 |
| 批量超过上限 | 整批拒绝，不部分执行 | `单次最多 1000 个，本次 1532 个` |
| 渲染层刷新/切页 | 主进程队列继续；回来收不到历史进度 | 日志面板重新打开后只有新事件（现有单文件同样限制；二期可加状态通道） |

---

## 10. 测试与验收

### 10.1 单元测试（新增）

`tools/subtitle/translate-batch-scan.test.ts`

- 单文件 `.srt` / 大写 `.SRT` / `.ass` 跳过 / 空文件跳过；
- 递归 2 层、自然排序、隐藏目录与 `node_modules` 跳过；
- `.zh.srt`、`.bilingual.srt`、`.calib.srt` 排除；
- 同目录已有 `.zh.srt` 时标记跳过；
- 重复路径 / 大小写重复只保留一个；
- 超上限报错、根目录拒绝。

`tools/subtitle/translate-queue.test.ts`（fake runner，不启动 Python）

- 并发 1：3 个任务严格串行，最大 running=1；
- 并发 2：最大 running=2，完成顺序可乱但结果按入队顺序聚合；
- 重复 key 跳过；
- 单文件高优先级先于批次；
- 失败继续；连续 3 次 engine 错误熔断；
- 排队取消 / 运行中 abort / `cancelAll`；
- 进度映射：块日志 `[3/12]` → 25%；
- 批量结果 `batch` 计数与单文件 `cues` 兼容。

### 10.2 回归

- `npm run typecheck`
- `npm run test:ipc`
- `cd apps/desktop && node --import tsx --test src/main/ipc/ipc-registry.test.ts`（确认 40 通道 / preload 40 方法不变）
- `npm run test:subtitle:contract`
- `npm run test:subtitle:translate-layout`（单文件排布不受影响）
- `npm run test:subtitle:export`

### 10.3 手动验收清单

1. 拖 3 个 `.srt` → 3 个 `.zh.srt`，顺序与拖入顺序一致，表格保持原样。
2. 拖一个含 20 个 `.srt`（含 2 层子目录）的文件夹 → 全部翻译；非 `.srt` 与已有译文计入「跳过」。
3. 同一文件夹再拖一次 → 全部跳过「已有译文」，不产生 `(2)`。
4. 单文件拖入 → 仍只载入表格；点「开始」后正常翻译，行为与改动前逐字一致。
5. 批量运行中，另拖一个单文件并点「开始」→ 日志显示排队；同一时刻 `tasklist` 里只有一个字幕 Python 进程。
6. 界面线程数设为 8、批量 50 个 → 网络/CPU 平稳，无进程风暴。
7. 翻译到第 5 个时把第 10 个文件删掉 → 第 5 个完成后继续，第 10 个失败，其余继续。
8. 断网 → 连续 3 个失败后熔断，剩余标记跳过，日志给出明确原因。
9. 批量运行中直接关窗口 → 进程列表无残留 `python.exe`；重开应用可正常翻译。
10. 对比改动前后 `TranslatePane` DOM、CSS、`page.tsx` → 无变化。

---

## 11. 实施顺序与工作量

| 阶段 | 内容 | 预估 |
|---|---|---|
| 1 | `translate-queue.ts` 队列 + 单文件全量入队 + 单测（fake runner） | 1 天 |
| 2 | `subtitle-scan.ts` 扫描器 + 单测 | 0.5 天 |
| 3 | `subtitle-python.ts`：`signal` 透传、`resolveTranslatePlan()`、导出 `targetSuffix` | 0.5 天 |
| 4 | `shared/types.ts` + `ipc/features/translate.ts` + `main/index.ts` 退出收口 | 0.5 天 |
| 5 | `api.ts` + `useSubtitleWorkspace.ts` 入口放行与批量调用 | 0.5 天 |
| 6 | 回归 + 手动验收 + 日志节流调参 | 1 天 |
| 合计 | | **约 4 人天** |

建议分两次提交：

1. 后端队列 + 单文件全量走队列（此阶段行为应完全不变，先过回归）；
2. 扫描器 + 渲染层入口放行（开启批量）。

这样即使批量入口有问题，单文件翻译也不会被拖下水。

---

## 12. 风险与回滚

| 风险 | 影响 | 对策 |
|---|---|---|
| 文件夹扫描过大 | 卡顿、误翻大量文件 | 1000 上限、确认框、系统目录排除、根目录拒绝 |
| 引擎限流 | 连续失败、封号风险 | 并发 1、250ms 间隔、连续 3 次熔断 |
| 日志洪水 | UI 卡死 | 大批次只留关键行；块日志转进度 |
| 重复翻译 | 产物垃圾 | 目录扫描跳过已有译文 + 派生后缀过滤 |
| 单文件被批量堵住 | 交互变慢 | 单文件高优先级队列 |
| 退出残留进程 | 后台占资源 | `cancelAll` + AbortSignal + 5s 宽限 + python-cli 进程树终止 |
| 批量结果污染表格 | 保存写错内容 | 批量不返回 cues，不动 `tlCues/tlSrc` |
| 契约被破坏 | 全链路回归 | 不新增通道、不改 Python schema；只扩展可选字段 |

**回滚**：设 `VT_TRANSLATE_BATCH=off` 即恢复「只接受单文件」；代码层面回滚第 2 次提交即可，第 1 次（队列化）对用户不可见。

---

## 13. 需要确认的 3 个产品选择

1. **批量触发方式**：本文按「拖入即扫描并开始（批量入口弹确认框）」设计；若更希望「拖入只入队，点『开始』才跑」，需要多一个 `pendingBatch` 状态，改动仍在 hook 内，不涉及页面。
2. **已有译文**：目录扫描默认跳过 `.zh.srt`；如果希望重译并覆盖，改成 `unique` 或 `overwrite` 即可。
3. **输入格式**：一期只收 `.srt`；`.ass/.vtt` 是否纳入，取决于是否需要保证「批量产物可回读预览」。

---

## 14. 附：关键代码骨架

```ts
// translate-queue.ts
export class TranslateQueueService {
  private running = 0
  private readonly high: QueueEntry[] = []
  private readonly normal: QueueEntry[] = []
  private readonly keys = new Set<string>()
  private readonly batches = new Set<BatchContext>()

  async run(options: TranslateRunOptions): Promise<TranslateRunResult> {
    const plan = resolveTranslatePlan(options)
    if (!plan.ok) return { ok: false, error: plan.error }

    const scan = options.paths?.length
      ? await collectSubtitleSources({ ... })
      : singleItem(options)

    if (!scan.files.length) {
      return { ok: false, error: '没有找到可翻译的 .srt 文件', batch: emptyBatch(scan) }
    }
    if (scan.files.length > maxFiles) {
      return { ok: false, error: `单次最多 ${maxFiles} 个，本次 ${scan.files.length} 个` }
    }

    const batch = createBatchContext(scan)
    for (const [index, item] of scan.files.entries()) {
      const key = canonicalKey(item.src)
      if (this.keys.has(key)) {
        batch.skip(item, 'duplicate')
        continue
      }
      this.keys.add(key)
      this.enqueue({ ...item, index, batch, state: 'queued' })
    }
    this.pump()
    return batch.promise
  }

  private pump(): void {
    while (this.running < this.concurrency) {
      const entry = this.high.shift() ?? this.normal.shift()
      if (!entry) break
      entry.state = 'running'
      this.running += 1
      void this.runEntry(entry)
    }
  }

  private async runEntry(entry: QueueEntry): Promise<void> {
    entry.controller = new AbortController()
    try {
      const result = await this.runner(
        { src: entry.src, out: entry.out, options: entry.options },
        this.adapterDeps(entry)
      )
      entry.batch.settle(entry, result)
    } catch (error) {
      entry.batch.settle(entry, { ok: false, error: String(error) })
    } finally {
      this.running -= 1
      this.keys.delete(canonicalKey(entry.src))
      this.pump()
    }
  }
}
```

```ts
// BatchContext 的核心：归零才 resolve 本次 IPC
settle(entry: QueueEntry, result: TranslateRunResult): void {
  if (result.ok) this.succeeded += 1
  else this.failed += 1
  this.totalCues += result.total ?? 0
  this.failedCues += result.errors ?? 0
  this.items[entry.index] = { src: entry.src, out: result.out, ok: result.ok, ... }
  this.pending -= 1
  if (this.pending === 0) this.resolve(this.toRunResult())
}
```
