# A-2 报告：TS 侧接真 + 页面重写 + mock 退役

- 日期：2026-11-29
- 范围：Round8 A-2 做完即停，**不进 A-3**；A-1 落地的无 Qt Python `library.scan` / `library.thumbs` 经 IPC 三通道接到 Electron 主进程与渲染层；重写视频库页面为真扫描状态机；退役 preview / mock / legacy 样式。
- 上游：A-1 服务层（`_library_service.py` / `_library_cli.py`，冻结不改）；契约与裁决见 `library-adr.md` §6 / §10 / §11。
- 测试根：TS `D:\Agent Work\软件开发\视频工具箱-TypeScript`；Python 生产根 `D:\Agent Work\软件开发\视频工具箱`（冻结只读，本包零改动）。

## 0. 回执摘要（按任务书口径）

| 项 | 结果 |
|---|---|
| 新增/改动文件 | TS 新建 5、改动 21、删除 2；另新建语法门禁 1、冒烟脚本 1（见 §1） |
| `page.tsx` 行数 | **265 行**（硬指标 ≤600；只依赖 `props.api / config / events`，页面内无通道名字符串） |
| 通道面 | 业务通道 **30 → 33**；新增且仅新增 `library:scan` / `library:thumbs` / `shell:open`；导航仍 **7** |
| 归属裁决 | **未降级**：`library` 独立组 2 通道，`shell` 独立组 1 通道；blocks 实测 0 违规，无需并入 `dialog`（ADR §11.2） |
| 退役项 | 整文件删 2、条目/mock 删 2 组、legacy 样式删 5 规则块、占位通道登记删 1 套；grep 全部 0 引用（§5） |
| 状态机实测 | 六态全观测：idle / scanning / invalid(dir-not-found) / empty / failed(tool-missing) / success（§6） |
| 冒烟 sidecar | 条目 **2**；缩略图 naturalWidth **260 / 260**；consoleErrors **0**；残留 python/ffmpeg **0**；exit **0**，red=0（§7） |
| 门禁 10 项 | 全绿，数字见 §8；另 `test:syntax` 36 脚本 0 失败、registry 直跑 58/58 |
| 进程残留 | electron / python / pythonw / ffmpeg 系统级残留 **0** |
| 学习库零写入 | KB 跑前/跑后 sha256 + size + mtime_ns **逐位一致**（§9） |
| 外部漂移 | `page.py` ` M`（11/27 07:48，Qt 并行开发）单列，不判红（§10） |

## 1. 新增 / 改动文件（路径 + 行数）

行数为当前实跑 `Get-Content` 计数；TS 工程根无 VCS，基线行数取自 A-0 `library-inventory.md`。

### 1.1 主进程 / 共享契约（新建）

| 文件 | 类型 | 行数 | 说明 |
|---|---|---|---|
| `src\main\services\library-python.ts` | 新建 | 718 | Python sidecar 适配层：信封校验、NDJSON 事件（scope=library）、超时/收口、wire→DTO 严格解析、缩略图缓存读 data URL |
| `src\main\ipc\features\library.ts` | 新建 | 20 | `library:scan` / `library:thumbs` handler，转发参数与日志/进度事件 |
| `src\main\ipc\features\shell.ts` | 新建 | 63 | `shell:open` handler：绝对路径 + 存在性校验；`reveal=true`→`showItemInFolder`，否则 `openPath`（空串=成功）；依赖可注入 |
| `tools\library\electron-library-smoke.js` | 新建 | 328 | 隔离 Electron 冒烟：fixture 真视频、五态断言、缩略图解码、console 错误收口、残留快照、看门狗 |
| `tools\gates\check-syntax.mjs` | 新建 | 74 | 脚本语法前置门禁：递归 `node --check` 全部 `tools/**/*.js/*.mjs`，任一失败 exit 1 |

### 1.2 主进程 / 共享契约（改动）

