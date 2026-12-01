# A-3 报告：视频库验收 + 拔插 + 全量回归

- 日期：2026-11-29
- 范围：Round8 A-3 做完即停，**不进 B-0**；在 A-1（Python 服务层）、A-2（TS 接真 + 页面重写 + mock 退役）复核通过的基础上，补契约测试、七页巡检、整目录拔插、三态截图与全量回归。
- 测试根：TS `D:\Agent Work\软件开发\视频工具箱-TypeScript`；Python 生产根 `D:\Agent Work\软件开发\视频工具箱`（冻结只读，本包零改动）。
- 上游：A-0 盘点/冻结、A-1 服务层、A-2 接线与退役；契约与裁决见 `library-adr.md`。

## 0. 回执摘要（按任务书口径）

| 项 | 结果 |
|---|---|
| 新增文件 | 5 个：契约测试、七页巡检检查器、拔插脚本、三态截图脚本、指纹工具（§1） |
| `test:library:contract` | **9/9 pass，0 fail**；**28 处 assert 调用**，9 组一致性断言（不只「长度等于 33」） |
| 全量回归 | **15 项门禁全部 exit 0，failed=0**（§4）；第一项即 `test:syntax` |
| 拔插三相位 | 导航 **7 / 6 / 7**；清单 **15 / 15** 文件，sha256/size **mismatch 0**；exit 0，red=0 |
| 三态截图 | 3 张 PNG，均 **2720×1800**；成功 119221 B / 空目录 152460 B / 不存在 155352 B（§5） |
| run-delta A/B | 学习库 + `calib_core/**` 共 **19 条指纹逐位一致**；KB sha `A432…AD6B7`，size 2224530，mtime_ns `1795924588063409900` 前后相同（§6） |
| Timeout 残留判定 | **测试侧看门狗定时器，非产品 sidecar 残留**；本轮 `residual.timeouts=0`，activeResources 无 Timeout（§7） |
| 系统残留 | electron / python / pythonw / ffmpeg / mpv 进程 **0** |
| 外部漂移 | `page.py` ` M`（11/27 07:48，Qt 并行开发）单列，不判红（§8） |

## 1. 新增 / 改动文件（路径 + 行数）

行数为当前实跑 `Get-Content` 计数。

### 1.1 本轮新建

| 文件 | 行数 | 说明 |
|---|---|---|
| `tools\library\contract.test.ts` | 160 | 三通道四方一致 + schema ↔ TS 类型对齐静态校验；9 用例 / 28 处 assert |
| `tools\library\electron-library-pages.js` | 257 | 七页巡检 + 拔插相位检查器：逐页激活、在场/文本/盒模型/计算样式断言、consoleErrors 收口、残留快照、`SUMMARY_JSON` |
| `tools\library\library-plug-test.mjs` | 333 | 整目录拔插：临时副本 + node_modules junction + try/finally；三相位 build+check；逐文件 sha256/size 清单比对；`RED:` 行 + 非零退出 |
| `tools\library\electron-library-shots.js` | 195 | 三态截图：隔离 Electron + `%TEMP%` 真视频夹具；成功 / 空目录 / 不存在三态 `capturePage().toPNG()` |
| `tools\library\kb-fingerprint.mjs` | 45 | run-delta 指纹工具：`write <out.json>` 快照、`compare <a> <b>` 逐字段比对（复用 harness `realKbAndCalibFingerprints` / `assertFingerprintsUnchanged`） |

### 1.2 本轮改动（A-2 既有脚本，仅加固/修时序，未改业务）

| 文件 | 行数 | 改动要点 |
|---|---|---|
| `tools\library\electron-library-smoke.js` | 329 | ① 挂载判定由固定 `sleep(300)` 改为轮询 `waitFor(present, 10s)`（注册表激活为异步，固定等待偶发误判未挂载）；② 看门狗补 `watchdog.unref?.()` hygiene |
| `package.json` | — | 新增 `test:library:shots` 脚本；`test:library:contract` / `test:library:plug` 为 A-2 已登记 |

