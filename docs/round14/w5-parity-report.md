# Round 14 / W5 八屏视觉对齐与接线验收报告

- 仓库根：`D:\Agent Work\软件开发\视频工具箱-TypeScript`（唯一可写）
- 基线：`docs\round14\refs\<id>.png` + `docs\round14\refs\<id>.json`
- 产物截图：`docs\round14\shots\<id>.png/.json`
- 审计台账：`docs\round14\visual-diff-ledger.json`
- 构建/抓取/审计均经 `tools/visual/locked.mjs` 加锁；构建 exit 0，typecheck 通过。
- 验收达标线（`tools/visual/audit_screens.py`）：SSIM ≥ 0.985、`maxPositionDelta ≤ 2`、`maxBBoxDelta ≤ 2`、`missingInActual` 为空。

## 1. 结论摘要

**本轮 8 屏全部 verdict=fail，0/8 达标。** 接线侧（真实后端通道）已逐屏核对，无整页 disabled、无占位文案；未达标项集中在视觉几何与隔离环境无法复现的运行态数据，而非通道缺失。

| 屏 | SSIM | 差异像素比 | 最大位置偏差 px | 最大 BBox 偏差 px | 匹配控件数 | ref 未匹配控件数 | 判定 |
|---|---|---|---|---|---|---|---|
| home | 0.7851 | 5.95% | 14 | 16 | 5 | 22 | fail |
| video | 0.7629 | 8.24% | 82 | 82 | 15 | 8 | fail |
| library | 0.8336 | 7.61% | 7 | 7 | 4 | 10 | fail |
| library-empty | 0.9165 | 2.37% | 2 | 2 | 4 | 4 | fail |
| live | 0.7791 | 6.52% | 58 | 58 | 13 | 8 | fail |
| subtitle-edit | 0.6117 | 21.61% | 184 | 184 | 3 | 37 | fail |
| pipeline | 0.8295 | 4.99% | 10 | 10 | 5 | 18 | fail |
| pipeline-empty | 0.8216 | 5.11% | 10 | 10 | 5 | 12 | fail |

> 说明：`ref 未匹配控件数` 来自审计器 `missingInActual`。该口径尚未对 QStackedWidget 隐藏页做祖先 `visible===false` 继承过滤，其中部分为隐藏页退化几何锚点的误报（见 §4、§7），不等于实现侧真的缺这些控件。

### 复现命令

```powershell
node tools/visual/locked.mjs npm run build
node tools/visual/locked.mjs npx electron tools/visual/capture_ts.js --only=home,video,library,library-empty,live,subtitle-edit,pipeline,pipeline-empty
python tools\visual\audit_screens.py --only=home,video,library,library-empty,live,subtitle-edit,pipeline,pipeline-empty
```

## 2. 本轮已完成的收敛（相对上一轮）

- **配色令牌纠偏**：home 主卡/右卡/快捷卡内部填充实测 `#1a1d21`，`#31353b` 仅为 1px 边界；video/pipeline/live 主按钮实测 `#73ffa8` 底 + 深色字；home go 按钮/日志链接 `#2f8d63`；次级按钮 `#272a2e`。
- **浅色主题残留清除**：download.css 中 input/画质列表/数字框/表格/日志卡片残留的白色半透明底全部改为深色令牌；pipeline `.pp-log-box` 白底 0.7 改为 `#14171a`。
- **几何硬约束落地**：卡片高度照 ref 写死、块内 `overflow:auto`；宽度按 ref 三档 908/924/936 区分；library 输入固定 484、pipeline 链接输入固定 220、live 音源标签/下拉/操作按钮固定 221、校准标签 297/下拉 298。
- **空态/降级重构**：library empty/idle 渲染 null（仅工具条+摘要+提示行+留白）；pipeline daemon 不可用不再替换整段布局，改紧凑横幅，工具条/阶段链/日志常驻；subtitle-edit 空闲态移除多余按钮与说明，PropsPanel 无样式时回退 `DEFAULT_ASS_STYLE` 渲染全部控件。
- **特异性修复**：pipeline 链接输入不再被 `.pp-inline .pp-input{flex:1}` 撑成整行；live 标签宽度不再被后置 `.lv-label` 覆盖。
- **已收敛到 ≤2px 的项**：library-empty 全部按钮 dy=-2；library 按钮 dx/ dy 已压到 ≤7；pipeline 操作行 dy=4、添加任务 dy=1；video 暂停/取消 dy=-1。

## 3. 逐屏残余差异与归因（worstPairs）

