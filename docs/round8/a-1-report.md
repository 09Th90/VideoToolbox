# A-1 报告：视频库接真（library.scan / library.thumbs Python 服务层）

- 日期：2026-11-29
- 范围：Round8 A-1 做完即停，**不进 A-2/A-3/B 包**；TS 侧 IPC 通道本包不接线，业务通道仍 **30**，导航仍 **7**。
- 上游：A-0 盘点/冻结/契约（`library-inventory.md`、`library-adr.md`、`contracts/library-service.schema.json`）；四项裁决见 ADR §10。
- 测试根：TS `D:\Agent Work\软件开发\视频工具箱-TypeScript`；Python 生产根 `D:\Agent Work\软件开发\视频工具箱`（冻结只读，除 additive 注册外零改动）。

## 0. 回执摘要（按任务书口径）

| 项 | 结果 |
|---|---|
| 新增/改动文件 | Python 2 新建 + 1 注册块；TS 2 新建 + 1 脚本 + 1 契约改名（见 §1） |
| import 链是否有 Qt | **服务链全部无 Qt**（13 个模块 `qt_modules: []`）；对照 `features.library.page` 一 import 拉入 20 个 Qt/shiboken 模块，故服务不得 import page（证据 §2） |
| parity 用例数 / 失败数 | **9 / 0**（`pageAvailable=true`，右路直引 Qt 源函数成功；9/9 逐字一致 + 结构黄金断言全 true） |
| fixture 用例数 / 失败数 | **10 个测试 / 0 失败**（覆盖 14 类 fixture 场景，见 §4） |
| 真实 `library.scan` 调用摘要 | `ok=true`，**videos=2，count=2，totalBytes=10805**（`clip-a.mp4` size=2281 durationSec=1；`clip-b.mkv` size=8524 durationSec=13） |
| run-delta 前后 sha | KB `A432369449D4957F454DD381D71ADAFEE376F756A2E067A071162E06FE7AD6B7`，size=2224530，mtime_ns=1795924588063409900，**前后逐位一致**；38 个 `calib_core/**/*.py` 零漂移（§6） |
| 门禁 8 项 | 全绿，数字见 §7 |
| 进程残留 | electron / python / pythonw 残留 **0** |
| `shell:open` 归属 | 本包未落地 TS 归属组（通道冻结 30）；**未触发降级**（未新增 FeatureId，blocks manifest 规则不适用）；schema 保留 `shell.open` 定义，归属形态留 A-2 裁决 |

## 1. 新增 / 改动文件（路径 + 行数）

### 1.1 Python 生产根（`D:\Agent Work\软件开发\视频工具箱`）

| 文件 | 类型 | 行数 | 说明 |
|---|---|---|---|
| `src\features\library\_library_service.py` | 新建 | 307 | 服务核心：`library.scan` / `library.thumbs` 两类操作；信封/心跳/超时/事件走 `_service_kit` 骨架；无 Qt import |
| `src\features\library\_library_cli.py` | 新建 | 42 | 薄壳：注册子命令 `library-service`；`_SRC` 上溯三层到 src（比 `src/features/_*_cli.py` 多一层）；handler 内延迟导入服务 |
| `src\agent_cli.py` | additive 改动 | **+6 行**（145–150：4 注释 + 1 import + 1 调用） | editor 注册块后追加 `setup_library_service(sub)`；既有子命令/FeatureSpec 零改动 |

### 1.2 TS 工程根（`...\视频工具箱-TypeScript`）

| 文件 | 类型 | 行数 | 说明 |
|---|---|---|---|
| `tools\library\lib\harness.mjs` | 新建 | 432 | 测试 harness：隔离 env、指纹 A/B、schema 校验桥、parity 双路桥、纯视频夹具 `makeVideoMedia`、子进程封装 |
| `tools\library\python.test.ts` | 新建 | 292 | 10 个 node:test 用例 |
| `package.json` | additive 改动 | **+1 行**（L42） | 新增脚本 `test:library:python`；既有脚本未改 |
| `contracts\library-service.schema.json` | A-0 建 / A-1 改名 | 286 | op 由占位 `scan/thumbs/open` 改为点分式 `library.scan` / `library.thumbs` / `shell.open`；ErrorEnvelope op enum 同步；Draft 2020-12 元校验通过（22 defs） |