| 文件 | 类型 | 行数 | 改动要点 |
|---|---|---|---|
| `src\shared\ipc-contract.ts` | 改动 | 295 | 四表 + `IPC_CHANNEL_LIST` 同步三显式字符串通道；新增 `library` / `shell` 归属组 |
| `src\shared\types.ts` | 改动 | 1165 | `LogScope` 加 `'library'`；新增 `LibraryErrorCode` / `LibraryServiceError` / `LibraryVideoItem` / `LibraryScanResult` / `LibraryThumbItem` / `LibraryThumbsResult` / `LibraryOpenRequest` / `LibraryOpenResult` / `LibraryApi` |
| `src\preload\index.ts` | 改动 | 153 | import `LibraryApi`；`apiImpl` 联合加 `LibraryApi`；绑定 `libraryScan` / `libraryThumbs` / `shellOpen` |
| `src\main\ipc.ts` | 改动 | 124 | import 两个 handler；`FEATURE_MOUNTS` 末尾（`edit` 之后）追加 `library` / `shell` |
| `src\renderer\src\features\subtitle\hooks\useSubtitleWorkspace.ts` | 改动 | 706 | logs 记录补 `library: []`（L169-170），匹配新 `LogScope` |

### 1.3 渲染层视频库积木（重写 / 改动）

| 文件 | 类型 | 行数 | 说明 |
|---|---|---|---|
| `src\renderer\src\features\library\page.tsx` | 重写 | **265** | 状态机六态；分批 10 条懒加载缩略图；单击/右键/工具栏动作转交 api；不出现通道名 |
| `src\renderer\src\features\library\api.ts` | 重写 | 119 | 唯一 IPC 出口：真实三通道封装 + `pickDirectory` 边界；占位通道名与旧登记全部移除 |
| `src\renderer\src\features\library\types.ts` | 重写 | 45 | 状态机类型 + 条目形状；移除 preview fixture 类型分支 |
| `src\renderer\src\features\library\config.ts` | 重写 | 17 | 去 preview 回落与 `previewNotice`；标题/说明沿用 Qt 文案 |
| `src\renderer\src\features\library\format.ts` | 新建 | 25 | `formatSize`（对齐 Qt `format_size`，1024 进制两位小数）/ `formatDuration`（对齐 `fmt_hms`，复用共享 `fmtDuration`） |
| `src\renderer\src\features\library\index.ts` | 改动 | 17 | 去 preview / capability 再导出 |
| `src\renderer\src\features\library\components\LibraryCard.tsx` | 重写 | 59 | `<img>` + 渐变占位 + 右键 reveal |
| `src\renderer\src\features\library\components\LibraryGrid.tsx` | 重写 | 21 | 卡片网格 + 哨兵 |
| `src\renderer\src\features\library\components\LibraryEmpty.tsx` | 重写 | 43 | 空态 / 失败态按状态机变体渲染，不造数据 |
| `src\renderer\src\features\library\components\LibraryToolbar.tsx` | 重写 | 52 | 目录输入 + 浏览… / 同步下载目录 / 刷新 / 打开文件夹 |
| `src\renderer\src\features\library\components\PageNotice.tsx` | 保留 | 13 | 未改 |
| `src\renderer\src\features\library\components\ui.tsx` | 保留 | 85 | 未改 |
| `src\renderer\src\features\library\styles\library.css` | 改动 | 285 | 删 banner / caps 私有类；补 `.lb-thumb-img` / `.lb-thumb-hint` / `.lb-sentinel` |
| `src\renderer\src\features\library\feature.json` | 改动 | 46 | 补 4 条 services 声明；nav / order / icon 不变 |
| `src\renderer\src\features\library\README.md` | 重写 | 110 | 更正右键表述（对齐 `page.py:312-314`）；接真现状与边界 |
| `src\renderer\src\data\mock.ts` | 改动 | 100 | 仅删 `LIB_ITEMS` / `THUMB_GRADIENTS`；其余 mock 条目一条未动 |
| `src\renderer\styles\pages.css` | 改动 | 110 | 删 `.lib-*` legacy 规则块；pipeline 域样式保留 |

### 1.4 测试 / 脚本（改动）

