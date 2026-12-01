# A-0 视频库（library）行为盘点（Qt 实际语义对照）

- 日期：2026-11-29
- 范围：Round8 A-0 只读盘点，不改任何业务代码
- Qt 参考根（冻结，只读）：`D:\Agent Work\软件开发\视频工具箱`
- TS 工程根：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 证据口径：每条给出「文件:行号 + 关键代码摘要 + 实测/推断」。行号来自本包实读源码；「实测」= 本包门禁/静态核对可复核，「推断」= 由代码语义推出、未在真机点验。

## 0. 涉及的 Qt 源文件

| 文件（相对 Python 根） | 行数 | 职责 |
|---|---|---|
| `src\features\library\page.py` | 381 | 视频库页：扫描 worker、缩略图 worker、卡片装配、单击/右键行为 |
| `src\features\library\media_registry.py` | 610 | 目录监视索引层（QFileSystemWatcher + 轮询），**不是**页面扫描逻辑 |
| `src\features\library\feature.py` | 17 | FeatureSpec 登记（nav/order/messages） |
| `src\features\library\__init__.py` | 3 | 包说明 |
| `src\features\_media.py` | — | `VIDEO_EXTS` 扩展名表（页面扫描实际引用） |
| `src\core\download\media.py` | — | `get_duration`（ffprobe 时长探测） |
| `src\core\download\util.py` | — | `format_size` / `open_folder` |
| `src\core\shared\paths.py` | — | `THUMB_CACHE_DIR` / `clean_path` |
| `src\core\shared\proc.py` | — | `run_process`（子进程隐藏控制台封装） |
| `src\core\download\deps.py` | — | `ensure_ffmpeg`（ffmpeg/ffprobe 定位，缺失会联网下载） |

> 注意：`media_registry.py` 的 `VIDEO_EXTS`（8 项，L36）与页面扫描用的 `_media.VIDEO_EXTS`（28 项，见 §3）**不是同一组**；页面扫描走后者。registry 是下载目录监视/配对的索引层，本包盘点以 `page.py` 的用户可见行为为准。

---

## 15 条 Qt 行为逐条盘点

### 1. 目录递归（是否递归子目录、深度限制）

- 证据：`page.py:171` `for root, dirs, files in os.walk(folder):`
- 摘要：页面扫描用 `os.walk` 全量递归子目录，**页面层没有深度上限**。
- 对照：`media_registry.py:60` `SCAN_MAX_DEPTH = 3`、L215-218 下钻截断，是监视索引层的口径，不作用于本页扫描。
- 实测/推断：推断（代码直读）。A-1 移植时若要保留 Qt 口径，应为「无限递归」；如需限深须在 ADR 单列偏离。

### 2. 跳过点目录与 `thumb_cache`

- 证据：`page.py:172-173`
  ```python
  dirs[:] = [d for d in dirs
             if not d.startswith(".") and d != "thumb_cache"]
  ```
- 摘要：下钻时跳过「以 `.` 开头的目录」和名为 `thumb_cache` 的目录。被跳过的是目录；点文件本身没有单独过滤（`page.py:174-176` 文件只按扩展名判定）。
- 对照：registry 层 `SKIP_DIRS = {"成品", "合成结果", "合成输出", "pipeline_work", ".git", "__pycache__"}`（`media_registry.py:54`），页面扫描**不应用**这组跳过目录。
- 实测/推断：推断。A-1 对齐口径：仅跳过点目录 + `thumb_cache`；`成品/合成结果/…` 等是流水线产物目录，Qt 视频库页不排除。

### 3. `VIDEO_EXTS` 具体集合

- 证据：`page.py:26` `from features._media import VIDEO_EXTS`；`page.py:28` `LIB_EXTS = set(VIDEO_EXTS)`；集合定义 `src\features\_media.py:14-17`：
  ```
  .mp4 .mkv .avi .mov .flv .wmv .ts .m4v .webm .av1 .264 .h264 .x264
  .265 .h265 .x265 .hevc .m2ts .mts .vob .ogv .3gp .mpg .mpeg .divx
  .rm .rmvb .asf .mxf
  ```
  共 **28** 个扩展名（小写匹配，`page.py:175` `os.path.splitext(n)[1].lower() in LIB_EXTS`）。
