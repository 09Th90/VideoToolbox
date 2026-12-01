# A-0 决策记录（ADR）：视频库接真（library.scan / library.thumbs / shell:open）

- 日期：2026-11-29
- 状态：**冻结草案**（A-0 只盘点与冻结，不写实现；A-1 开工前需用户确认 §9 待确认项）
- 上游依据：`docs/round8/library-inventory.md`（15 条 Qt 行为 + TS 16 文件假位）；`docs/plaintext/改造计划-逐页搬迁.txt` §4 依赖表（library → `library.scan` / `library.thumbs`，退役 mock 库数据）
- 硬边界：冻结引擎/服务零改动；学习库零写入；不联网；本包不新增 IPC 通道（通道落地在 A-1）；不动 P6 已验收 live/rect/shield；不启 I6（流水线真接在 B 包）。

## 1. 冻结决策

### D1. Python 只暴露两个服务操作

| 服务 op | 入参 | 返回 |
|---|---|---|
| `library.scan` | `{ folder }` | `{ videos: [{ path, name, size, durationSec, thumbPath, thumbExists }], count, totalBytes }` |
| `library.thumbs` | `{ paths: string[] }` | 逐项 `{ path, thumbPath, ok, error? }`；磁盘缓存命中跳过生成 |

- 扫描口径逐字对齐 Qt（见 inventory §1-§14）：28 扩展名、basename 小写排序、混合 name 口径、字节 size、失败时长 `0.0`、存在即命中缓存。
- 时长探测、缩略图命名/抽取作为可单测纯函数落在 Python 服务模块，CLI 可单独复现（计划 §6 P4）。
- 不暴露「监视/配对」能力：`media_registry.py` 的 watcher/轮询/配对属流水线域，本服务不复制。

### D2. 目录选择复用既有 `settings:pickDirectory`

- 不新增选目录通道。页面「浏览…」走 preload 既有 `pickDirectory`（契约 `settings:pickDirectory`，`ipc-contract.ts:99`；preload 绑定 `index.ts:95`；对话框只开 Electron dialog、不落盘，`main/ipc/features/settings.ts:5-6`）。
- 选中路径只回填页面输入框；是否写回 `dirs.download` 由后续设置写入路径决定，本服务不写配置。

### D3. 新增共享通道 `shell:open`

- 入参 `{ path: string, reveal?: boolean }`；主进程：
  - `reveal === true` → `shell.showItemInFolder(path)`（打开所在目录并选中文件；对应 Qt 右键「打开所在目录」+ 单击的开目录动作）；
  - 缺省 / `false` → `shell.openPath(path)`（系统默认播放器打开文件；对应 Qt `os.startfile`）。
- 该通道为跨功能共享：视频库卡片单击/右键、后续流水线「打开目录」复用，不在 library 功能内私有。

### D4. 业务通道 30 → 33

| 新增通道 | 归属功能（建议） | 说明 |
|---|---|---|
| `library:scan` | `library` | 目录扫描 |
| `library:thumbs` | `library` | 缩略图批量生成/命中 |
| `shell:open` | `shell`（新轻量功能，见 §5 备选） | 跨功能 shell 调用 |

计数口径（与现有 30 同口径）：`IpcContract` 键数 = `IPC_CHANNELS` 值数 = `FEATURE_IPC_CHANNELS` 扁平数 = `PRELOAD_INVOKE_CHANNELS` 值数 = `IPC_CHANNEL_LIST.length`，五处必须一致；窗口 4 通道与 player rect/state 平面不计入业务通道。

### D5. 播放 = 系统默认播放器，不做内嵌 mpv

- 与 Qt 一致（`page.py:329-333` `os.startfile`）。卡片单击 = `shell:open {path}`（播放）+ `shell:open {path, reveal:true}`（开所在目录），两动作同 Qt 左键行为（inventory §12）。
- 不引入播放器控件、不绑 mpv 句柄；编辑页/实时字幕的内嵌播放与本页无关。