## 2. 契约测试（`npm run test:library:contract`）

**结果：9/9 pass，0 fail，28 处 assert 调用。** 日志 `logs\a-3-library-contract.log`。

| # | 用例 | 断言要点 |
|---|---|---|
| 1 | `IPC_CHANNELS` 三常量映射到显式字面量 | `library:scan` / `library:thumbs` / `shell:open` 逐字相等，且三值均在 `IPC_CHANNELS` 取值集合内 |
| 2 | `IpcContract` 签名表三键齐全 | 源码静态核对三通道键与 `args/result` 类型签名（scan→`LibraryScanResult`、thumbs→`LibraryThumbsResult`、open→`LibraryOpenResult`） |
| 3 | 归属表唯一性 | `FEATURE_IPC_CHANNELS.library` = 前两通道、`shell` = 第三通道；每通道恰好一个归属；全表无重复归属 |
| 4 | preload 白名单 | `PRELOAD_INVOKE_CHANNELS.libraryScan/libraryThumbs/shellOpen` 映射到 `IPC_CHANNELS` 常量；三方法名均在册 |
| 5 | `IPC_CHANNEL_LIST` | 含三通道；业务通道总数 **33**；去重后仍 **33** |
| 6 | schema op consts ↔ ErrorEnvelope op enum | `library.scan` / `library.thumbs` / `shell.open` 与信封 op 枚举同集合 |
| 7 | 错误码枚举 ↔ `LibraryErrorCode` 联合 | schema 9 个 code 与 `types.ts` 联合成员**逐项一致，少一个或多一个都红**（`invalid-request, dir-not-found, tool-missing, scan-error, thumb-failed, engine-error, timeout, canceled, internal`） |
| 8 | 点分 op ↔ 冒号通道一一对应 | 三个 op 去点换冒号后均落在三通道集合内 |
| 9 | schema 必需字段 ↔ TS 接口对齐 | `VideoItem` / `ThumbItem` 必需字段在 TS 接口中齐全；`ThumbItem.additionalProperties=false`（TS 适配层附加 `dataUrl` 不回流信封） |

## 3. 七页巡检（`electron-library-pages.js`）

隔离 Electron + 临时 userData + 假 CLI（status/settings/info），逐个激活 7 个导航页。日志 `logs\a-3-library-pages.log`，**exit 0，consoleErrors=[]**。

| 页面 | id | textLength | 盒模型 W×H | 背景计算样式 | 字体 |
|---|---|---|---|---|---|
| 首页 | home | 1139 | 956×689 | `rgb(23,24,27)` | 非空 |
| 视频处理 | download | 721 | 956×689 | `rgb(23,24,27)` | 非空 |
| 视频库 | library | 102 | 956×689 | `rgb(23,24,27)` | 非空 |
| 字幕处理 | subtitle | 1588 | 956×689 | `rgb(23,24,27)` | 非空 |
| 字幕编辑 | edit | 640 | 956×689 | `rgba(0,0,0,0)`（既有透明底色设计，见 §9 偏差 1） | 非空 |
| 流水线 | pipeline | 552 | 956×689 | `rgb(23,24,27)` | 非空 |
| 设置 | settings | 3783 | 956×689 | `rgb(23,24,27)` | 非空 |

- 导航顺序：`首页 / 视频处理 / 视频库 / 字幕处理 / 字幕编辑 / 流水线 / 设置`，共 **7**；`#page-library` 在场。
- 逐页断言：节点在场、`textLength ≥ 20`、`offsetWidth/Height > 0`、计算字体非空；除 edit 外背景非透明。
- 证据口径：退役 `.lib-*` / `.lb-*` 与 `CapabilityBanner` 未带坏其余六页；`pages.css` 内 `.lib-` / `.lb-` grep **0 命中**；`features/library` 内退役占位名 grep **0 命中**。