- 实测/推断：实测（集合逐项读自源码）。注意不含 `.mka/.mp3` 等音频（音频在 `_media.py:18-20` 的 `AUDIO_EXTS`，页面不收录）。

### 4. 排序规则（basename 还是相对路径）

- 证据：`page.py:177` `paths.sort(key=lambda p: os.path.basename(p).lower())`
- 摘要：按 **basename 小写**排序，不是按相对路径、也不是按绝对路径。
- 实测/推断：推断。同名不同目录的文件排序稳定性由 os.walk 顺序兜底，Qt 未做二级排序键。

### 5. `name` 字段：相对路径还是 basename

- 证据：`page.py:184-185`
  ```python
  rel = os.path.relpath(p, folder)
  name = rel if os.path.dirname(rel) else os.path.basename(p)
  ```
- 摘要：**混合口径**——文件在所选目录根下时 `name = basename`；在子目录里时 `name = 相对路径`（含子目录前缀，分隔符为当前 OS 分隔符）。
- 对照：`path` 字段始终是绝对路径（`page.py:187` `"path": p`）。
- 实测/推断：推断。A-1 契约若统一成 basename 或统一成相对路径，都是对 Qt 的偏离，需在 ADR 记录。

### 6. `size` 口径（字节 / 格式化）

- 证据：`page.py:181-183` `size = os.path.getsize(p)`，`OSError` 时 `size = 0`；`page.py:187` 入条目；展示格式化 `page.py:307` `engine.format_size(v['size'])`。
- 格式化实现：`core\download\util.py:70-75` `format_size`，单位 B/KB/MB/GB/TB，保留两位小数。
- 摘要：服务层返回**字节整数**；格式化只发生在卡片展示层。stat 失败记 0 字节。
- 实测/推断：推断。

### 7. ffprobe 时长：调用方式、超时、失败返回

- 证据：`page.py:188` `"dur": engine.get_duration(p, ffprobe)`；实现 `core\download\media.py:31-54`：
  - 命令（L32-37）：`ffprobe -v error -show_entries format=duration -of csv=p=0 <filepath>`
  - stat 失败：L39-42 直接 `return 0.0`
  - 缓存：L28 `_DUR_CACHE`，键 = 绝对路径 + size + mtime_ns；L51-53 超 5000 条清空
  - 执行：L47 `run_process(cmd, capture_output=True, check=True)`，**未传 timeout**（对比缩略图抽取有 120s 超时，见 §9）
  - 异常：L49-50 `except Exception: dur = 0.0`；解析 `float(... or 0.0)`
- 摘要：失败返回 **`0.0`**（不是 `None`）；时长探测本身无硬超时；进程级缓存避免同文件重复 spawn ffprobe。
- 实测/推断：推断。A-1 服务化时建议补一个硬超时（当前 Qt 口径无超时是潜在 hang 点，列入偏离建议，见 ADR §D-7）。

### 8. 缩略图命名规则（`page.thumb_cache_name` 逐字实现）

- 证据：`page.py:33-45`
  ```python
  stem = os.path.splitext(os.path.basename(path))[0]
  try:
      stamp = int(os.path.getmtime(path))
  except OSError:
      stamp = 0
  digest = hashlib.md5(os.path.abspath(path).encode("utf-8", "replace")).hexdigest()[:8]
  return re.sub(r"[^\w.-]", "_", stem)[:60] + "__" + digest + "__" + str(stamp) + ".jpg"
  ```
- 逐字拆解：
  1. `stem` = basename 去掉扩展名；
  2. `stamp` = mtime 取整秒；取不到记 `0`；
  3. `digest` = **绝对路径** UTF-8（`replace` 错码）MD5 十六进制前 8 位；
  4. 文件名 = 净化后的 stem（`[^\w.-]` → `_`，截断 60 字符）+ `__` + 8 位摘要 + `__` + stamp + `.jpg`。
- 要点：含目录路径哈希（防同名文件串图，L34 注释）；扩展名固定 `.jpg`（v1.10.0 起，L36-37 注释）。
- 实测/推断：推断。A-1 parity 单测必须逐字复刻此函数（见 ADR §D-6）。

### 9. 缩略图生成参数（seek 回退、`260:-2`、jpg 质量）