### D6. 缩略图命名与 `page.thumb_cache_name` 逐字等价

- 移植函数必须与 `page.py:33-45` 逐字同输入同输出：stem 净化 `[^\w.-] → _` 截断 60、`__` + md5(abspath utf-8 replace)[:8] + `__` + int(mtime) + `.jpg`；mtime 取不到记 `0`。
- A-1 parity 单测设计（同输入同输出，边界用例）：
  1. 中文名 / 日文名 / 含空格与 `#&%` 等净化字符；
  2. 超长文件名（stem > 60 字符截断）；
  3. 扩展名大小写 `.MP4` / `.Mkv`；
  4. 同名不同目录（摘要不同，防串图）；
  5. mtime 取不到（文件已移动/删除）→ stamp=0；
  6. 路径分隔符 `\` 与 `/`（abspath 归一后哈希一致）。
- 测试 fixtures 直接对照 Python 参考实现输出文件名，TS 侧若有镜像实现必须双跑比对。

### D7. 错误码 / 失败态语义

| 场景 | 返回语义 | 页面显示 |
|---|---|---|
| 目录不存在 | 错误码 `dir-not-found`，`ok:false` | 「视频库文件夹不存在，请先选择一个有效文件夹」（对齐 Qt `page.py:158`） |
| 空目录 | 成功信封，`videos: []`，`count: 0` | 「该文件夹下没有找到视频文件」（对齐 `page.py:237`），不算错误 |
| ffprobe 缺失 | 错误码 `tool-missing`，detail 指明 ffprobe | 错误条「缺少 ffprobe，无法读取时长」；条目时长按 0 展示与否由页面定，不阻塞扫描出列表 |
| ffmpeg 缺失 | 缩略图阶段错误码 `tool-missing`（ffmpeg）；scan 阶段不依赖 ffmpeg | 卡片占位「缩略图生成失败」，不阻塞列表 |
| 扫描异常（权限/IO 等） | 错误码 `scan-error`，detail 脱敏 | 「扫描失败：{摘要}」（对齐 `page.py:232`） |
| 单项缩略图失败 | `thumbs` 逐项 `{ ok:false, error }`，不中断其余项 | 该卡「缩略图生成失败」（对齐 `page.py:264`） |
| 非法入参（空路径等） | 错误码 `invalid-request` | 页内提示 |
| 未分类异常 | `internal`，retryable=false | 通用失败提示，detail 脱敏 |

- 时长探测失败口径对齐 Qt：返回 `durationSec = 0`，不返回 null（inventory §7）。
- 工具缺失时**不得**触发联网下载：Qt `ensure_ffmpeg` 缺失会拉 zip（`deps.py:285`），离线服务化改为「检测缺失 → `tool-missing`」，下载引导留给设置/自检通道。

## 2. 备选方案（未采纳，留档）

| 备选 | 取舍 | 未采纳原因 |
|---|---|---|
| 扫描/缩略图在 Node 主进程本地实现（fs + spawn ffmpeg） | 不依赖 Python sidecar | 违反「Python 单源」原则（计划 §0：引擎与算法 Python 侧）；扩展名表/命名/时长口径会出现第二份漂移 |
| 复用 `info:probe` / `subtitle:probe` 逐文件补时长 | 不新增 scan 通道 | 探测是单文件模型，无目录枚举；逐条 invoke 风暴；排序/name/聚合口径仍需第二处实现 |
| 内嵌播放器（mpv 绑定） | 页内直接播放 | 偏离 Qt 语义；属 I5 已验证的播放器域，视频库页不背播放器风险（计划 §8 K3） |
| `shell:open` 拆成 `shell:reveal` + `shell:openPath` 两通道 | 语义更纯 | 多一个通道、多一份白名单/断言；一个 `reveal` 布尔足够覆盖两动作 |
| 缩略图缓存命中改为校验大小/可解码 | 避免坏缓存 | 偏离 Qt 存在即命中口径（inventory §10）；parity 优先，坏图重抽列后续增强 |

## 3. 影响面（A-1 落地时改动清单，本包不动）

### Python 生产根（`D:\Agent Work\软件开发\视频工具箱`）

| 文件 | 改动 |
|---|---|
| `src\features\_library_cli.py`（新建） | 照 `_subtitle_cli.py` / `_editor_cli.py` 模式，`setup_library_service(sub)` 注册 `library.scan` / `library.thumbs` 子命令；stdin JSON 信封、stdout 单 JSON、stderr NDJSON 事件 |
| 服务核心模块（新建，非 Qt 依赖） | 扫描/排序/name 口径/时长探测封装/缩略图命名/抽帧；纯函数可单测；不 import PySide6 |
| `src\agent_cli.py` | additive 注册一行（对照 L133-144 既有 service 注册块），不改既有子命令 |
| 契约对照 | 输出/事件对照 `contracts/library-service.schema.json` |

边界：不修改 `subtitle_editor_core.py` / `subtitle_editor_media.py` / `calib_core/**` / `_media_service.py`；P1 entry 禁 import engine 实现，P2 engine 禁 import entry。

### TS 工程根

| 文件 | 改动 |
|---|---|
| `src\shared\ipc-contract.ts` | `IpcContract` +3；`IPC_CHANNELS` +3；`FEATURE_IPC_CHANNELS` 增 `library` / `shell` 归属；`PRELOAD_INVOKE_CHANNELS` +3；`FeatureId` 联合自动扩 |
| `src\shared\types.ts` | 新增 `LibraryApi` 与 scan/thumbs/open 结果类型；`LogScope` 增 `'library'` |
| `src\preload\index.ts` | `apiImpl` +3 个白名单绑定；事件订阅复用既有 `onProgress` |
| `src\main\ipc\features\library.ts`（新建） | scan/thumbs handler，调 Python sidecar |
| `src\main\ipc\features\shell.ts`（新建，或并入 dialog，见 §5） | `shell:open` handler：`shell.openPath` / `shell.showItemInFolder` |
| `src\main\services\library-python.ts`（新建） | sidecar 调用封装（对照 `subtitle-python.ts` / `media-python.ts` 模式） |
| `src\main\ipc.ts` | `FEATURE_MOUNTS` 末尾追加 `library`、`shell`（既有顺序不动） |
| `src\renderer\src\features\library\` | `api.ts` 重写三通道封装；`types.ts` 条目形状替换；`page.tsx` 接真、移除 previewMode；`config.ts` 去 preview 回落；`components/` 卡片接真实缩略图、空态/右键行为对齐 Qt；`feature.json` 补 services 声明 |
| 测试 | 新增 library 契约/单测；既有计数断言 30→33（见 §6） |

## 4. 契约摘要（详见 `contracts/library-service.schema.json`）

- 信封风格对齐 `subtitle-service.schema.json`：`version` / `requestId` / `op` / `ok` / `status` / `error` / `result`；`op ∈ ["scan", "thumbs", "open"]`。
- 请求：
  - `scan`：`{ folder: 绝对路径 }`
  - `thumbs`：`{ paths: 绝对路径[] }`
  - `open`：`{ path: 绝对路径, reveal?: boolean }`
- 响应：
  - scan 成功：`{ videos: VideoItem[], count, totalBytes }`；`VideoItem { path, name, size, durationSec, thumbPath, thumbExists }`
  - thumbs 成功：`{ items: [{ path, thumbPath, ok, error? }] }`
  - open 成功：`{ ok: true }`（系统调用结果由系统决定，主进程不回传播放成败）
- 事件：`progress`（`scope: "library"`，`label/current/total/pct`）；`log`（`scope: "library"`）。
- 错误码：`invalid-request` / `dir-not-found` / `tool-missing` / `scan-error` / `thumb-failed` / `internal`（枚举在 schema 内闭环）。

## 5. 待裁决的归属细节（A-1 前确认）

- **`shell:open` 归属功能**：建议新建轻量 `shell` 功能持有（与 status/info/dialog 跨功能服务同构）；备选并入现有 `dialog` 功能。两者对通道计数无差异（都是 +1），影响的是 `FEATURE_IPC_CHANNELS` 键名与 `ipc.ts` mount 顺序断言。倾向新建 `shell`：流水线 B 包复用时时不必再改 dialog 归属。

## 6. 通道 30→33 的执法点改动计划（A-1 同步，本包不改）

现有计数断言位置（本包实读，数字均为当前基线）：

| 执法点 | 文件:行号 | 当前断言 | A-1 改动 |
|---|---|---|---|
| preload 白名单方法数 | `tools\settings\ipc-contract.test.ts:245` | `Object.keys(PRELOAD_INVOKE_CHANNELS).length === 30` | 改 33 |
| 全通道集合大小 | `tools\settings\ipc-contract.test.ts:346` | `all.size === 30` | 改 33；新增 LIBRARY_CHANNELS / SHELL_CHANNELS 分组数组与归属断言 |
| preload invoke 常量计数 | `tools\settings\ipc-contract.test.ts:401` | `invoke(PRELOAD_INVOKE_CHANNELS\.` 计数 30 | 改 33；新方法加入 L404-423 绑定列表 |
| 归属表覆盖数 | `tools\settings\ipc-contract.test.ts:470` | `owned.size === 30` | 改 33 |
| 契约通道数 | `tools\settings\ipc-contract.test.ts:471` | `IPC_CHANNEL_LIST.length === 30` | 改 33 |
| 通道/归属双 30 | `tools\subtitle\contract.test.ts:80,83,85` | `channels.length / owned.length / Set.size === 30` | 改 33 |
| mount 顺序断言 | `tools\settings\ipc-contract.test.ts:437-443` | 15 功能固定数组 | 末尾追加 `library`、`shell`（顺序在 edit 之后，不挤占既有顺序） |
| 契约四表 | `src\shared\ipc-contract.ts:78-117 / 132-163 / 180-196 / 211-242` | 30 项 | 四表同步 +3，编译期 `satisfies` 约束防漏 |
| 主进程装配 | `src\main\ipc.ts:54-70` | 15 mounts | 追加 2 mounts；`assertAllChannelsRegistered` 自动校验全等 |
| 页面服务声明 | `tools\gates\check-blocks.mjs:634-642` `HOST_SERVICE_METHODS` | 7 个跨功能方法 | 若 `shell:open` 经 api 方法暴露，需在此表登记 `shellOpen` 映射，否则 manifest-service-undeclared 会报红 |

> 计数口径说明：「业务通道」不含窗口控制 4 通道（`window-contract.ts` 独立平面）与 player rect/state 平面（`player-contract.ts`）；这两个平面在 `ipc-contract.test.ts:367-392` 单独断言，扩 library 时不得混入。

## 7. 验收口径（A-1/A-2 完成时对照）

- feature.json 过 schema；`page.tsx` ≤ 600 行；只依赖 props.api/config/events；api.ts 是唯一 IPC 出口；无兄弟 import；无 fs/child_process/net（R1/R2/R3 绿）。
- 扫描结果与 Qt 同目录抽样逐条一致：路径、name 口径、字节 size、时长（ffprobe 同源）、排序。
- 缩略图命名 parity 单测 §D6 六组边界全过；缓存命中行为与 Qt 一致（存在即跳过）。
- 三态（不存在/空/异常）+ 工具缺失 + 单项失败均有对应 UI 表现，不白屏、不伪造条目。
- 门禁全绿：typecheck / build / test:home / test:blocks:scan / test:ipc（33 通道）/ test:subtitle:contract / 既有 editor 四套件不回归。
- 退役清单：`data/preview.ts`、`config.ts` preview 回落、`CapabilityBanner`、`index.ts` preview 导出、mock.ts `LIB_ITEMS`/`THUMB_GRADIENTS`、pages.css `.lib-*` 旧样式；README 右键表述更正。

## 8. 偏离建议（盘点中发现、与冻结方向不完全一致的点；需裁决，不默默改）

| 编号 | 偏离点 | 建议 | 理由 | 风险 |
|---|---|---|---|---|
| V-1 | `name` 混合口径（根目录 basename / 子目录相对路径，Qt `page.py:185`） | 保留 Qt 混合口径，不统一 | 卡片 tooltip 仍显示绝对路径（`page.py:306`），名称口径对齐 Qt 视觉 | 跨平台分隔符差异；A-1 单测覆盖子目录用例 |
| V-2 | Qt 扫描阶段无百分比进度 | schema 允许 scan 阶段 `label` 型进度（pct=0、total=1）；thumbs 阶段给真实 current/total/pct | 对齐 Qt「正在扫描视频 …」文案语义；ProgressEvent schema 强制 total≥1/pct 0-100 | 页面进度条在扫描期表现为不确定态 |
| V-3 | 工具缺失不联网下载（偏离 Qt `ensure_ffmpeg` 自动 bootstrap） | 检测缺失 → `tool-missing`；下载引导走既有 ffmpeg 自检通道 | 本包硬边界「不联网」；sidecar 不得隐式拉 170MB zip | 离线首启缺工具时功能不可用，需页面明示 |
| V-4 | `get_duration` Qt 无硬超时（`media.py:47`） | 服务化补硬超时（对齐缩略图 120s 量级，建议 15s/文件），超时记 0 时长 | 防坏文件挂死 sidecar；Qt 潜在 hang 点 | 超长 NAS 首读可能误超时，阈值 A-1 标定 |
| V-5 | 通道名 `library:thumbs` vs api.ts 占位 `library:thumbnails` | 采用 `library:thumbs`（对齐服务名 `library.thumbs`） | 与 §D4 命名一致；占位名仅未接线文本，无兼容包袱 | 无 |
| V-6 | 缓存命中仅存在性判定（不校验大小/解码） | parity 先保留；坏图重抽列后续增强 | 先保证逐字等价；增强不阻塞 A-1 | 损坏缓存图不会自动刷新 |
| V-7 | 缩略图 jpg 质量未指定（ffmpeg 默认） | 沿用默认，不新增 `-q:v` 参数 | 对齐 Qt 命令行（`page.py:219`） | 压缩率与 Qt 完全一致，无漂移 |

## 9. A-1 开工前需用户确认

1. §5 `shell:open` 归属：新建 `shell` 功能（倾向）还是并入 `dialog`？
2. V-4 时长探测硬超时阈值（建议 15s/文件）是否认可？
3. scan 阶段不确定态进度（V-2）是否接受，还是 scan 不发进度事件、只发终态？
4. 缩略图缓存目录位置：沿用 Python `THUMB_CACHE_DIR`（`data/thumb_cache`）由 sidecar 管理，还是 TS 工程数据目录？parity 要求命名一致，目录位置不影响命名哈希。

## 10. A-1 前裁决回执（2026-11-29，用户四项裁决 + 偏离项结论）

A-1 开工前复核通过；以下裁决落定为实现口径，B-0 及后续包复用同一风格。

### 10.1 四项裁决

| 编号 | 裁决项 | 结论 | 落地口径 |
|---|---|---|---|
| R-1 | `shell:open` 归属 | **新建 `shell` 归属组**（`FEATURE_IPC_CHANNELS.shell`），但**绝不新增导航积木**：不建 `features/shell` 页面、不进 NAV，导航必须仍是 7。 | 本包（A-1）冻结 TS 通道在 30，归属组与通道接线留待 A-2；schema 仅保留 `shell.open` 定义。若后续 `tools/gates/check-blocks.mjs` manifest 规则强制每个 FeatureId 必须有 features 目录，则**降级并入 `dialog`**（`FEATURE_IPC_CHANNELS.dialog` 由 1 项变 2 项），并在当时包报告写明降级原因。为让门禁变绿而造空导航页属禁止项。 |
| R-2 | 时长探测硬超时 | 认可 **15s/文件**，作为模块常量（env `VT_LIB_DURATION_TIMEOUT` 可覆盖，默认 15s）；超时记 `durationSec=0` 并发一条 `scope=library` 的 `log` 事件（warn），**不得静默**。 | 服务内 `DURATION_TIMEOUT_SEC`；超时分支 `_probe_duration` 返回 0.0 并经 emitter.log 上报。 |
| R-3 | scan 阶段进度事件 | **不发**。页面本地置 scanning 态并显示 Qt 文案即可；`progress` 事件只由 `library.thumbs` 发真实 `current/total/pct`。 | 理由：不给不确定态伪造 pct。schema 保留 `scope:"library"` 与 progress 定义，供 thumbs 与 B 包复用。 |
| R-4 | 缩略图缓存目录 | **沿用 Python `THUMB_CACHE_DIR`**（`data\thumb_cache`），由 sidecar 管理；TS 侧不另存副本。 | parity 校验包含目录解析结果一致。 |

### 10.2 偏离项结论（§8 V-1 ~ V-7）

| 编号 | 结论 | 备注 |
|---|---|---|
| V-1 | **接受**：保留 `name` 混合口径（根目录 basename / 子目录相对路径），不统一。 | parity/功能测试覆盖子目录用例。 |
| V-2 | **按裁决 R-3 收口**：scan 不发进度事件；thumbs 发真实进度。 | 取代 §8 表内「scan label 型进度」备选。 |
| V-3 | **接受**：工具缺失不联网；检测缺失 → `tool-missing`（ffprobe）/ 单项 `ok:false`（ffmpeg）；**绝不调用** `ensure_ffmpeg`，不自动下载。 | 测试注入缝 `VT_LIB_FFMPEG` / `VT_LIB_FFPROBE` 指向不存在路径等价缺失。 |
| V-4 | **接受**：补 15s/文件硬超时（见 R-2）。 | 超时记 0.0 + log，不抛错。 |
| V-5 | **接受**：通道名定 `library:thumbs`；占位名 `library:thumbnails` 一并替换。 | 服务 op 点分式 `library.thumbs`。 |
| V-6 | **接受**：缓存命中仅存在性判定（`isfile`），不校验大小/解码；坏图重抽列后续增强。 | 存在即命中，二次调用不重复抽帧。 |
| V-7 | **接受**：沿用 ffmpeg 默认 jpg 质量，**不加 `-q:v`**。 | 与 Qt `page.py:219` 命令行逐字对齐。 |

### 10.3 A-1 边界复述

- 不联网；夹具全本地，ffmpeg/ffprobe 走生产根已有二进制。
- 学习库零写入：`subtitle_learned_kb.json` 与 `calib_core/**` 跑前/跑后指纹（sha256 + size + mtime_ns）逐位一致。
- 不改 `page.py` / `media_registry.py` / 引擎 / `_media_service.py` / `calib_core/**`；Python 生产根仅 additive 新增两服务文件 + `agent_cli.py` 一行注册块。
- 本包不接 TS IPC 通道：业务通道仍 **30**，导航仍 **7**；30→33 改动计划见 §6，归后续包。

## 11. A-2 通道归属最终裁决（2026-11-29，30→33 落地口径）

### 11.1 三通道与归属组

| 通道常量 | 通道名字面量 | 归属组 | 挂载顺序 | 渲染页 |
|---|---|---|---|---|
| `IPC_CHANNELS.libraryScan` | `library:scan` | `FEATURE_IPC_CHANNELS.library` | 第 16（`edit` 之后） | 视频库页（既有） |
| `IPC_CHANNELS.libraryThumbs` | `library:thumbs` | `FEATURE_IPC_CHANNELS.library` | 第 16（同上） | 视频库页（既有） |
| `IPC_CHANNELS.shellOpen` | `shell:open` | `FEATURE_IPC_CHANNELS.shell` | 第 17（末尾） | **无导航页**（跨功能壳层服务） |

业务通道总数 **30 → 33**；导航仍 **7**，未为 `shell` 造任何导航积木。

### 11.2 `shell:open` 裁决：独立组成立，**未降级并入 `dialog`**

- **裁决结论**：按 A-0 §9 / A-1 §10.1 R-1 的首选方案，新建独立 `shell` 归属组；**不触发** R-1 预留的降级分支。
- **不降级依据（实测）**：blocks 门禁 `missing-feature-json` 规则只扫描 `src/renderer/src/features/<id>/` 目录；`shell` 无渲染目录，不产生 manifest 违规。A-2 复跑 `test:blocks:scan`：14 规则、`totals.violations=0`、`files=0`（日志 `logs/a-2-blocks.log`）。门禁未强制「每个 FeatureId 必须有对应 features 目录」，故无需降级并入 `dialog`。
- **边界**：`shell` 是纯主进程壳层服务（`shell.showItemInFolder` / `shell.openPath`），不出现在 `app/feature-registry` 导航清单，不占 `order`；`feature.json` 只挂在 `library` 积木下声明 `shell.open` 消费方。
- **入参契约**：`{ path, reveal? }`；`reveal===true` → `showItemInFolder`，否则 `openPath`；路径必须是非空绝对路径且 `fs.existsSync` 校验，非法返回 `invalid-request` / `not-found`；`openPath` 返回空字符串记成功、非空字符串记 `open-failed` 错误信息。

### 11.3 装配与执法口径

- 归属顺序（`FEATURE_IPC_CHANNELS` 与 `FEATURE_MOUNTS` 同序）：
  `config, ffmpeg, subtitle, calib, translate, transcribe, compose, settings, status, info, dialog, download, merge, split, edit, library, shell`。
- 四表 + 清单同口径同步：`IpcContract` / `IPC_CHANNELS` / `FEATURE_IPC_CHANNELS` / `PRELOAD_INVOKE_CHANNELS` / `IPC_CHANNEL_LIST`；preload 三方法绑定；`main/ipc.ts` mounts 追加在 `edit` 之后。
- 三处新增通道名均为**显式字符串字面量**，未使用 `Object.keys().length` 等间接绕过；断言未放宽为 `>= 30` / `length >= 33`，未 skip、未注释。

### 11.4 脚本语法前置门禁（A-2 崩溃教训固化）

- 事故：`electron-library-smoke.js` 同作用域重复 `const failed`，`SyntaxError` 直到 Electron 主进程加载才暴露，日志 0 字节、sidecar 未落盘，险些形成假绿。
- 固化：新增 `tools/gates/check-syntax.mjs`（`npm run test:syntax`），递归对 `tools/` 下全部 `*.js` / `*.mjs` 跑 `node --check`，任一 SyntaxError 即 exit 1；A-3 / B-3 门禁前置步骤必须先跑该脚本。
- 冒烟收口加固：150s 硬截止看门狗、`uncaughtException` / `unhandledRejection` / `render-process-gone` 一律 `exit 1` 并写 sidecar；`window-all-closed` 未收口时按 exit 2 退出，禁止「日志 0 字节 + 退出码 0」。

### 11.5 外部漂移单列（不判红）

- `D:\Agent Work\软件开发\视频工具箱\src\features\library\page.py`：git 状态 ` M`（3.3.1→3.3.2、`show_header=False`，mtime 2026-11-27 07:48，diff 3 insertions / 2 deletions），属 Qt 侧并行开发的既存外部漂移；A-2 未改 Python 生产根该文件，报告中单列、不判红。