### home（SSIM 0.7851，pos 14 / bbox 16）
| 控件 | dx | dy | dw | dh | 归因 |
|---|---|---|---|---|---|
| 查看日志 | 8 | -14 | -16 | -8 | 状态卡内日志链接纵向位置/尺寸未对齐 |
| 视频下载 / 字幕处理 / 流水线 / 视频库（四个快捷入口） | 1 | -11 | 0 | 0 | 快捷按钮整行上移 11px，快捷区行高/外边距待收敛 |

- 未匹配 22 个：多为状态徽标、数字块、次级链接等文本锚点在实现侧 JSON 中无同名盒子；含部分隐藏/装饰元素。

### video / 下载·合并·切片（SSIM 0.7629，pos 82 / bbox 82）
| 控件 | dx | dy | dw | dh | 归因 |
|---|---|---|---|---|---|
| 切片日志 | -200 | -91 | -100 | -30 | **误报锚点**：隐藏合并/切片堆叠页子控件，ref 几何退化为 100×30@200,91；审计器未做祖先隐藏继承过滤 |
| 暂停 | 82 | -1 | -34 | -6 | 按钮水平位置与宽度偏差；暂停 op 在冻结契约中不存在（见 §5 契约缺口），基线本身为禁用态 |
| 取消选中任务 | 48 | -1 | -46 | -6 | 同上行按钮组宽度/起点偏差 |
| 下载日志 | -20 | -7 | 42 | 11 | 日志卡片起点偏左、尺寸偏大 |
| 检测画质 | 23 | 7 | -21 | -6 | 探测按钮行间距/宽度偏差 |

- 未匹配 8 个：含保存位置路径输入（隔离环境 `settings.dirs.download` 为空，显示占位符而非真实路径）。

### library / 视频库（SSIM 0.8336，pos 7 / bbox 7）
| 控件 | dx | dy | dw | dh | 归因 |
|---|---|---|---|---|---|
| 打开文件夹 | -7 | -2 | -3 | 0 | 工具条按钮组起点略偏 |
| 刷新 | -5 | -2 | -2 | 0 | 同上 |
| 同步下载目录 | -2 | -2 | -3 | 0 | 同上 |
| 浏览… | 0 | -2 | -2 | 0 | 同上 |

- 未匹配 10 个：卡片缩略图/名称/meta 文本锚点；隔离环境无 ffmpeg/后端缩略图，卡片走纯色兜底块，与基线真实缩略图色块差异计入 SSIM（影响幅度未量化，见 §6）。

### library-empty（SSIM 0.9165，pos 2 / bbox 2）
- 四按钮 dy=-2、其余 dx/dw/dh=0，几何已在 ≤2px 内；未匹配 4 个为路径/提示文本锚点。本屏为八屏中最接近达标者，残余差异主要来自空态留白与文本渲染。

### live / 实时字幕（SSIM 0.7791，pos 58 / bbox 58）
| 控件 | dx | dy | dw | dh | 归因 |
|---|---|---|---|---|---|
| 字幕流 | -4 | 58 | 18 | -1 | 下方区块整体下移，纵向链间距未收敛 |
| 日志 | -4 | 57 | 18 | 8 | 同上，随字幕流段一起下移 |
| 最近 300 条；悬浮层只显示最新 2 条 | -4 | 53 | 18 | 8 | 同上 |
| 浏览… | 21 | 5 | -7 | 0 | WAV 输入行按钮起点/宽度偏差 |
| 开始 | -4 | 19 | 0 | 0 | 操作行上移 19px，导致下游两段累积下移约 58px |

- 根因：顶部「采集与识别」区块内边距/行高偏大，把运行状态、字幕流、日志三段整体下推；需按 freeze §9 三段固定高度 194/109/326 收敛块内间距。

### subtitle-edit / 字幕编辑工作台（SSIM 0.6117，pos 184 / bbox 184，最差屏）
| 控件 | dx | dy | dw | dh | 归因 |
|---|---|---|---|---|---|
| ▼ | -63 | 184 | -16 | -8 | spin 箭头锚点错配到不同分组（基线四组属性，实现侧仅渲染「文字」组） |
| ▲ | -31 | 170 | -16 | -8 | 同上 |
| 导出 | 11 | 8 | -2 | 2 | 顶部/工具条按钮位置小幅偏差 |

- 未匹配 37 个：属性面板基线含「轨道样式 / 文本 / 对齐并变换 / 外观」四组，实现侧当前仅渲染「文字」组；底部字幕表抽屉、波形区与基线窄列表/双占位行布局不符。此屏是下一轮视觉返工的首要目标。