- 证据：
  - 尺寸常量：`page.py:30` `CARD_W, THUMB_W, THUMB_H = 286, 260, 146`
  - seek 选择：`page.py:205` `seek = 5 if (v["dur"] or 0) >= 12 else 0`
  - 回退：`page.py:207-208` 5s 抽取失败且原 seek≠0 时，再用 `0` 抽一次
  - 命令：`page.py:215-219`
    ```python
    cmd = [ffmpeg, "-y"]
    if seek: cmd += ["-ss", str(seek)]
    cmd += ["-i", video, "-frames:v", "1", "-vf", f"scale={THUMB_W}:-2", thumb]
    ```
  - 超时：`page.py:221` `engine.run_process(cmd, capture_output=True, timeout=120).returncode == 0`
  - 异常：L222-223 `except Exception: return False`
- 摘要：缩放 `scale=260:-2`（宽 260，高度按比例取偶数）；seek 5s 仅对时长 ≥12s 的视频使用，短片段直接 0s；5s 失败回退 0s；**命令行未指定 jpg 质量/比特率**，走 ffmpeg mjpeg 默认质量；单帧 `-frames:v 1`；超时 120s。
- 实测/推断：推断。

### 10. 缓存命中判定（存在即跳过 / 大小校验）

- 证据：`page.py:203` `if os.path.isfile(v["thumb"]): continue`
- 摘要：**仅判定文件存在**；不校验大小、不校验可解码、不比对 mtime 与命名 stamp。损坏/空文件不会触发重抽（卡片侧 `page.py:252-255` 解码失败才显示「缩略图损坏」，但不会回写缓存）。
- 实测/推断：推断。

### 11. 空目录 / 目录不存在 / 扫描异常 三种态的实际返回

- **目录不存在**：`page.py:157-159` refresh 内 `if not os.path.isdir(folder):` → `empty_label` 文案「视频库文件夹不存在，请先选择一个有效文件夹」，**不起后台 worker**。
- **扫描异常**：`page.py:192-193` worker `except Exception as e:` → 队列 `("lib_scan_done", None, str(e))`；`page.py:230-233` `on_scan_done` 收到 err → 清空卡片，`empty_label` = `扫描失败：{err}`。
- **空目录**：`page.py:235-237` `videos` 为空 → `count_label`「共 0 个视频」，`empty_label`「该文件夹下没有找到视频文件」。
- 实测/推断：推断。三态在 TS 侧当前分别被 `unavailable` 占位文案覆盖（见 §TS 盘点），A-1 需映射到错误码/空态。

### 12. 卡片单击的真实行为

- 证据：`page.py:323-326`
  ```python
  def _on_card_click(self, event, path):
      if event.button() == Qt.LeftButton:
          engine.open_folder(os.path.dirname(path))
          self._open_file(path)
  ```
  `page.py:329-333`
  ```python
  @staticmethod
  def _open_file(path):
      try:
          os.startfile(path)
      except OSError:
          pass
  ```
- 摘要：**左键单击同时做两件事**：① 调系统文件管理器打开所在目录；② `os.startfile(path)` 交给系统默认播放器打开文件。**不是内嵌 mpv**（Qt 页无播放器控件）。
- `open_folder` 实现：`core\download\util.py:88-93`，Windows `os.startfile(path)`，非 Windows 平台静默 `pass`。
- 实测/推断：推断（`os.startfile` 行为为 Windows 既定语义）。TS README L107 称「单击卡片也不会播放」是 TS mock 现状，**不代表 Qt 语义**。

### 13. 右键「打开所在目录」实现

- 证据：`page.py:312-314`
  ```python
  box.setContextMenuPolicy(Qt.CustomContextMenu)
  box.customContextMenuRequested.connect(
      lambda _pos, p=v["path"]: engine.open_folder(os.path.dirname(p)))
  ```
- 摘要：右键仅打开所在目录，**不播放文件**。
- 文档漂移提示：TS `README.md:107` 写「右键『打开所在目录』在原页面本来就没有实现」，与 Qt 源码 `page.py:312-314` 不符；以源码为准，该 README 表述应在 A-2 退役 mock 时一并更正。
- 实测/推断：推断。

### 14. 计数与总大小口径（含不含被跳过项）