## 4. 全量回归（15 项，逐项留 `logs\a-3-*.log`）

执行顺序第一项即 `test:syntax`；任一非零即标红，不改判据。汇总 `logs\a-3-gate-summary.json`。

| # | 门禁 | 命令 | exit | 关键数字 | 日志 |
|---|---|---|---|---|---|
| 1 | 语法 | `test:syntax` | **0** | **40** 脚本（.js/.mjs），失败 **0** | `a-3-syntax.log` |
| 2 | 类型 | `typecheck` | **0** | node + web 均无错 | `a-3-typecheck.log` |
| 3 | 构建 | `build` | **0** | main **44** / preload **4** / renderer **151** modules | `a-3-build.log` |
| 4 | home | `test:home` | **0** | **4/4**，导航 7 | `a-3-home.log` |
| 5 | blocks | `test:blocks:scan` | **0** | **14** 规则，violations **0**，files 0 | `a-3-blocks.log` |
| 6 | ipc | `test:ipc` | **0** | **12/12**，业务通道 **33** | `a-3-ipc.log` |
| 7 | subtitle contract | `test:subtitle:contract` | **0** | **7/7**，业务通道 **33** | `a-3-subtitle-contract.log` |
| 8 | library python | `test:library:python` | **0** | **10/10** | `a-3-library-python.log` |
| 9 | library contract | `test:library:contract` | **0** | **9/9**，28 处 assert（§2） | `a-3-library-contract.log` |
| 10 | library smoke | `test:library:smoke` | **0** | 9 checks pass；cardCount **2**；naturalWidths **[260,260]**；consoleErrors **0** | `a-3-library-smoke.log` |
| 11 | library plug | `test:library:plug` | **0** | nav **7/6/7**；清单 15/15，mismatch **0**（§4.1） | `a-3-library-plug.log` |
| 12 | editor unit | `test:editor:unit` | **0** | **53/53** | `a-3-editor-unit.log` |
| 13 | editor python | `test:editor:python` | **0** | **31/31** | `a-3-editor-python.log` |
| 14 | editor electron | `test:editor:electron` | **0** | red=0；`10-residual` pass，timeouts **0**；consoleErrors real/passive/live **0**；perf avgFps **141.15** | `a-3-editor-electron.log` |
| 15 | transparent | `test:transparent` | **0** | `problems: []`，consoleErrors **0** | `a-3-transparent.log` |

**回归结论：total=15，failed=0。**

### 4.1 拔插明细（`tools\library\library-plug-test.mjs`）

临时副本落 `%TEMP%\vt-lib-plug-*`（手工递归拷贝，绕开本机关联 `fs.cpSync` 0xC0000005；`node_modules` junction 指回真实工程），**不动真实工程**；`finally` 无条件恢复。证据 `logs\a-3-library-plug-evidence.json`。

| 相位 | 导航数 | `#page-library` | 构建 modules | consoleErrors |
|---|---|---|---|---|
| 基线（在位） | **7** | 在场，非空 | 199 | [] |
| 移出 `features/library` | **6** | 不存在 | 187 | [] |
| 移回 | **7** | 在场，非空 | 199 | [] |

- 移出后导航：`首页 / 视频处理 / 字幕处理 / 字幕编辑 / 流水线 / 设置`；其余 6 页在场、文本非空、盒模型未塌陷。
- 清单比对：移出前 **15** 个文件、移回后 **15** 个文件，逐文件 sha256 + size 比对，**mismatch 0**。
- 副本体积 5,772,643 B；失败时打 `RED: <id> <原因>` 并非零退出；本轮 `PASS red=0 exit=0`。

## 5. 三态截图（`docs\round8\spike-shots\`）

隔离 Electron，夹具为 ffmpeg lavfi 真视频（`color=blue:s=320x180:d=1.5`，无音轨）；sidecar `logs\a-3-library-shots-sidecar.json`，日志 `a-3-library-shots.log`，exit 0，consoleErrors=[]，problems=[]。

