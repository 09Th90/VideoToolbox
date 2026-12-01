# Round8 A-0 报告：视频库接真前的只读盘点 + 冻结

- 日期：2026-11-29
- 范围：A-0（只读盘点 + 冻结决策 + 契约草案）；**未进 A-1/A-2/A-3/B 包**
- 工程根：TS `D:\Agent Work\软件开发\视频工具箱-TypeScript`；Python 生产根 `D:\Agent Work\软件开发\视频工具箱`（零改动）
- 结论：**A-0 完成，零业务代码改动**；5 项门禁全绿；新 schema 已落盘且未触发任何计数断言变红。

## 1. 改动清单（本包新增，无修改既有文件）

| 文件 | 行数 | 体积 | 性质 |
|---|---|---|---|
| `docs\round8\library-inventory.md` | 232 | 17,995 B | 行为盘点（15 条 Qt 语义 + TS 16 文件假位） |
| `docs\round8\library-adr.md` | 176 | 15,823 B | 冻结决策 / 备选 / 影响面 / 验收口径 / 偏离建议 |
| `contracts\library-service.schema.json` | 286 | 11,205 B | scan / thumbs / open 三操作 + progress/log 事件 + 错误码枚举 |
| `docs\round8\a-0-report.md` | 本文件 | — | 收口报告 |
| `docs\round8\logs\a-0-typecheck.log` | — | — | typecheck 原始日志 |
| `docs\round8\logs\a-0-build.log` | — | — | build 原始日志 |
| `docs\round8\logs\a-0-test-home.log` | — | — | test:home 原始日志 |
| `docs\round8\logs\a-0-blocks-scan.log` | — | — | test:blocks:scan 原始日志 |
| `docs\round8\logs\a-0-test-ipc.log` | — | — | test:ipc 原始日志 |
| `docs\round8\logs\a-0-baseline-files.txt` | 200 | — | 开工前 src(193) + contracts(7) 指纹快照 |