- 证据：`page.py:239-240`
  ```python
  total = sum(v["size"] for v in self.videos)
  self.count_label.setText(f"共 {len(self.videos)} 个视频 · {engine.format_size(total)}")
  ```
- 摘要：`count = len(videos)`、`totalBytes = sum(size)`，**只统计扫出的视频条目**；被跳过目录、非 28 扩展名文件、stat 失败记 0 字节的条目仍计入条数但大小计 0。
- 实测/推断：推断。

### 15. 进度回调通道（Qt 用什么，是否需要迁到 `subtitle:progress` scope 扩展）

- 证据（Qt 侧）：页面经 `self.app.q` 队列发 4 类消息：
  - `lib_scan_done`：`page.py:191`（成功，videos 列表）/ `page.py:193`（异常，err 字符串）；订阅 `page.py:120-121`
  - `lib_thumb`：`page.py:210`（单张缩略图就绪）；订阅 `page.py:122-123`
  - `lib_thumb_fail`：`page.py:212`（单张失败）；订阅 `page.py:124-125`
  - `lib_log`：`page.py:199`（ffmpeg 不可用等日志）；订阅 `page.py:126-127`
- 摘要：Qt **没有百分比进度**；扫描阶段只在开始时置「正在扫描视频 …」文案（`page.py:163`），缩略图逐条回推就绪/失败。
- TS 现状：事件平面只有 `subtitle:log` / `subtitle:progress`（`src\shared\ipc-contract.ts:124-127`）；`ProgressPayload.scope: LogScope`（`src\shared\types.ts:483-487`），`LogScope` 当前 6 值 `'calib' | 'translate' | 'transcribe' | 'compose' | 'download' | 'edit'`（`types.ts:13`），**无 `'library'`**。
- 结论：A-1 复用 `subtitle:progress` 通道时需把 scope 扩为含 `'library'`；扫描阶段 Qt 无进度数值，契约需允许「label 型进度 / pct=0」，缩略图阶段可按 current/total 给百分比。

---

## TS 现有积木「假在哪」逐文件盘点