| 状态 | 文件 | 像素尺寸 | 字节数 | 画面证据 |
|---|---|---|---|---|
| 成功 | `a-3-library-success.png` | 2720×1800 | **119221** | 2 张卡片 `clip-a.mp4` / `clip-b.mp4`，真实蓝帧缩略图，时长 00:02，「共 2 个视频 · 5.19 KB」 |
| 空目录 | `a-3-library-empty.png` | 2720×1800 | **152460** | 「该文件夹下没有找到视频文件」+ 重新扫描按钮 |
| 不存在 | `a-3-library-missing.png` | 2720×1800 | **155352** | 「文件夹不存在」横幅 + 空态「视频库文件夹不存在，请先选择一个有效文件夹。」 |

## 6. 学习库 / calib_core run-delta 紧包裹（A/B）

回归前记 A、回归后记 B，复用 harness 指纹（sha256 大写 + size + mtime_ns），`compare` 逐字段一致才通过。快照：`logs\a-3-kb-fingerprint-A.json` / `a-3-kb-fingerprint-B.json`。

| 对象 | A sha256 | B sha256 | size | mtime_ns | 结论 |
|---|---|---|---|---|---|
| `subtitle_learned_kb.json` | `A432369449D4957F454DD381D71ADAFEE376F756A2E067A071162E06FE7AD6B7` | 同左 | 2224530 | 1795924588063409900 | **逐位一致** |
| `calib_core/**`（18 个 `.py`） | 18 条 | 18 条 | 同左 | 同左 | **逐位一致** |

- 合计 **19** 条指纹，`fingerprint compare OK: 19 entries 逐位一致`，exit 0。
- 全程隔离 env：`VT_DATA_ROOT` / `VT_SYNC_KB` 指向临时目录，`VT_NO_SYNC=1`、`VT_NO_CALIB_SYNC=1`；不联网，KB 零写入。

## 7. 残留与 Timeout 判定（A-2 带入待澄清项，本轮判清）

### 7.1 A-2 现象

A-2 smoke sidecar 的 `residual-process` detail 里 `activeResources` 出现 **1 个 `Timeout`**，而顶层 `residual.timeouts=0`。

### 7.2 核查与判定

**结论：该 `Timeout` 是 smoke 脚本自身的看门狗定时器（测试侧），不是产品 library-python sidecar 留下的定时器；非真问题。**

依据：

1. **产品侧定时器全部收口且 `unref`**：`src\main\services\python-cli.ts` 的 `graceTimer` / `idleTimer` / `hardTimer` 均 `.unref?.()`，settle 时 `clearTimers()` 统一清除；L264 完成回调延时也 `unref`。`library-python.ts` 不自建任何定时器。
2. **看门狗归属测试脚本**：smoke 的 `setTimeout(..., 150_000)` 是测试硬截止；A-2 残留在快照时刻仍武装，`finish()` 内 `clearTimeout(watchdog)` 先于 `residualSnapshot()` 执行，故顶层 `timeouts` 计数为 0 而快照明细仍可能见一条 Timeout。
3. **本轮加固与复测**：已补 `watchdog.unref?.()`；本轮 smoke 最终快照 `activeResources: ["PipeWrap","PipeWrap"]`，**`timeouts: 0`，无 Timeout**；七页巡检与拔插三相位快照同样 `timeouts: 0`。

### 7.3 其余活动资源口径

- `PipeWrap` / `ProcessWrap`：已退出子进程的 stdio 管道句柄，待 GC 回收；`pythonLikeProcs: []` 证实无存活 python / ffmpeg 进程。editor-electron 基线同口径（`PipeWrap×5` + `ProcessWrap×1`，timeouts 0，检查器 `10-residual` pass）。
- 系统级复核（`Get-Process`）：electron / python / pythonw / ffmpeg / mpv 残留 **0**。

## 8. 外部漂移单列（不判红）