### 1.3 明确未触碰（硬边界自检）

- 未改：`page.py`、`media_registry.py`、引擎、`_media_service.py`、`calib_core/**`、`_media.py`、`core/download/**`、`core/shared/**` 源实现。
- 未新增 TS `features/` 目录、未进 NAV、未改 `ipc-contract.ts` / `types.ts` / preload / main IPC 装配。
- 备注：`src/features/library/page.py` 在 git 工作区显示 `M`（版本号 3.3.1→3.3.2、`show_header=False`），为**本轮之前既存改动**，A-1 未编辑该文件；`agent_cli.py` diff 中的 settings/subtitle/media/editor 注册块同样为既存工作区内容，本包仅追加 library 块。

## 2. import 链实测结论（A-1 最易翻车点，取证）

日志：`docs\round8\logs\a-1-import-chain.log`。项目 Python 3.12.10 子进程逐层 `importlib.import_module`，探测 `sys.modules` 中 `PySide6/PySide2/PyQt5/PyQt6/shiboken6/shiboken2`：

| 模块 | import | Qt 模块 |
|---|---|---|
| `core.shared.paths` | ok | `[]` |
| `core.shared.proc` | ok | `[]` |
| `core.shared.textio` | ok | `[]` |
| `core.download.util` | ok | `[]` |
| `core.download.media` | ok | `[]` |
| `core.download.deps` | ok | `[]` |
| `core.shared.proxy` | ok | `[]` |
| `core.shared.runtime` | ok | `[]` |
| `core.shared.config` | ok | `[]` |
| `core.shared.log` | ok | `[]` |
| `features._service_kit` | ok | `[]` |
| `features._media` | ok | `[]` |
| `features.library._library_service`（被测服务） | ok | `[]` |
| `features.library.page`（对照） | ok | **20 个**：PySide6.QtCore/QtGui/QtWidgets/QtSvg/support/* + shiboken6 |

**结论**：服务模块依赖的 stdlib + `core.shared.*` + `features._service_kit` / `_media` 链路在无 Qt 环境可 import 成功；`features.library.page` 模块级拉入完整 PySide6，**服务模块不得 import page**。parity 右路在测试桥里直引 page（headless 只 import、不建 QApplication），本环境 PySide6 已装故直引路可用；若在无 Qt 环境跑，桥会显式回退转写参考实现并打印 `[PARITY SKIP]` 原因，禁止静默 pass。

### 2.1 直接 import 复用的符号

| 符号 | 来源 | 用途 |
|---|---|---|
| `THUMB_CACHE_DIR`、`FFMPEG_PATH`、`FFPROBE_PATH` | `core.shared.paths` | 缓存目录（裁决 R-4 沿用 Python 侧）、bundled 工具路径 |
| `run_process` | `core.shared.proc` | 窗口隐藏的子进程封装（与 editor/subtitle 同骨架） |
| `decode_bytes_any` | `core.shared.textio` | ffprobe stdout 解码 |
| `VIDEO_EXTS` | `features._media` | 扩展名表（**集合直接复用，未手抄**；实测 **29** 项，A-0 盘点口径 28 系计数偏差，服务无漂移） |
| `ServiceSpec` / `ServiceError` / `_Emitter` / `main` / 校验助手 | `features._service_kit` | 信封、心跳、超时、NDJSON 事件主流程 |

### 2.2 服务内同口径薄封装（未直接 import 源符号；附原因）

| 实现 | 照抄自 | 照抄点 | 为什么不直接 import |
|---|---|---|---|
| `_probe_duration` | `core/download/media.py:31-54 get_duration` | ffprobe 参数逐字一致：`[ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]`；失败口径 0.0；`decode_bytes_any` 解码 | `get_duration` 无硬超时（裁决 R-2 需补 15s），且带 5000 条进程内 `_DUR_CACHE`；sidecar 一次性进程，进程内缓存无意义；超时/日志口径需在服务内接管 |
| `thumb_cache_name` | `page.py:33-45` | stem 净化 `[^\w.-] → _` 截断 60；`__` + md5(abspath utf-8 replace)[:8] + `__` + int(mtime) + `.jpg`；mtime 取不到记 0 | page 模块级拉 PySide6（§2 对照证据），不可 import；parity 双路逐字对照 |
| scan 遍历/排除/排序/name 口径 | `page.py:167-193` | 点目录 + `thumb_cache` 跳过；basename 小写排序；根目录 basename / 子目录相对路径 | 同上，page 不可 import |
| `_extract_frame` / seek 选择 | `page.py:205,215-221` | 时长 ≥12s seek=5，失败回退 0s；`scale=260:-2`；120s 超时；**无 `-q:v`**（裁决 V-7） | 同上 |
| 缓存命中判定 | `page.py:203` | 仅 `os.path.isfile` 存在判定，不校验大小/解码（裁决 V-6） | 同上 |

## 3. parity 单测结果（9 组边界，失败 0）

桥输出：`docs\round8\logs\a-1-parity-bridge.json`。`pageAvailable=true`，`pageReason=null`；左路服务实现 vs 右路 Qt `page.thumb_cache_name`，9/9 `match=true`，结构断言（endswithJpg / digest8Hex / stampDigits / stemLenLe60）全 true。

| # | 用例 | 输入 stem / 场景 | 期望（ref = Qt 源） | 实际（svc = 服务） | 一致 |
|---|---|---|---|---|---|
| 1 | cjk | `中文 片段.mp4` | `中文_片段__3f748e23__1795952868.jpg` | 同左 | ✅ |
| 2 | japanese | `サンプル動画.mkv` | `サンプル動画__46a78e70__1795952868.jpg` | 同左 | ✅ |
| 3 | long-stem | 80 字符中文 stem `.webm` | 截断 60：`长长…长长__eb90f7de__1795952868.jpg` | 同左 | ✅ |
| 4 | ext-upper | `UPPER.MP4` | `UPPER__07029b20__1795952868.jpg` | 同左 | ✅ |
| 5 | ext-mixed | `mixed.Mkv` | `mixed__36190cca__1795952868.jpg` | 同左 | ✅ |
| 6 | same-name-A | `dirA/same.mp4` | `same__3a3418a2__1795952868.jpg` | 同左 | ✅ |
| 7 | same-name-B | `dirB/same.mp4`（同名不同目录） | `same__58e5463b__1795952868.jpg`（摘要不同，防串图） | 同左；与 #6 文件名不同 | ✅ |
| 8 | sanitize | `a#b&c d!.ts` | `a_b_c_d___85e72bd7__1795952868.jpg` | 同左 | ✅ |
| 9 | missing-mtime | `no-such-file.mov`（不存在） | `no-such-file__f546b7cc__0.jpg`（stamp=0） | 同左 | ✅ |

覆盖：ADR §D6 六组边界（中日文/净化字符、超长截断 60、扩展名大小写、同名不同目录、mtime 缺失记 0、abspath 归一）+ seek ≥12s / ＜12s 分支（fixture 另造 13s 长片段，见 §4 #3）。

## 4. fixture 功能测试（10 测试 / 0 失败；14 类场景）

日志：`docs\round8\logs\a-1-library-python.log`（10 pass / 0 fail / 0 skip，exit 0）。夹具全部落 `%TEMP%`（`vt-lib-*` 前缀）与隔离临时数据根，不落工程内。

| 测试 | 覆盖场景 | 结果 |
|---|---|---|
| 0 前置依赖与隔离基线 | Python/入口存在；隔离 env 钉死 | ok |
| 1 parity | §3 九组边界 | ok |
| 2 scan | 嵌套子目录递归；点目录 `.hidden` 排除；`thumb_cache` 目录排除；多扩展名（`.mp4`/`.MP4`/`.mkv`/`.mov`，含大写）；basename 小写排序；`name` 混合口径（根=basename，子=相对路径）；字节 size；时长；`totalBytes`=size 之和；scan 阶段**不发** progress（裁决 R-3） | ok |
| 3 thumbs | 抽帧成功；progress 真实 `current/total/pct`；≥12s 片段走 seek=5 分支；二次调用缓存命中（`isfile` 跳过，缩略图 mtime 不变证明不重复抽帧） | ok |
| 4 负向 | 空目录 → `count:0` 成功信封；目录不存在 → `dir-not-found` | ok |
| 5 负向 | ffprobe 缺失（注入缝 `VT_LIB_FFPROBE` 指向不存在路径）→ scan `tool-missing`；**不联网下载** | ok |
| 6 负向 | ffmpeg 缺失（`VT_LIB_FFMPEG` 注入）→ thumbs 单项 `ok:false`，信封仍成功、不中断其余项 | ok |
| 7 负向 | 非法入参三例：缺 folder / 相对路径 / `paths` 非数组 → `invalid-request` | ok |
| 8 schema | 成功信封 / 失败信封 / progress / log 事件对照 `library-service.schema.json`（Python jsonschema Draft 2020-12） | ok |
| 9 隔离负例 | 真实学习库 + 全量 `calib_core` 指纹跑前/跑后逐位一致 | ok |

## 5. 真实 `library.scan` 调用摘要（临时目录冒烟）

- 夹具：`clip-a.mp4`（1s，纯视频 libx264）、`clip-b.mkv`（13s），ffmpeg 走生产根 `tools\ffmpeg.exe`；请求 `{ version:"1.0.0", requestId:"lib-smoke-001", op:"library.scan", params:{ folder } }`，隔离 env（`VT_DATA_ROOT` 临时目录、`VT_NO_SYNC=1`、`VT_NO_CALIB_SYNC=1`）。
- 响应：`ok=true`；**videos=2，count=2，totalBytes=10805**。
  - `clip-a.mp4`：size=2281，durationSec=1
  - `clip-b.mkv`：size=8524，durationSec=13
- 冒烟后临时目录已清理。

## 6. run-delta 紧包裹（零写入核验）

指纹口径：SHA256 大写 + size + mtime_ns(bigint)。快照：`a-1-fingerprint-before.json` / `a-1-fingerprint-after.json`。

| 对象 | 跑前 sha256 | 跑后 sha256 | size | mtime_ns | 结论 |
|---|---|---|---|---|---|
| `subtitle_learned_kb.json` | `A432369449D4957F454DD381D71ADAFEE376F756A2E067A071162E06FE7AD6B7` | 同左 | 2224530 | 1795924588063409900 | 逐位一致 |
| `calib_core/**/*.py`（38 个） | 跑前快照覆盖顶层 18 个 + KB；重叠 19 项逐一比对 **changed=[]** | 跑后全量 38 个（含 `data/` 子目录 20 个） | — | — | 见下 |

- 重叠项比对：before 19 项（KB + 顶层 18 py）与 after 同名键 sha256/size/mtime_ns 全相等，`changed: []`。
- `calib_core/data/` 子目录 20 个 py：before 快照初版未递归收录；补偿证据：① 测试 #9 harness `dirPythonFingerprints` 递归全量 calib_core，跑前/跑后 A/B 断言通过；② 门禁窗口 mtime 扫描：38 个 py 无一在近 40 分钟内被改写；③ KB 最后写时间 11:56:28，早于本包门禁窗口。
- 说明：生产根 git 工作区存在既存 `M` 标记（`calib_core/_doc.py`、`cli.py`、`data/ark.py` 等与 KB），系本轮之前的工作区状态，非 A-1 漂移；本包未对这些文件做任何写操作。
- 无 `subtitle_learned_kb.json.bak`（生产根不存在该文件）。

## 7. 门禁 8 项数字

| # | 门禁脚本 | 结果 | 日志 |
|---|---|---|---|
| 1 | `test:library:python`（新增） | **10 pass / 0 fail / 0 skip**，exit 0 | `a-1-library-python.log` |
| 2 | `test:editor:python` | **31 pass / 0 fail**（无回归） | `a-1-editor-python.log` |
| 3 | `test:subtitle:contract` | **7 pass / 0 fail**；30 业务通道断言不变 | `a-1-subtitle-contract.log` |
| 4 | `typecheck` | exit 0（node + web 双 `tsc --noEmit`） | `a-1-typecheck.log` |
| 5 | `build` | exit 0；main **41** modules / preload **4** / renderer **152**（与基线一致） | `a-1-build.log` |
| 6 | `test:home` | **4 pass / 0 fail**；导航 **7** 项不变 | `a-1-test-home.log` |
| 7 | `test:blocks:scan` | **14 规则，0 violations，0 files** | `a-1-blocks-scan.log` |
| 8 | `test:ipc` | **12 pass / 0 fail**；业务通道仍 **30**（窗口 4 通道独立平面不计入） | `a-1-test-ipc.log` |

- 进程残留核验：`Get-Process electron,python,pythonw` 计数 **0**。
- schema 元校验：`Draft202012Validator.check_schema` 通过，22 个 `$defs`。

## 8. 裁决落地对照（ADR §10）

| 裁决 | 落地情况 |
|---|---|
| R-1 `shell:open` 归属 | 本包通道冻结 30，未建 TS `shell` 归属组、未建导航积木、NAV 仍 7；schema 保留 `shell.open`。**未触发降级**（未新增 FeatureId，blocks manifest 规则不强制；若 A-2 接线时规则要求每个 FeatureId 有 features 目录，则按裁决降级并入 `dialog` 并在当时包报告写明） |
| R-2 时长超时 15s | `DURATION_TIMEOUT_SEC = float(env VT_LIB_DURATION_TIMEOUT or 15)`；超时记 `durationSec=0.0` 并发一条 `scope=library` warn `log`，不静默 |
| R-3 scan 不发 progress | `_op_scan` 不调 `emitter.progress`；测试 #2 断言 scan 事件中无 progress；progress 仅 thumbs 发真实 current/total/pct；schema 保留 progress 定义复用 |
| R-4 缓存目录 | 复用 `core.shared.paths.THUMB_CACHE_DIR`（`data\thumb_cache`，随 `VT_DATA_ROOT` 解析），sidecar 管理，TS 不另存副本；parity 桥同口径解析 |
| V-1 混合 name 口径 | 保留（测试 #2 子目录相对路径断言） |
| V-3 不联网 | 工具解析只查 bundled → `shutil.which`；**绝不调用 `ensure_ffmpeg`**；缺失分别 `tool-missing` / 单项 `ok:false` |
| V-5 通道/操作名 | 采用 `library.thumbs`；**schema / 服务 OPS** 均为 `library.thumbs`，无占位残留。renderer 旧 mock `api.ts:24` / `types.ts:55` / `CapabilityBanner.tsx:5` 仍保留 `thumbnails` 能力键文本，属 A-2 页面接真退役范围，本包按边界不改 renderer |
| V-6 存在即命中 | `isfile` 判定，不校验大小/解码；二次调用不重复抽帧（测试 #3 mtime 不变证明） |
| V-7 不加 `-q:v` | 抽帧命令无 `-q:v`，与 Qt `page.py:219` 一致 |

## 9. 风险与未决（不阻塞 A-1，留后续包）

1. **TS 接线未做**：`library:scan` / `library:thumbs` / `shell:open` 三通道、preload 白名单、main handler、renderer 页面接真均属 A-2/A-3；本包 Python 服务与契约已就绪，通道计数仍 30。
2. **parity 右路环境依赖**：无 PySide6 环境直引 page 会回退转写参考实现 + 结构黄金断言，并打印显式 SKIP 原因；本环境直引成功。
3. **`VIDEO_EXTS` 实测 29 项**（A-0 盘点记 28）：服务直接复用集合无手抄漂移；计数差异仅为盘点记录偏差，后续包如需在 TS 侧列扩展名表应以 Python 集合为准。
4. **缓存坏图不自动刷新**（V-6 已知接受）：存在即命中，损坏缓存图重抽列后续增强。
5. **时长探测 15s 阈值**（V-4/R-2）：超长 NAS 首读可能误超时；env `VT_LIB_DURATION_TIMEOUT` 可覆盖标定。
6. **`shell:open` 最终归属**（新建 `shell` 组 vs 并入 `dialog`）留 A-2 裁决；A-1 未改动归属表。
7. 遗留临时目录：`%TEMP%\vt-harness-data-*`、`vt-lib-*` 为测试 harness 隔离数据根，进程退出后不清理（与既有 editor/subtitle harness 同口径）；parity 桥夹具在隔离数据根 `data\tmp\vt-lib-parity-*` 下。