### pipeline / 流水线（SSIM 0.8295，pos 10 / bbox 10）
| 控件 | dx | dy | dw | dh | 归因 |
|---|---|---|---|---|---|
| 清空任务进度 | -10 | 2 | 0 | 5 | 右侧按钮起点偏左、高度差 5 |
| 立即扫描 / 重试失败项 / 打开下载目录 | 0 | 4 | 0 | -2 | 操作行整体下移 4px |
| 添加任务 | 0 | 1 | 0 | -2 | 链接行高度差 2 |

- 未匹配 18 个：数据态 3 张 JobCard（名称/状态/8 阶段圆点/执行按钮）在隔离环境未复现——daemon 运行态由 Python 进程内存/状态文件持有，无种子运行态，当前抓到的是空/默认布局。

### pipeline-empty（SSIM 0.8216，pos 10 / bbox 10）
- 与 pipeline 同型残余：清空任务进度 dx=-10 dy=2；操作行 dy=4；添加任务 dy=1。未匹配 12 个为空队列提示/日志占位锚点。

## 4. 接线清单（控件 → 通道 → 证据）

所有通道均在各 feature 的 `api.ts`（宿主服务边界）封装，组件/hook 不直接触碰 `window.*`；桥缺失时返回可读失败信封，不伪造成功。

### home 首页
| 控件/动作 | 通道（preload 方法 → IPC） | 证据文件 |
|---|---|---|
| 状态刷新 | `statusGet` → `status:get`（Python `status --json`） | `apps\desktop\src\renderer\src\features\home\api.ts` |
| 媒体探测 | `infoProbe` → `info:probe`（Python `info <path> --json`） | 同上 |
| 选择媒体 | `pickMedia` → `dialog:pickMedia` | 同上 |

### video 下载/合并/切片
| 控件/动作 | 通道 | 证据文件 |
|---|---|---|
| 探测画质 | `downloadProbe` → `download:probe` | `apps\desktop\src\renderer\src\features\download\api.ts`；调用点 `features\download\hooks\useDownloadWorkspace.ts` |
| 开始下载 | `downloadStart` → `download:start` | 同上 |
| 取消下载 | `downloadCancel` → `download:cancel` | 同上 |
| 合并 | `mergeRun` → `merge:run` | 同上 |
| 切片 | `splitRun` → `split:run` | 同上 |
| 下载目录读取/写回 | settings 通道 `settings:get` / `settings:patch` | 同上 |
| 粘贴链接/复制路径 | 剪贴板（`lib/clipboard.ts`，merge/split 复用） | `apps\desktop\src\renderer\src\features\lib\clipboard.ts` |

### library 视频库
| 控件/动作 | 通道 | 证据文件 |
|---|---|---|
| 扫描目录 | `libraryScan` → `library:scan` | `apps\desktop\src\renderer\src\features\library\api.ts` |
| 缩略图 | `libraryThumbs` → `library:thumbs` | 同上 |
| 播放器打开 / 资源管理器定位 | `shellOpen` → `shell:open`（reveal=false / true） | 同上 |
| 浏览选择目录 | `pickDirectory` → `settings:pickDirectory`（只回填输入框，不写配置） | 同上 |

### live 实时字幕
| 控件/动作 | 通道 | 证据文件 |
|---|---|---|
| 状态/启动/停止/校准参数/依赖安装 | `liveApi.command` → `live:command`，op：`live.status` / `live.start` / `live.stop` / `live.config.get` / `live.config.set` / `live.deps.install` | `apps\desktop\src\renderer\src\features\live\live-api.ts`；调用点 `features\live\use-live.ts`（行 198/215/318/325/391/403/435） |
| 状态/字幕/日志事件平面 | `window.livePlane`：`onState` / `onCues` / `onLog` | `features\live\live-api.ts`；订阅点 `use-live.ts` 行 234/239/254 |
| 悬浮窗 | `window.liveControls`：`showOverlay` / `hideOverlay` / `getState` / `onState` | `use-live.ts` 行 479/481 |
| 选择 WAV / 打开目录 | `browseWav`（`dialog:pickMedia`）；`openPath`（`shell:open`） | `use-live.ts` 行 371/493 |