- `D:\Agent Work\软件开发\视频工具箱\src\features\library\page.py`：既存 ` M`（3.3.1→3.3.2、`show_header=False`），mtime **2026-11-27 07:48:32**，size 15355 B，属 Qt 侧并行开发的外部改动。A-3 未触碰 Python 生产根该文件，单列不判红。
- `src\renderer\src\features\edit\` 本轮零改动（最新源文件 mtime 均早于本轮会话开始）。

## 9. 偏差与风险

1. **edit 页背景透明属既有设计**：字幕编辑页容器底色为 `rgba(0,0,0,0)`，巡检器对 edit 豁免「背景非透明」断言，其余六页仍要求非透明；透明色在证据表中如实记录，未判塌陷。
2. **冒烟挂载时序修复**：注册表页面激活为异步，固定 300ms 等待偶发误判「未挂载」；已改为 10s 轮询 `waitFor(present)`，语义不变。
3. **`scan-error` / 坏文件 UI 分支**（A-2 遗留）：渲染层与 `tool-missing` 共用同一 `failed` 装配分支，未在冒烟单独造 scan-error 夹具；服务层负例由 A-1 Python 测试覆盖。
4. **缩略图缓存损坏不自动刷新**（A-2 遗留）：缓存命中仅存在性判定，坏图重抽列后续增强。
5. **大样本懒加载未压测**：分批 10 条 + 哨兵翻页仅在 2 条夹具上验证。
6. `PipeWrap` / `ProcessWrap` 句柄在进程退出前可能短暂挂在 `activeResources`，但无存活子进程；如需绝对干净可在 Electron 退出前显式等待句柄回收，列后续 hygiene。

## 10. A 小结

- **A-0**：视频库接真前只读盘点 + 冻结决策 + 契约草案，零业务代码改动，5 项门禁全绿，schema 落盘未触发计数变红。
- **A-1**：无 Qt Python `library.scan` / `library.thumbs` 服务层落地，Python 测试 10/10；TS 侧不接线，业务通道仍 30、导航 7。
- **A-2**：三通道接真到 Electron 主进程与渲染层，页面重写为真扫描六态状态机，preview / mock / legacy 样式退役；业务通道 **30 → 33**，导航仍 **7**，冒烟全绿。
- **A-3**：补契约一致性测试（9 用例 / 28 assert）、七页巡检、整目录拔插 **7/6/7** + 哈希零失配、三态截图、15 项全量回归全绿，KB 与 calib_core 零写入，系统残留 0。

**通道新总数：33**（窗口控制 4 通道为契约外平面，不计入 33）。

**退役清单汇总（A-2 落地，A-3 复核 grep 仍 0 命中）**：

1. `data\preview.ts` 整文件删除（91 行），空 `data\` 目录移除；
2. `components\CapabilityBanner.tsx` 整文件删除（42 行）；
3. `mock.ts` `LIB_ITEMS`（12 行，10 条三元组）；
4. `mock.ts` `THUMB_GRADIENTS`（6 行，10 组渐变）；
5. `pages.css` legacy 类 `.lib-grid / .lib-card / .lib-thumb / .lib-name / .lib-meta` 5 个规则块；
6. `config.ts` preview 回落 / `previewData` 默认 / `previewNotice` 文案；
7. `page.tsx` `previewMode` 预览态分支与 `CapabilityBanner` 渲染；
8. `index.ts` preview 再导出；
9. `api.ts` 占位通道 `library:thumbnails / library:pickFolder / library:openFolder` 与 `LIBRARY_REQUIRED_CHANNELS / LIBRARY_REUSED_CHANNELS` 登记；
10. `library.css` banner / caps 旧私有类；
11. README 错误表述更正（右键资源管理器定位并选中）。

`ACCENTS / BG_PAGES / PIPE_LOGS / CODE_CURL / CODE_PYTHON / PIPELINE_JOBS` 等非视频库 mock 条目未删，仍被 settings / PipelinePage 消费。