目录：`src\renderer\src\features\library\`，实读 16 个文件（components 为 7 个，非任务书预估的 6 个）。

| # | 文件 | 行数 | mock / 占位来源与调用点 | 影响面（A-2 退役清单） |
|---|---|---|---|---|
| 1 | `data\preview.ts` | 91 | 10 条硬编码演示条目（文件名/大小/时长/渐变，L14-85）；占位目录 `PREVIEW_FOLDER = 'I:\\Agent Work\\…\\downloads'`（L12，非本机真实路径）；`PREVIEW_LIBRARY.summaryLabel` 固定「共 10 个视频 · 4.82 GB」（L87-91） | A-2 删除整文件；`config.ts`/`index.ts` 的对应导入与导出一并移除 |
| 2 | `config.ts` | 26 | L2 导入 preview；L17 空目录回落 `PREVIEW_FOLDER`；L23 `previewData` 默认 `PREVIEW_LIBRARY`；L5-6 `previewNotice` 文案；L10 标题/说明文案沿用 Qt | 接真后 `previewData` 恒 null；preview 相关分支与占位目录回落删除，标题/说明保留 |
| 3 | `page.tsx` | 176 | L33 初始 items = 预览条目；L34-38 summary 以「预览数据 · 」前缀；L39 `previewMode` 初始 = 有预览数据；L141-147 预览态渲染 `CapabilityBanner`；L124-130 `activate` 只弹 mock 提示，不播放、不开目录；L158「同步下载目录」按钮当前错误地调 `runScan`（语义错位，Qt 是拉取下载目录路径，`page.py:140-142`）；L165-169 网格/空态装配 | 接真后：items 来自 `api.scan`；previewMode/CapabilityBanner 移除；activate 改走 `shell:open`；同步按钮改读全局下载目录 |
| 4 | `api.ts` | 101 | L22-27 四个计划通道名（`library:scan`/`library:thumbnails`/`library:pickFolder`/`library:openFolder`）仅登记未接线；L39-49 能力自检除 probe 外全 `unavailable`；L61-67 `scan` 恒返回 `{status:'unavailable'}`；L69-91 `probe` 复用既有 `subtitle:probe`（本页唯一真实 IPC 调用）；L93-99 `pickFolder`/`openFolder` 恒 unavailable | A-1 重写为 `library:scan` / `library:thumbs` / `shell:open` 三个真通道封装；probe 复用去留由 A-1 定（扫描结果已带时长，预计退役） |
| 5 | `types.ts` | 93 | L18-26 `LibraryItem` 用预格式化的 `sizeLabel`/`durationLabel` + `gradient` 渐变占位，无真实 `thumbPath`/`thumbExists`；L29-34 preview fixture 形状；L61-69 scan 结果联合类型含 `source:'preview'` | 接真后 item 形状改为 `{path,name,size,durationSec,thumbPath,thumbExists}`；preview 类型分支删除 |
| 6 | `components\LibraryCard.tsx` | 44 | L14 渐变兜底；L31 用 `linear-gradient` 画缩略图；L33 播放圆标 SVG；L34 时长角标；无 `<img>` 真实缩略图 | A-1 改为真实缩略图 `<img>`（thumbPath），渐变仅作加载/失败兜底 |
| 7 | `components\LibraryGrid.tsx` | 19 | 纯渲染，条目来自 page；无独立 mock | 保留，接真后数据源切换 |
| 8 | `components\LibraryToolbar.tsx` | 52 | 四按钮（浏览/同步/刷新/打开文件夹）全部转交 api；当前 api 侧恒 unavailable | 保留；浏览改调 `settings:pickDirectory`，打开文件夹改调 `shell:open` |
| 9 | `components\LibraryEmpty.tsx` | 18 | 空态文案写「真实目录扫描与缩略图生成能力尚未接入」；L11 字面量 `library:scan` | 接真后文案改为 Qt 空态「该文件夹下没有找到视频文件」 |
| 10 | `components\CapabilityBanner.tsx` | 42 | L3-10 六能力行；L28 `PREVIEW / MOCK` 徽标；L38 演示条目计数 | A-2 整组件删除（previewMode 不复存在） |
| 11 | `components\PageNotice.tsx` | 13 | 页内自管轻提示（壳层无 toast 口子）；非 mock 数据 | 保留 |
| 12 | `components\ui.tsx` | 85 | 私有 SVG 图标 / Btn / Card 原子；无 mock 数据 | 保留 |
| 13 | `index.ts` | 28 | L14 再导出 `PREVIEW_FOLDER`/`PREVIEW_LIBRARY`；其余为类型/组件出口 | A-2 删除 preview 再导出 |
| 14 | `feature.json` | 21 | L14 `services: []`（不虚报依赖）；L15 只读 `dirs.download`；L6 自述「预览版」 | A-1 补 `library.scan`/`library.thumbs`/`shell.open` 服务声明（按 feature.schema.json services 形状） |
| 15 | `styles\library.css` | 335 | 纯 `lb-` 前缀私有样式；含渐变兜底色 | 保留；缩略图卡片样式接真后微调 |
| 16 | `README.md` | 169 | 现状说明；L107 右键表述与 Qt 源码不符（见 §13）；L165-167 记录遗留 mock | A-2 同步更新；遗留条目逐条核销 |

### 目录外遗留 mock（无生产引用，A-2 一并核销）

- `src\renderer\src\data\mock.ts:23-34` `LIB_ITEMS`（10 条三元组）；L36-41 `THUMB_GRADIENTS`（10 组渐变）。grep 确认无生产文件 import 这两个导出（仅 mock.ts 自身与 library README 提及）。
- `src\renderer\styles\pages.css:26-60` `.lib-grid / .lib-card / .lib-thumb …` 旧类名，已无引用（积木内样式在 `library.css` 的 `lb-` 前缀下）。
- `mock.ts` 其余导出（`PIPE_LOGS`/`PIPELINE_JOBS` 等）属流水线页 B 包范围，本包不动。

### 现有 TS 调用链小结

`page.tsx` → `createLibraryApi(api)`（`api.ts`）→ 仅 `probe` 经 preload `subtitle:probe` 真调用；`scan/pickFolder/openFolder` 全部本地返回 unavailable；展示数据来自 `data/preview.ts`，经 `config.ts` 注入 `page.tsx` 初始 state。无兄弟积木 import、无 fs/child_process/net/electron 直用（blocks:scan 本包复核 0 违规，见 `logs/a-0-blocks-scan.log`）。