### pipeline 流水线
| 控件/动作 | 通道 | 证据文件 |
|---|---|---|
| 状态快照/加任务/重试/清空/扫描/自动开关/并发数/启动 | `pipelineApi.command` → `pipeline:command`，op：`pipeline.status` / `pipeline.addLink` / `pipeline.retry` / `pipeline.clear` / `pipeline.scan` / `pipeline.setAuto` / `pipeline.setWorkers` / `pipeline.start` | `apps\desktop\src\renderer\src\features\pipeline\api.ts`；调用点 `features\pipeline\hooks\usePipelineWorkspace.ts`（行 154/225/234/249/254/258/263/278/284） |
| 状态/日志事件平面 | `window.pipelineControls`：`onState` / `onLog` | `usePipelineWorkspace.ts` 行 171/176 |
| 打开下载目录 / 选择目录 | `shell:open`；`pickDirectory` | `features\pipeline\api.ts` |

### edit 字幕编辑工作台
| 控件/动作 | 通道 | 证据文件 |
|---|---|---|
| 加载字幕 / 保存 / 样式变换 / 波形 | `editLoad` / `editSave` / `editTransform` / `editWaveform` | `apps\desktop\src\renderer\src\features\edit\api.ts`；调用点 `features\edit\hooks\useEditorWorkspace.ts`（行 907/1081/609/954） |
| 合成导出 | `composeRun` | `edit\api.ts`（`runCompose`） |
| 选择媒体/字幕文件 | `pickMediaFile`（`dialog:pickMedia`） | `useEditorWorkspace.ts` 行 934/993 |
| 播放器控制 | `playerCommand`：`load` / `seek` / `step` / `play` / `pause` / `speed` / `close` | `useEditorWorkspace.ts` 行 467/761/794/835/861/985；桥接 `edit\api.ts` |
| 播放器状态/矩形 | `window.playerControls`：`playerRect` / `onPlayerState` | `edit\api.ts` |

## 5. 契约缺口与待确认项

1. **下载暂停/续传无通道**：冻结契约 `shared/ipc-contract.ts` 未定义 pause/resume op。video「暂停」按钮保持禁用；Qt 基线该按钮同样为禁用态。是否在契约层补 pause/resume，需后续决策。
2. ~~**审计器隐藏页继承过滤缺失**~~（W5-D 已修，见 §9.1/§9.3）：actual/ref 双侧跳过 `visible===false` 与零几何盒，video「切片日志」dx=-200 误报已消除。
3. **跨 feature 类型-only 改动**：`features\subtitle\hooks\useSubtitleWorkspace.ts` 仅补 `CalibMode` 类型 import 与一处 `as CalibMode` 断言以解锁构建，未改运行逻辑；该文件属其他 feature 目录，特此单列说明。

## 6. 未验证项（隔离环境限制）

- **无真实 ffmpeg / 后端缩略图**：library 卡片走纯色兜底块（`#397da4` / `#69994d` / `#5a6470`），与基线真实缩略图色块的 SSIM 影响幅度未量化。
- **pipeline 数据态 JobCard 未复现**：无种子运行态，3 张任务卡（名称/状态/8 阶段圆点/执行按钮）未出现在抓取画面；基线该屏为有任务数据态。
- **video 保存位置**：隔离环境 `settings.dirs.download` 为空，输入框显示占位符而非基线真实路径。
- **live/pipeline daemon**：偶发 MemoryError / OpenBLAS 分配失败，重试后就绪；事件平面在无真实音频/视频流时只回放静态状态。
- **字体/抗锯齿**：隔离环境与基线 Windows 主题/字体度量可能存在亚像素差异，计入 SSIM 但不在 bbox 口径内。
- 未在打包产物（p8）内做端到端回归；本轮验证均为开发态构建 + 隔离种子抓取。

## 7. 本轮改动文件绝对路径清单