| 文件 | 类型 | 行数 | 说明 |
|---|---|---|---|
| `tools\settings\ipc-contract.test.ts` | 改动 | 556 | 30→33 断言 + 归属 + mount 顺序 + 方法清单 + 八套归属断言 |
| `tools\subtitle\contract.test.ts` | 改动 | 142 | 三处 30→33（实际 4 条计数断言） |
| `src\main\ipc\ipc-registry.test.ts` | 改动 | 1718 | 30→33；`REAL_FEATURES` 追加 library / shell 两 handler；17 功能挂载 33 通道 |
| `package.json` | 改动 | 71 | 新增 `test:library:smoke`、`test:syntax` 脚本；既有脚本未改 |

### 1.5 删除文件

| 文件 | 删除行数（基线） | 说明 |
|---|---|---|
| `src\renderer\src\features\library\data\preview.ts` | 91 | 10 条硬编码演示条目 + 占位目录 + 固定 summaryLabel；连同空 `data\` 目录删除 |
| `src\renderer\src\features\library\components\CapabilityBanner.tsx` | 42 | 六能力行 + `PREVIEW / MOCK` 徽标 + 演示计数 |

## 2. 通道执法点对照表（30 → 33，旧断言 → 新断言）

三处新增通道名均为**显式字符串字面量**；无 `>= 30` / `length >= 33` 放宽，无 `skip`、无注释断言、无间接 `Object.keys().length` 绕过。

### 2.1 契约唯一事实源 `src\shared\ipc-contract.ts`

| 位置 | 表 | 旧 | 新 |
|---|---|---|---|
| L124-126 | `IpcContract` | 无 library / shell 条目 | 新增 `'library:scan'` / `'library:thumbs'` / `'shell:open'` 三条显式字面量及 args/result 类型 |
| L173-175 | `IPC_CHANNELS` | 30 常量 | 新增 `libraryScan: 'library:scan'` / `libraryThumbs: 'library:thumbs'` / `shellOpen: 'shell:open'` |
| L209-210 | `FEATURE_IPC_CHANNELS` | 无 library / shell 组 | 新增 `library: ['library:scan','library:thumbs']`、`shell: ['shell:open']` |
| L257-259 | `PRELOAD_INVOKE_CHANNELS` | 30 映射 | 新增 `libraryScan` / `libraryThumbs` / `shellOpen` 三映射 |
| L287 | `IPC_CHANNEL_LIST` | `Object.values(IPC_CHANNELS)` 派生 30 | 同派生口径，现 33（断言见测试侧） |

### 2.2 preload 绑定 `src\preload\index.ts`

| 位置 | 旧 | 新 |
|---|---|---|
| L33 | 联合类型无 `LibraryApi` | import `LibraryApi` |
| L89 | `apiImpl` 联合无 `LibraryApi` | 联合加 `LibraryApi` |
| L129-131 | 无三方法 | `libraryScan` / `libraryThumbs` / `shellOpen` 走 `invoke(PRELOAD_INVOKE_CHANNELS.*)` 白名单常量 |

### 2.3 主进程装配 `src\main\ipc.ts`

| 位置 | 旧 | 新 |
|---|---|---|
| L35 / L38 | 无 import | `libraryHandlers` / `shellHandlers` import |
| L74-75 | mounts 末位为 `edit` | `edit` 之后追加 `{ id: 'library', ... }`、`{ id: 'shell', ... }`（顺序在 edit 之后） |

### 2.4 测试断言（文件:行号 旧断言 → 新断言）

**`tools\settings\ipc-contract.test.ts`**

| 行号 | 旧断言 | 新断言 |
|---|---|---|
| L256 | `Object.keys(PRELOAD_INVOKE_CHANNELS).length, 30` | `…, 33`（preload 白名单 33 个 invoke 方法） |
| L379 | `all.size, 30` | `all.size, 33`（当前契约 33 通道） |
| L446 | `countMatches(preload, /invoke\(PRELOAD_INVOKE_CHANNELS\./g), 30` | `…, 33`（33 个 invoke 全走白名单常量） |
| L520 | `owned.size, 30` | `owned.size, 33`（归属表覆盖 33 通道） |
| L521 | `IPC_CHANNEL_LIST.length, 30` | `IPC_CHANNEL_LIST.length, 33` |
| L489 | mount 顺序数组末位 `…, 'edit'` | 追加 `'library', 'shell'` |
| L386-387 | 方法清单无 library / shell | 追加 `['libraryScan','libraryThumbs']`、`['shellOpen']` |
| L524-531 | 无归属 / 常量断言 | 新增 library / shell 归属 `deepEqual` 与三常量、三 preload 映射 `equal` 断言 |

**`tools\subtitle\contract.test.ts`**

| 行号 | 旧断言 | 新断言 |
|---|---|---|
| L80 | `channels.length, 30` | `channels.length, 33` |
| L81 | `new Set(channels).size, 30` | `…, 33` |
| L83 | `owned.length, 30` | `owned.length, 33` |
| L85 | `new Set(owned).size, 30` | `…, 33` |

**`src\main\ipc\ipc-registry.test.ts`**（直跑回归，非 npm 门禁脚本）

| 行号 | 旧断言 | 新断言 |
|---|---|---|
| L232 | `IPC_CHANNEL_LIST.length, 30` | `…, 33` |
| L263 | `owned.length, 30` | `owned.length, 33` |
| L264 | `new Set(owned).size, 30` | `…, 33` |
| L315 | `Object.keys(PRELOAD_INVOKE_CHANNELS).length, 30` | `…, 33` |
| L568 | `bus.handlers.size, 30` | `bus.handlers.size, 33`（17 功能挂载） |
| L183-184 | `REAL_FEATURES` 无 library / shell | 追加 `['library', libraryHandlers]`、`['shell', shellHandlers]` |

## 3. 主进程 sidecar（`library-python.ts`）

- **进程模型**：照 `subtitle-python.ts` / `media-python.ts` / `editor-python.ts` 模式复用 `python-cli.ts` 一次一进程 runner；stdin JSON 单封请求，stdout 单 JSON 响应信封，stderr NDJSON 按行回调成 log / progress（scope 固定 `library`，复用既有 `subtitle:log` / `subtitle:progress` 平面，未新增事件通道）。
- **入口解析**：候选顺序 = `configurePythonCli.entry` → `VT_LIBRARY_SERVICE_ENTRY` → 默认 `<Python root>/src/features/library/_library_cli.py`；入口文件名只接受 `_library_cli|_library_service.py`。
- **超时与收口**：scan 硬超时 **120s**（env `VT_LIB_SCAN_TIMEOUT_MS` 可覆盖）；thumbs 硬超时 **0**（交 Python 侧单项看门狗）；两侧共用 **180s** idle 看门狗；stdout 上限 **16 MiB**，超限 `engine-error`，绝不解析截断 JSON。应用退出 / 失败由 runner 终止进程树。
- **错误码透传**：`dir-not-found` / `tool-missing` / `scan-error` / `invalid-request` / `thumb-failed` / `engine-error` / `timeout` / `canceled` / `internal` 原样带到渲染层，不统一吞成「失败」。runner 基础设施错误映射：`not-configured` / `missing-root` / `missing-entry` / `spawn-failed` → `tool-missing`；`timeout` → `timeout`；其余 → `internal`。
- **缩略图回传**：thumbs 成功项由主进程 fs 读缓存 jpg 转 data URL 挂到 `LibraryThumbItem.dataUrl`；Python 信封不含此字段（schema `additionalProperties:false` 未改）；文件缺失 / 读取失败返回 null，卡片走渐变占位。
- **边界**：不写学习库、不联网；工具缺失走 `tool-missing`，不触发任何 bootstrap 下载。

## 4. `shell:open` handler（`features/shell.ts`）

- 入参 `{ path, reveal? }`；校验：非空、`path.isAbsolute`、`fs.existsSync`；非法 → `invalid-request`，不存在 → `not-found`，均不触达系统壳。
- `reveal === true` → `shell.showItemInFolder(target)`，返回 `{ ok: true, reveal: true }`。
- 否则 `shell.openPath(target)`：返回空字符串记成功 `{ ok: true, reveal: false }`；非空字符串为错误信息，映射 `{ ok: false, error: { code: 'open-failed', message } }`。
- 依赖可注入（`openPath` / `showItemInFolder`），测试用假壳层不弹真实系统窗口。

## 5. 退役清单 + grep 0 引用证据

证据口径：`Grep` 覆盖 `src\` 与 `tools\` 全量源码（排除 `out\` / `node_modules\` / `docs\`）。

| # | 对象 | 删除 / 改动 | grep 证明（0 命中） |
|---|---|---|---|
| 1 | `data\preview.ts` | 整文件删除，**91 行**（A-0 基线）；空 `data\` 目录一并移除 | `data/preview`、`PREVIEW_FOLDER`、`PREVIEW_LIBRARY`、`previewData` → **0** |
| 2 | `components\CapabilityBanner.tsx` | 整文件删除，**42 行**（A-0 基线） | `CapabilityBanner` → **0** |
| 3 | `mock.ts` `LIB_ITEMS` | 删 **12 行**（原 L23-34，10 条三元组） | `LIB_ITEMS` → **0** |
| 4 | `mock.ts` `THUMB_GRADIENTS` | 删 **6 行**（原 L36-41，10 组渐变） | `THUMB_GRADIENTS` → **0** |
| 5 | `pages.css` legacy 类 | 删 `.lib-grid` / `.lib-card` / `.lib-thumb` / `.lib-name` / `.lib-meta` **5 个规则块**（原 L26-60 区段） | `src\renderer\styles\pages.css` 内 `.lib-` / `.lb-` → **0**；全 `src` 内 `lib-grid|lib-card|lib-thumb|lib-name|lib-meta|lib-cap|lib-banner` → **0**；pipeline `.job-card` 等保留 |
| 6 | `config.ts` preview 回落 / notice | 去 `PREVIEW_FOLDER` 回落、`previewData` 默认、`previewNotice` 文案 | `previewNotice` / `previewData` → **0** |
| 7 | `page.tsx` previewMode | 去预览态分支与 `CapabilityBanner` 渲染 | `previewMode` → **0** |
| 8 | `index.ts` preview 再导出 | 去 `PREVIEW_FOLDER` / `PREVIEW_LIBRARY` 出口 | 同上 |
| 9 | `api.ts` 占位通道与旧登记 | 删 `library:thumbnails` / `library:pickFolder` / `library:openFolder` 占位名与 `LIBRARY_REQUIRED_CHANNELS` / `LIBRARY_REUSED_CHANNELS` 未接线登记 | 三个占位通道名 + 两套登记常量 → **0**；改为真实三通道封装 |
| 10 | `library.css` banner / caps 类 | 删能力横幅私有类；补缩略图 / 哨兵新类 | 旧 caps 类名在 `src` → **0** |
| 11 | `README.md` 错误表述 | 原 L107「右键原页面未实现」更正为与 `page.py:312-314` 一致：右键资源管理器定位并选中 | —（文档更正，无代码引用） |

**未动的 mock 条目**：`ACCENTS` / `BG_PAGES` / `PIPE_LOGS` / `CODE_CURL` / `CODE_PYTHON` / `PIPELINE_JOBS` 一条未删，仍被 settings / PipelinePage 消费；`BG_PAGES` 内 `'library'` 仅为背景页标签映射，非视频库 mock 数据，保留。

## 6. 状态机五态（实测覆盖）

类型定义见 `types.ts`：`idle | scanning | invalid | empty | failed | success`。

| 状态 | 触发条件 | 实测方式 | 证据 |
|---|---|---|---|
| `idle` | 尚未触发扫描 | 冒烟挂载后初始快照 | `page-mounted` pass；summary「尚未扫描」 |
| `scanning` | 扫描请求进行中 | 轮询快照命中「正在扫描…」瞬态 | `scan-count` 明细 `scanningObserved: true` |
| `invalid` | `dir-not-found` | 回填不存在目录 `%TEMP%\…\does-not-exist-*` 后刷新 | `dir-not-found` pass：标题「文件夹不存在」，文案「视频库文件夹不存在，请先选择一个有效文件夹。」 |
| `empty` | 扫描成功、0 视频 | 空 fixture 目录刷新 | `empty-dir` pass：「该文件夹下没有找到视频文件」 |
| `failed` | `tool-missing`（其余 `scan-error` / `invalid-request` / `internal` 同分支） | 注入缝 `VT_LIB_FFPROBE` 指向不存在路径 → 服务返回 `tool-missing`，页面置 `failed` | `scan-failed` pass：标题「扫描失败」，文案「缺少 ffprobe，无法读取时长；服务不联网下载工具。」 |
| `success` | 扫描成功且有条目 | 2 个 lavfi 真视频 fixture 刷新 | `scan-count` cardCount=2；`thumbs` 两张图 naturalWidth=260 |

- 缩略图：分批 **10 条**；IntersectionObserver 哨兵接近底部放开下一批；失败项渐变占位，不整页白屏、不伪造条目；`thumbExists=false` 条目由 `library.thumbs` 补抽。
- 交互对齐 Qt：单击卡片 = `shell:open { path, reveal:false }`（系统默认播放器）；右键 = `reveal:true`；工具栏「打开文件夹」= `reveal:true` 定位目录；「浏览…」复用 `settings:pickDirectory`，选中只回填输入框、不写配置。
- 文案 / 格式：空目录文案逐字对齐 Qt；`formatSize` 对齐 `format_size`（1024 进制、两位小数、B/KB/MB/GB、TB 兜底）；时长对齐 `fmt_hms`。

## 7. Electron 冒烟（`tools\library\electron-library-smoke.js`）

- 隔离：临时 `userData` + 临时 `VT_DATA_ROOT` / `VT_SYNC_KB`，禁同步；夹具全落 `%TEMP%\vt-lib-*`；2 个 ffmpeg lavfi 纯视频（`color=blue:s=320x180:d=1.5`，无音轨）。
- sidecar：`docs\round8\logs\a-2-library-smoke-sidecar.json`；日志：`docs\round8\logs\a-2-electron-library-smoke.log`。

| 检查项 | 结果 | 明细 |
|---|---|---|
| `page-mounted` | pass | `#page-library` 挂载 |
| `api-bridge` | pass | `libraryScan` / `libraryThumbs` / `shellOpen` 均为 `function` |
| `scan-count` | pass | cardCount **2**，`scanningObserved: true` |
| `thumbs` | pass | naturalWidths **[260, 260]**，`allLoaded: true` |
| `empty-dir` | pass | 「该文件夹下没有找到视频文件…」 |
| `dir-not-found` | pass | 「文件夹不存在 / 视频库文件夹不存在，请先选择一个有效文件夹。」 |
| `scan-failed` | pass | 「扫描失败 / 缺少 ffprobe，无法读取时长；服务不联网下载工具。」 |
| `console-errors` | pass | `real: []`，`liveErrors: []`，consoleErrors **0** |
| `residual-process` | pass | baseline `[]`，after `[]`；最终快照 `timeouts: 0`，`pythonLikeProcs: []`，`problems: []` |

- 退出码 **0**，red=0；系统级复核 electron / python / pythonw / ffmpeg 进程 **0** 残留。
- 崩溃防护：150s 硬截止看门狗；`uncaughtException` / `unhandledRejection` / `render-process-gone` 一律 `exit 1` 并写 sidecar；`window-all-closed` 未收口按 exit 2；sidecar 落盘失败打印错误，不静默。

### 7.1 本轮修复记录（语法崩溃 → 语法门禁固化）

- **事故**：冒烟脚本同作用域重复声明 `const failed`（L271 失败态快照与 L297 汇总变量），Electron 主进程加载即 `SyntaxError: Identifier 'failed' has already been declared`；崩溃前未写有效 sidecar，旧 sidecar 停在 20:38:38。崩溃证据：`logs\a-2-electron-library-smoke.crash.log`；旧 sidecar 已更名 `a-2-library-smoke-sidecar.stale.json`，**不作为通过证据**。
- **修复 diff**：
  - L271 `const failed = await waitFor(...)` → `const failedState = await waitFor(...)`；L277 引用同步改为 `failedState.noticeText / emptyText`；L297 汇总变量 → `const failedChecks = …`；L298 引用 → `failedChecks.length`。未用 `var` 绕过，未改 L271 语义。
  - 全文件重复 `const/let` 复查：除上述一处外无其他重复声明。
- **固化**：`tools\gates\check-syntax.mjs` + `npm run test:syntax`；A-3 / B-3 门禁前置必须先跑。

## 8. 门禁数字（全实跑，日志在 `docs\round8\logs\`）

| # | 门禁 | 命令 | 结果 | 日志 |
|---|---|---|---|---|
| 1 | typecheck | `npm run typecheck` | **通过**（node + web 均无错） | `a-2-typecheck.log` |
| 2 | build | `npm run build` | **main 44 / preload 4 / renderer 151 modules** | `a-2-build.log` |
| 3 | home | `npm run test:home` | **4/4**，导航 **7** 项 | `a-2-home.log` |
| 4 | blocks | `npm run test:blocks:scan` | **14 规则，violations 0，files 0** | `a-2-blocks.log` |
| 5 | ipc | `npm run test:ipc` | **12/12**，**33 通道** | `a-2-ipc.log` |
| 6 | subtitle contract | `npm run test:subtitle:contract` | **7/7**，**33 通道** | `a-2-subtitle-contract.log` |
| 7 | library python | `npm run test:library:python` | **10/10** | `a-2-library-python.log` |
| 8 | editor unit | `npm run test:editor:unit` | **53/53** | `a-2-editor-unit.log` |
| 9 | editor python | `npm run test:editor:python` | **31/31** | `a-2-editor-python.log` |
| 10 | library smoke | `npm run test:library:smoke` | **exit 0，9 checks pass，red=0**（§7） | `a-2-electron-library-smoke.log` / sidecar |

附加回归：

| 项 | 结果 | 日志 |
|---|---|---|
| 语法门禁 `npm run test:syntax` | **36 个脚本（.js/.mjs），失败 0** | `a-2-syntax.log` |
| registry 直跑 | **58/58**（`node --import tsx --test src/main/ipc/ipc-registry.test.ts`） | `a-2-ipc-registry.log` |

## 9. 零副作用核验

- **学习库**：`subtitle_learned_kb.json` 跑前 / 跑后指纹逐位一致：

  | 阶段 | sha256 | size | mtime_ns |
  |---|---|---|---|
  | 跑前（A-1 基线） | `A432369449D4957F454DD381D71ADAFEE376F756A2E067A071162E06FE7AD6B7` | 2224530 | 1795924588063409900 |
  | 跑后（A-2 复跑门禁 + 冒烟后） | `A432369449D4957F454DD381D71ADAFEE376F756A2E067A071162E06FE7AD6B7` | 2224530 | 1795924588063409900 |

  指纹记录：`logs\a-2-kb-fingerprint.json`。细粒度 KB A/B 对比留 A-3。
- **不联网**：sidecar 仅本地 ffmpeg / ffprobe；工具缺失返回 `tool-missing`，不调用 `ensure_ffmpeg`，无下载引导联网动作。
- **冻结边界**：未改 `subtitle_editor_core` / `subtitle_editor_media` / `calib_core/**` / `_media_service.py`；未改 P6/P7 已验收 edit / live / rect / shield 代码与 `player-contract.ts`；未新增 3 个以外的通道。

## 10. 外部漂移单列（不判红）

- `D:\Agent Work\软件开发\视频工具箱\src\features\library\page.py`：git 状态 ` M`（3.3.1→3.3.2、`show_header=False`，mtime 2026-11-27 07:48，diff 3 insertions / 2 deletions），属 Qt 侧并行开发的既存外部漂移。A-2 未改 Python 生产根该文件，按外部漂移单列，不判红。

## 11. 风险与遗留

1. `failed` UI 分支由 `tool-missing` 注入缝实测；`scan-error` / 坏文件分支在 A-1 真实 Python 负例覆盖服务层，渲染层与 `tool-missing` 共用同一 `failed` 装配分支，未在冒烟中单独造 scan-error 夹具。
2. 缩略图缓存命中仅存在性判定（A-1 V-6 延续）：损坏缓存图不会自动刷新，坏图重抽列后续增强。
3. 冒烟样本为 2 个 1.5s 纯视频；分批 10 条懒加载 / 哨兵翻页在更大条目样本下未压测。
4. 细粒度学习库 A/B 对比、KB 写入点审计留 A-3；本包仅做前后 sha 记录。
5. `shell:open` 在无关联播放器 / 目录权限受限的环境下，错误信息由系统壳原样带回页面，未做二次归类。