- 既有源码：`src\` 193 文件与开工快照**逐位一致**（mtime + size 比对 IDENTICAL）；`contracts\` 原 7 个 schema 未改，仅新增 1 个。
- 未改：`package.json`、`src\shared\ipc-contract.ts`、preload、主进程 handler、feature.json、Python 生产根任何文件。

## 2. 盘点 15 条结论摘要（证据行号见 inventory）

| # | 条目 | Qt 结论 | 与冻结建议关系 |
|---|---|---|---|
| 1 | 目录递归 | `os.walk` 全量递归，页面层无深度上限 | 一致 |
| 2 | 跳过目录 | 仅跳过点目录 + `thumb_cache`；registry 的 `SKIP_DIRS` 不作用于本页 | 一致（A-1 按此口径） |
| 3 | VIDEO_EXTS | `_media.py:14-17` 共 28 个扩展名，小写匹配 | 一致 |
| 4 | 排序 | basename 小写排序（非相对路径） | 一致 |
| 5 | name 字段 | 混合口径：根目录 basename，子目录相对路径 | **偏离点 V-1**：建议保留 Qt 混合口径，不统一 |
| 6 | size 口径 | 字节整数，stat 失败记 0；格式化在展示层 | 一致 |
| 7 | ffprobe 时长 | 失败返回 `0.0`（非 null）；无硬超时；5000 条进程内缓存 | **偏离点 V-4**：服务化建议补硬超时 |
| 8 | 缩略图命名 | stem 净化截断 60 + `__` + md5(abspath)[:8] + `__` + mtime + `.jpg` | 一致（D6 逐字 parity） |
| 9 | 缩略图参数 | seek 5s（时长≥12s）失败回退 0s；`scale=260:-2`；120s 超时；无 jpg 质量参数 | 一致（V-7 沿用默认质量） |
| 10 | 缓存命中 | 仅 `isfile` 存在判定，不校验大小/解码 | **偏离点 V-6**：parity 先保留，坏图重抽列增强 |
| 11 | 三态 | 不存在 / 扫描异常 / 空目录各有独立文案与分支 | 一致（错误码映射见 ADR D7） |
| 12 | 卡片单击 | 左键 = 开所在目录 + `os.startfile` 系统默认播放器；非内嵌 mpv | 一致（D5） |
| 13 | 右键 | `customContextMenuRequested` → 开所在目录，不播放；**TS README L107 表述有误**，以源码为准 | 一致；README 文案 A-2 更正 |
| 14 | 计数/总大小 | 仅统计扫出视频；跳过项不计；stat 失败条目计条数、大小 0 | 一致 |
| 15 | 进度回调 | Qt 走 `app.q` 四类消息，无百分比；TS 复用 `subtitle:progress`，scope 需扩 `'library'` | **偏离点 V-2**：scan 阶段允许不确定态进度 |

### 与冻结建议冲突/需裁决的条目

- **V-1（§5 name 混合口径）**：冻结方向未指定 name 口径；建议保留 Qt 混合口径，风险是跨平台分隔符展示差异。
- **V-2（§15 进度形态）**：Qt 扫描阶段无百分比，而 ProgressEvent 契约要求 current/total/pct；建议 scan 发不确定态（pct=0），thumbs 发真实进度。
- **V-3（工具缺失不联网）**：Qt `ensure_ffmpeg` 缺失会联网拉 170MB zip（`deps.py:285`）；本包硬边界不联网，服务化改为检测缺失 → `tool-missing`，属**有意偏离**。
- **V-4（§7 时长探测超时）**：Qt `get_duration` 无超时；建议 sidecar 补 15s/文件硬超时。
- **V-5（通道命名）**：api.ts 占位名 `library:thumbnails`，冻结服务名 `library.thumbs`；建议通道定 `library:thumbs`。
- **V-6（§10 缓存命中）**：建议先 parity 保留存在即跳过。
- **V-7（§9 jpg 质量）**：沿用 ffmpeg 默认，不新增 `-q:v`。

## 3. 冻结决策（摘要，全文见 ADR）

1. Python 只暴露 `library.scan`（folder → videos + count + totalBytes）与 `library.thumbs`（paths → 逐项 thumbPath/ok/error，缓存命中跳过，进度走 `subtitle:progress` scope=`library`）。
2. 目录选择复用既有 `settings:pickDirectory`，不新增选目录通道。
3. 新增共享通道 `shell:open`（`{path, reveal?}` → `shell.openPath` / `showItemInFolder`），流水线 B 包复用。
4. 业务通道 **30 → 33**（+`library:scan` +`library:thumbs` +`shell:open`）。
5. 播放 = 系统默认播放器，不做内嵌 mpv。
6. 缩略图命名与 `page.thumb_cache_name` 逐字等价；parity 单测覆盖中文名 / 超长名 / 扩展名大小写 / 同名不同目录 / mtime 缺失 / 分隔符归一。
7. 错误码：`invalid-request` / `dir-not-found` / `tool-missing` / `scan-error` / `thumb-failed` / `engine-error` / `timeout` / `canceled` / `internal`。

## 4. 通道 30→33 执法点改动计划（A-1 同步，本包未改）

| 执法点 | 当前基线 | A-1 改动 |
|---|---|---|
| `tools\settings\ipc-contract.test.ts:245` | preload 白名单 30 | 33 |
| `tools\settings\ipc-contract.test.ts:346` | `all.size === 30` | 33 + 新分组断言 |
| `tools\settings\ipc-contract.test.ts:401` | invoke 常量计数 30 | 33 + 新方法绑定列表 |
| `tools\settings\ipc-contract.test.ts:470-471` | owned / LIST 长度 30 | 33 |
| `tools\subtitle\contract.test.ts:80,83,85` | 通道/归属/Set 双 30 | 33 |
| `tools\settings\ipc-contract.test.ts:437-443` | 15 功能 mount 顺序固定数组 | 末尾追加 `library`、`shell` |
| `src\shared\ipc-contract.ts` 四表 | 30 项 | 同步 +3（编译期 satisfies 约束） |
| `src\main\ipc.ts:54-70` | 15 mounts | 追加 2 mounts |
| `tools\gates\check-blocks.mjs:634-642` | 7 个跨功能方法映射 | 视 `shell:open` 暴露方法补登记，否则 manifest 报红 |

## 5. contracts 枚举风险核验（schema 落盘判定）

- 结论：**可以落盘**，已新增 `contracts\library-service.schema.json`。
- 核验证据：全仓 `src\` / `tools\` 检索 `readdirSync(contracts…)`、`contracts` glob、schema 文件计数断言，**零命中**；现有 7 个 schema 均按显式路径单独加载（`subtitle/contract.test.ts:19`、`media/python.test.ts:49`、`editor/python.test.ts:701`、`settings-contract.test.ts:604/646`、`editor/lib/harness.mjs:102`）；`check-blocks.mjs` 只读 `feature.schema.json` 运行时子集；无 `contracts/generated/` 目录与哈希门禁（R5 未启用计数）。
- 落盘后复跑 `test:blocks:scan`（0 违规）与 `test:ipc`（12/12、仍 30 通道），未变红。
- schema 经项目 Python（`视频工具箱\tools\python\python.exe`）`jsonschema.Draft202012Validator.check_schema` 元校验通过。

## 6. 门禁数字（本包实跑，日志在 `docs\round8\logs\`）

| 门禁 | 命令 | 结果 | 原始数字 |
|---|---|---|---|
| typecheck | `npm run typecheck` | exit 0 | node/web 两轮 tsc 无错 |
| build | `npm run build` | exit 0 | main 41 modules / preload 4 modules / renderer **152 modules** |
| home | `npm run test:home` | exit 0 | **4/4 pass**，fail 0；导航 **7** 项 |
| blocks:scan | `npm run test:blocks:scan` | exit 0 | **14 规则 0 违规**，violations 0 / files 0 |
| ipc | `npm run test:ipc` | exit 0 | **12/12 pass**，fail 0；业务通道 **30**（未变） |

- 按任务书要求，`test:editor:electron` 本包未跑（太慢）；其基线 13 项 PASS 见 r7 收官报告，A-0 未改 editor 域。
- 进程残留：electron / python / pythonw **0**；node 27 个为开工前既有进程（启动时间 9:22 / 12:26 / 14:55，早于本包门禁），本包 5 个门禁均为一次性 node 进程、跑完即退，未新增常驻 node。

## 7. 风险与遗留

1. **V-1/V-2/V-4 待裁决**（见 §2 与 ADR §9），A-1 开工前需确认。
2. `media_registry.py` 是监视/配对层，本包未迁；其 8 扩展名 `VIDEO_EXTS` 与页面 28 扩展名不同，A-1 不得误用。
3. TS 遗留 mock：`data/mock.ts` `LIB_ITEMS`/`THUMB_GRADIENTS`、`pages.css` `.lib-*` 旧样式，均无生产引用，列入 A-2 退役清单。
4. Qt 右键实现存在但 TS README 误记为「未实现」，A-2 更正文档。
5. 缩略图缓存目录位置（Python `data/thumb_cache` vs TS 数据目录）待 A-1 确认，不影响命名哈希等价性。

## 8. A-1 开工前需用户确认（汇总自 ADR §9）

1. `shell:open` 归属：新建 `shell` 功能（倾向）还是并入 `dialog`？
2. 时长探测硬超时阈值（建议 15s/文件）是否认可？
3. scan 阶段不确定态进度是否接受，还是 scan 不发进度事件、只发终态？
4. 缩略图缓存目录位置沿用 Python `THUMB_CACHE_DIR` 还是 TS 工程数据目录？