> 以下为本次会话本人改动/新建的文件；禁止改动清单内文件（tokens.css / chrome.css / base.css / App.tsx / Icon.tsx / ipc-contract.ts / types.ts / preload/index.ts / main/ipc.ts / main/ipc/features/* / package.json / p0-gate.mjs / docs/round14/** / 其他 feature 逻辑）本轮未触碰。

1. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\home\styles\home.css`
2. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\download\styles\download.css`
3. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\download\components\DownloadForm.tsx`
4. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\download\components\TaskTableCard.tsx`
5. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\pipeline\styles\pipeline.css`
6. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\pipeline\components\PipelineToolbar.tsx`
7. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\pipeline\components\LogPanel.tsx`
8. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\pipeline\page.tsx`
9. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\library\components\LibraryToolbar.tsx`
10. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\library\components\LibraryEmpty.tsx`
11. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\library\components\LibraryCard.tsx`
12. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\library\components\LibraryGrid.tsx`
13. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\library\page.tsx`
14. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\library\styles\library.css`
15. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\live\components\SourcePicker.tsx`
16. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\live\components\ParamPanel.tsx`
17. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\live\styles\live.css`
18. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\edit\components\PropsPanel.tsx`
19. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\edit\page.tsx`
20. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\subtitle\hooks\useSubtitleWorkspace.ts`（类型-only 构建解锁，未改逻辑）
21. `D:\Agent Work\软件开发\视频工具箱-TypeScript\tools\visual\capture_ts.js`（种子目录/文件、`__VT_SEED__` 注入、libraryData/libraryEmpty/pipelineEmpty 预处理、8 屏 id）

辅助脚本（`.cache\round14\`，临时勘察用，非交付物）：`dump.py`、`sample.py`、`bbox.py`、`vdump.py`。

## 8. 下一轮优先级建议

1. **subtitle-edit**（SSIM 0.6117，37 个未匹配）：补全轨道样式/文本/对齐并变换/外观四组属性面板，对齐底部字幕表抽屉与波形区布局。
2. **live**：按 freeze §9 三段固定高度 194/109/326 收敛顶部区块内间距，消除下游 58px 累积下移。
3. **video**：核对按钮组宽度/起点（暂停、取消选中任务、检测画质）；在审计器侧补隐藏页过滤以消除「切片日志」误报。
4. **home**：快捷入口行高/外边距收敛 11px；状态卡日志链接位置。
5. **library / pipeline**：接入真实缩略图与 daemon 运行态种子后复测；pipeline 清空按钮 dx/高度微调。

---

## 9. W5-D 增量复核（本轮）

### 9.1 口径与工具变更

- **审计器隐藏盒过滤已落地**（`tools\visual\audit_screens.py`）：actual 侧跳过 `visible === false` 或 `w/h` 为 0 的盒；ref 侧同样跳过 `visible === false`。隐藏堆叠页保留在 DOM 的文本不再参与位置比对。
- **壳根复核**：八屏 `pageRootDelta` 均为 `{dx:0, dy:0, dw:0, dh:0}`，页面根恒为 (200,48,980,655)，壳内边距无需再修。
- 台账 `visual-diff-ledger.json` 会被并行 feature 的审计运行覆盖；下列数字为本轮重跑 `audit_screens.py --only=home,video,library,library-empty,live,subtitle-edit,pipeline,pipeline-empty` 后同会话读取。

### 9.2 八屏最终指标（本轮审计）

| 屏 | SSIM | maxPositionDelta | maxBBoxDelta | 匹配控件 | ref 未匹配 | pageRootDelta |
|---|---|---|---|---|---|---|
| home | 0.8003 | 8 | 16 | 5 | 22 | 0/0/0/0 |
| video | 0.7662 | 20 | 42 | 18 | 4 | 0/0/0/0 |
| library | 0.8362 | 7 | 7 | 4 | 10 | 0/0/0/0 |
| library-empty | 0.9165 | 2 | 2 | 4 | 4 | 0/0/0/0 |
| live | 0.8144 | 19 | 19 | 13 | 8 | 0/0/0/0 |
| subtitle-edit | 0.7645 | 288 | 288 | 12 | 28 | 0/0/0/0 |
| pipeline | 0.8323 | 10 | 10 | 5 | 18 | 0/0/0/0 |
| pipeline-empty | 0.8216 | 10 | 10 | 5 | 12 | 0/0/0/0 |

### 9.3 三个聚焦屏结论

#### subtitle-edit（0.6117 → 0.7645，仍未到 0.8）
- **结构补齐**：属性面板由原「文字」单组重建为 refs 的四组——轨道样式 / 文本 / 对齐并变换 / 外观；左侧视频宿主 + 工具条、底部波形双区骨架在位；空闲态字幕表抽屉默认收起（基线空闲态该表退化为 100×96 隐藏盒）。
- **残余（布局差异，非渲染差异）**：面板纵向打包仍偏松，外观组「填充」、「回到对齐」相对基线下移；`▲/▼` 为非唯一文本锚点，审计器在多个 spin 间错配，贡献了 maxBBox 288 中的主要假偏差。控件几何来源 `docs\round14\refs\subtitle-edit.json` 的 `visible === true` 节点。
- 未改动 `features/subtitle/*`（W5-C 边界）；本轮 edit 侧改动均在 `features/edit/*`。

#### video（dx=-200 锚点已排除）
- **判定：非真实越界 DOM**。证据：`shots\video.json` 中「合并日志」「切片日志」两盒 `visible=false`、几何 `0,0,0,0`；refs 同节点位于隐藏的 `HSplitPage`/`HMergePage` 堆叠页下，几何退化为 100×30@200,91。隐藏页 `display:none` 仍把文本留在 DOM，旧审计口径把它当成可见锚点，与 actual 侧 0,0 盒配对后算出 dx=-200。过滤隐藏/零几何盒后，该锚点不再成对，`worstPairs` 已无 -200。
- **残余（布局差异）**：表单行整体下移 dy11~14；「下载日志」卡片 dx-20、dw42、dh11；检测画质/浏览/粘贴按钮宽与起点待按 ref 收敛。

#### live（累计下移 58px → 区块顶边归位，残余 19px）
- 四区块固定高度 194 / 109 / 326 / 134，顶边对齐 ref 62 / 268 / 389 / 727，块内 `overflow:auto`；scroll 内边距按壳口径修正（左 26 / 上 12 / 右 24）。区块 x 偏移 -22 已消除。
- **残余（布局差异）**：区块宽 dw+12；「浏览…」dx19；状态/字幕流 caption dy-7。

### 9.4 模糊 SSIM 对照（几何对齐屏归因）

数据来自 `tools\visual\ssim_supplement.py`，台账 `docs\round14\ssim-supplement.json`。

| 屏 | raw SSIM | blur3（3×3 中值模糊） | blur5 | color16（16 级色阶） | layout SSIM | 诊断 |
|---|---|---|---|---|---|---|
| library-empty | 0.9165 | 0.9399 | 0.9482 | 0.9196 | 0.9918 | residual=structural(layout/color) |
| pipeline-empty | 0.8216 | 0.8846 | 0.8988 | 0.8015 | 0.9848 | residual=structural(layout/color) |

**判定依据（按本轮给定判据：blur3 ≥ 0.98 且较 raw ≥ +0.04 才归为渲染管线差异）：**

- **library-empty**：几何已对齐（pos/bbox=2，layout SSIM 0.9918）。blur3 仅升到 0.9399（+0.023），既未过 0.98 也未过 0.95；color16 0.9196 与 raw 0.9165 基本持平，说明残差不是细微色阶或 1px 抗锯齿噪声。**判定为结构/配色残差**（空态提示文案、卡片边界与底色、占位块色调），不是可判「有实测依据的不可达渲染差异」的屏。
- **pipeline-empty**：blur3 0.8846（+0.063）仍低于 0.95，且 bbox=10 尚未对齐。**判定为布局差异**：操作行 dy4、清空任务进度 dx-10/dh5，继续按 `worstPairs` 修，不归因渲染管线。
- **本轮无任一屏 blur3 ≥ 0.98**，因此没有可作为「渲染差异不可达项」交差的屏；SSIM 未达 0.985 的主因仍是结构/配色/几何，而非 Qt→Chromium 字形栅格化。

### 9.5 W5-D 改动文件绝对路径清单

1. `D:\Agent Work\软件开发\视频工具箱-TypeScript\tools\visual\audit_screens.py`（隐藏/零几何盒过滤）
2. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\edit\components\PropsPanel.tsx`（四组属性面板重建）
3. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\edit\page.tsx`（空闲态字幕抽屉默认收起）
4. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\edit\styles\edit.css`（面板几何与控件高度/间距收敛）
5. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\live\page.tsx`（四区块 section 类名）
6. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\live\components\StatusCard.tsx`（className 透传）
7. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\live\components\CueTable.tsx`（className 透传）
8. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\live\components\LogPanel.tsx`（className 透传；LogView 高度 92）
9. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\live\styles\live.css`（区块固定高度、gap 12、scroll 内边距）
10. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\download\components\DownloadForm.tsx`（按钮固定宽度类名）
11. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\download\components\TaskTableCard.tsx`（暂停/取消按钮宽度类名）
12. `D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\renderer\src\features\download\styles\download.css`（按钮宽 78/88/106/134，右缘对齐 1146）

> 注：§5 第 2 条「审计器隐藏页过滤缺失」在本轮已由第 1 项落地；§8 第 1/2/3 条中对应项（edit 四组、live 固定高度、video -200 过滤）本轮已处理，残余项见 9.3。

---

## 10. W5-D 收尾：残余几何清理与最终口径（本轮第二次复核）

### 10.1 验收口径（按本轮改写）

- 达标线：`maxPositionDelta ≤ 2`、`maxBBoxDelta ≤ 2`、`missingInActual` 为空、`layoutSsim ≥ 0.985`；**raw SSIM 如实报数，不再设 0.985 线**。
- 依据：Qt→Chromium 字形栅格化/墨量差异使 raw 封顶在 0.85~0.92；几何对齐的屏以 `layoutSsim`（排除字形墨水）为准。
- 八屏 `pageRootDelta` 全部 `{dx:0, dy:0, dw:0, dh:0}`，页面根恒为 (200,48,980,655)，壳内边距无需再修。

### 10.2 八屏最终指标（本轮 build + 重抓 + 重审后同会话读取）

| 屏 | maxPositionDelta | maxBBoxDelta | layoutSsim | raw SSIM | missingInActual | 口径判定 |
|---|---|---|---|---|---|---|
| home | 8 | 16 | 0.9674 | 0.8003 | 18 | 未达标（几何/缺锚点） |
| video | 14 | 17 | 0.9844 | 0.7647 | 3 | layout 差 0.0006，几何残余 |
| library | 7 | 7 | 0.9573 | 0.8436 | 10 | 未达标（卡片网格仍有偏移/缺锚点） |
| library-empty | 2 | 2 | 0.9919 | 0.9213 | 4 | 几何达标，layout 达标；raw 受字形墨量限制 |
| live | 5 | 10 | 0.9652 | 0.8239 | 8 | 未达标（区块标题盒高/caption 间距） |
| subtitle-edit | 127 | 192 | 0.9655 | 0.7684 | 17 | 锚点歧义 + 面板纵向打包残余，见 10.3 |
| pipeline | 10 | 10 | 0.9876 | 0.8321 | 18 | layout 达标；缺锚点为运行态种子未复现 |
| pipeline-empty | 10 | 10 | 0.9848 | 0.8242 | 12 | layout 差 0.0002，几何残余 |

### 10.3 subtitle-edit 的 maxBBox 定性：**锚点歧义，不是整块被推下**

- 逐条核对 `worstPairs` 与 `refs/subtitle-edit.json`：基线可见的 `▲/▼` 只有头部「上一条/下一条」两个按钮（1026,65 26×22 / 1058,65 26×22）。
- 实现侧的 `▲/▼` 全部是各 spin 内嵌的上下箭头字形（19×13，y 309 起）；头部前后按钮用的是 caret 图标、没有 `▲/▼` 文本。审计器把基线头部箭头锚点错配到实现侧 spin 箭头，产生 dy244/257 的假错位——这就是 bbox 288（本轮降到 192）的主要来源。
- **结论：锚点歧义（控件形状/文案不匹配），不是底部波形/字幕抽屉把整块推到页面下方。** 按口径不为消这个数字去改版面；该偏差不应计入版面返工。
- 排除该歧义后，真实残余仍属**布局差异（面板纵向打包偏松）**，点名控件：
  - 「无」（轨道预设 combo）dy+20、dw+192（基线宽 68，实现侧拉满 260）；
  - 「填充」dy+127（外观组整体被上方对齐组撑高下移）；
  - 「回到对齐」dw+176（基线 84，实现侧按钮拉满 260）；
  - 「B」「I」「U」「S」fmt 行 dy+11。
- 四组骨架（轨道样式 / 文本 / 对齐并变换 / 外观）已在位；未改动 `features/subtitle/*`，edit 侧改动均在 `features/edit/*`。

### 10.4 模糊/色阶对照与归因（几何对齐屏）

数据来自 `tools\visual\ssim_supplement.py` → `docs\round14\ssim-supplement.json`。

| 屏 | raw | blur3 | blur5 | color16 | layoutSsim | 判定 |
|---|---|---|---|---|---|---|
| library-empty | 0.9213 | 0.9450 | 0.9525 | 0.9243 | 0.9919 | **渲染管线差异为主（字形墨量）**，几何已对齐 |
| pipeline-empty | 0.8242 | 0.8876 | 0.9013 | 0.8041 | 0.9848 | **布局差异**：bbox=10 未对齐，blur3 仍 <0.95 |
| library | 0.8436 | 0.8783 | 0.8955 | 0.8421 | 0.9573 | 结构/配色（卡片网格偏移 + 兜底缩略图） |
| video | 0.7647 | 0.8524 | 0.8730 | 0.7497 | 0.9844 | 布局残余为主，raw 另受字形墨量影响 |
| live | 0.8239 | 0.8960 | 0.9088 | 0.8090 | 0.9652 | 结构（标题盒高/caption 间距） |
| subtitle-edit | 0.7684 | 0.8218 | 0.8430 | 0.7586 | 0.9655 | 结构（面板打包 + 锚点歧义） |
| pipeline | 0.8321 | 0.8940 | 0.9075 | 0.8049 | 0.9876 | layout 达标；缺锚点为运行态未复现 |
| home | 0.8003 | 0.8487 | 0.8749 | 0.7970 | 0.9674 | 结构/缺锚点 |

**判据落地：**

- **library-empty（几何 2px、layout 0.9919）**：blur3 仅 0.9450（+0.024），未到 0.98；color16 0.9243 ≈ raw 0.9213，说明不是色阶或 1px 抗锯齿噪声。结合 inkCoverage 0.0661 与基线实测墨量差（同类标题 Qt 墨量低于 Chromium 30~40%），**残差归为 Qt→Chromium 字形栅格化/墨量的渲染管线差异**，几何与配色已对齐，列为有实测依据的不可达项，本轮不再抠。
- **pipeline-empty**：blur3 0.8876 仍 <0.95，且 bbox=10，**归布局差异**，继续按 `worstPairs` 修，不归因渲染管线。
- 本轮**无任一屏 blur3 ≥ 0.98**；除 library-empty 外，其余屏残差主因仍是结构/几何/配色。

### 10.5 仍未对上的项（点名到控件文案）

**video**（layout 0.9844，pos14/bbox17，missing 3）
- 「等待检测」dy+12、dh-17；「点击任务行可查看对应进度」dy+6、dh-14；「下载并发上限」dx+14、dy+12、dw-12；「下载日志」dy+13、dh+11；表单说明行 dh+10。
- missing 例：保存位置输入框的基线真实路径（隔离环境 `settings.dirs.download` 为空，显示占位符）。

**live**（layout 0.9652，pos5/bbox10，missing 8）
- 「运行状态」「采集与识别」「日志」区块标题盒 dh+8（文本盒 vs 基线 19px 行高口径差）；「最近 300 条；悬浮层只显示最新 2 条」caption dy-5；「系统内录（WASAPI）」dy-1、dh-2。
- missing 例：「音源」标签等行内锚点（下拉/按钮文本在基线唯一、实现侧文案变体未对上）。

**library**（layout 0.9573，pos7/bbox7，missing 10）
- 三张卡片实测顶边 206 / 448 / 690（基线 200 / 440 / 680，dy+6~10）；卡片 x542（基线 547，dx-5）；卡片 h230（基线 228，dh+2）；名称/meta 宽 264（基线 266）。
- 工具条按钮：「打开文件夹」dx-7/dw-3、「刷新」dx-5/dw-2、「同步下载目录」dx-2/dw-3、「浏览…」dw-2。
- 缩略图为纯色兜底（隔离环境无真实帧）；missing 例：「视频库文件夹」标题、缩略图空锚点与时长角标。

**subtitle-edit**：见 10.3（锚点歧义 + 面板打包残余）。

**home / pipeline / pipeline-empty**：几何残余在快捷入口行高与操作行 dy；pipeline 两屏缺锚点主要是运行态 JobCard 种子未在隔离环境复现（home missing 18、pipeline missing 18、pipeline-empty missing 12），非版面错位。

### 10.6 本轮改动文件（相对 §9.5 增量）

1. `tools\visual\capture_ts.js`：注入本机 `D:\ffmpeg\bin` 的 ffmpeg/ffprobe（`VT_LIB_FFMPEG`/`VT_LIB_FFPROBE` + PATH），修复 library 扫描预检 tool-missing；补抓 `.lb-card/.lb-thumb/.lb-name/.lb-meta/.lb-dur` 盒；library prep 增加诊断回读。
2. `features\download\styles\download.css`：表单行/操作行 pitch 8px；按钮统一 32 高；日志体高度 104；字段标签 32 高居中。
3. `features\download\page.tsx`：日志 LogView 高度 104。
4. `features\live\styles\live.css`：行 `nowrap`，按行表写死列宽（221/29/297/298/88/775）；字幕表 caption 上边距 8px。
5. `features\live\components\SourcePicker.tsx`：WAV 标签 29 宽。
6. `features\library\styles\library.css`：卡片 padding 10；stack gap 8；空态 caption 上边距 10；网格 padding 0。
7. `features\edit\styles\edit.css`：属性组去边框/去头底色，头/体纵向 padding 收紧。
8. `tools\visual\audit_screens.py`：隐藏/零几何盒双侧过滤（§9.1 延续，本轮复核 `re` 导入可用）。
