
# 字幕积木（subtitle）

从旧 `pages/SubtitlePage.tsx` + `pages/subtitle/**` 迁入的正式积木。页面分五段，所有宿主能力只从 `api.ts` 进出；积木内不出现 `window.*`、Node / Electron import 或兄弟页面 import。

- 积木 id：`subtitle`，`order = 30`，`icon = font`，导航名「字幕处理」
- 五段：任务创建 → 语音转录 → 字幕翻译 → 字幕校准 → 字幕合成（新增 `pane-compose`）
- 设置入口：`shell.navigate('settings')`，不 import 设置页组件
- 拖拽路径：`FeaturePageProps.shell.filePathForDroppedFile` 由 `App.tsx` 注入；积木只拿字符串路径，不读 preload 桥

## 目录

```
features/subtitle/
├─ feature.json                  # 服务依赖声明；compose.run 标 optional
├─ page.tsx                      # 五段装配（< 600 行）
├─ api.ts                        # 唯一宿主服务边界
├─ types.ts                      # 五段 UI 类型 + ComposeOutcome
├─ index.ts                      # 公共出口
├─ hooks/useSubtitleWorkspace.ts # 五段状态机
├─ components/
│  ├─ TaskPane.tsx               # 任务创建 + 拖拽
│  ├─ TranscribePane.tsx         # 转录（只改语言）
│  ├─ TranslatePane.tsx          # 翻译预览 / DeepL Key
│  ├─ CalibPane.tsx              # 校准运行级开关 + 旧 DOM id
│  └─ ComposePane.tsx            # 视频 + 字幕 + 可选音轨 + soft/burn/mkv
├─ styles/subtitle.css           # 局部容器样式
└─ verify/
   └─ subtitle-contract-smoke.mts # 纯函数 + 静态边界冒烟
```

## 宿主边界（`api.ts`）

| 能力 | 封装 | 说明 |
|---|---|---|
| 选择音视频 / 字幕 / 媒体 | `pickTaskFiles` / `pickSubtitleFile` / `pickMediaPath` | 所有取消与失败原样返回 |
| 按已知路径读字幕 | `readSubtitlePath` | 下发 `PickSrtOptions.path`，宿主不弹框直接解析；缺省才走系统对话框 |
| 探测 / 保存 SRT | `probeFiles` / `saveSubtitleFile` | 保留旧预览 / 导出流程 |
| 转录 | `runTranscribe` | 请求只含 `{ files, options: { language } }` |
| 翻译 | `runTranslate` | `segments → cues`；失败译文清洗为 `undefined` |
| 翻译偏好 | `saveTranslatePreferences` | 补丁显式不含 `deeplKey` |
| 校准 | `runCalib` / `loadCalibModes` / `checkFfmpeg` | 运行级参数与设置页六字段分离 |
| 合成 | `runCompose` | 只调 `api.composeRun`；桥缺失返回 `host-not-ready` |

`components/` 与 `hooks/` 只能 import `../api`、共享类型和 `ui` 原语；不得 import `pages/*` 或其他 `features/*`。

## 五段行为

### 任务创建

- 拖拽进入 `workspace.addDroppedFiles(files)`，内部经 `pathsFromDroppedFiles(files, shell.filePathForDroppedFile)` 取路径；无壳层注入时明确提示“无法读取拖入文件路径”。
- 保留 `taskDrop / taskSummary / taskBody / taskStatus`。
- 「开始任务」把文件带入转录段并立刻执行转录。

### 拖拽口径（全页统一）

- 落点由 `page.tsx` 的 `#page-subtitle` 统一接管：`onDragOver` 一律 `preventDefault`（未处理的落点也不会让窗口跳去 `file://`），`onDrop` 按当前段分发。
- 转录段 → `dropTranscribeFiles`：探测后直接进文件列表，不再回弹“选择文件”对话框。
- 翻译段 → `dropSubtitleFiles(files, 'translate')`：单文件 `.srt` 走 `readSubtitlePath` 解析填表；多文件或文件夹交给主进程队列批量扫描/翻译，不改表格。
- 校准段 → `dropSubtitleFiles(files, 'calib')`：仍只接单文件 `.srt`，只填 `calibSrc`，解析交给 CalibAgent。
- 一期只收 `.srt`：`.ass / .ssa / .vtt / .json` 由 `subtitleDropIssue` 明确拒绝并写日志；文件夹里的非 `.srt` 由主进程跳过并计数。

### 语音转录

- 只保留「识别语言」可改。
- `source / model / smartSplit / wordTimestamps` 改为只读面板，显示设置页 ASR 当前快照，并提供「去设置页修改」。
- 请求不携带上述字段，避免“可编辑但被主进程忽略”的假控件。
- 保留 `trBody / trStage / trOut / trResultSummary`。

### 字幕翻译

- 文件说明：翻译直出的 .srt 按当前「排布」落盘（默认译文在上、原文在下；仅译文 / 仅原文为单语；引擎原稿固定原文在上，主进程在落盘后按设置重排）。
- 预览优先使用服务返回的 `segments` 映射出的 cues；没有 segments 时才回退旧 cues。
- `translated` 为空或字面 `ERROR` 一律清成 `undefined`；表格显示“未译出（原文保留）”，不把 `ERROR` 写进结果。
- DeepL Key 输入框 placeholder 固定为 `DeepL API Key`，标注“仅本次运行，不保存”。
- 保存偏好只写 `service / enabled / target / threads / deeplxEndpoint / deeplPro`；`deeplKey` 不进入 `config.save`。
- 原文 / 译文单元格可点开直接改：编辑框走 `defaultValue` + DOM 取值，避免 3000+ 行表格每敲一字全量重渲染；`Esc` 放弃、`Ctrl/Cmd+Enter` 提交，失焦即写回 `workspace.updateCue`。
- 载入时识别双语字幕（每条正文两行、语种不同）：按目标语言落位拆成「原文 / 译文」两列（`shared/subtitle-bilingual`），不再把两种语言一起塞进原文列。判断不出方向（同语种折行）时原样保留，多行按行显示（`white-space: pre-wrap`）；显示态最多 4.4em，编辑态展开。
- 「保存▾」按所选格式导出（srt / ass / txt / json）；vtt 与 Python 侧一致地不支持。排布取 `config.subtitle.layout`，与翻译直出的 .srt 同一份真值。保存框默认落在源字幕所在目录（源目录不存在时退回文件名），文件名只取叶子名；写盘后立即读回并在日志报「读回 N 条」，异常当场可见。
- 保留 `tlBody / tlStage`。

### 字幕校准

- 保留 DOM id：`calibAiNote / calibStage / calibProgress`（`#calibAiNote` 现挂在「内置 Hermes 内核不可用」告警框上，仅内核不可用时渲染）。
- 运行级开关（片源模式、fix-en、报告、仅统计、AI）留在本页；六项参数（每块条数 / 字符预算 / 风格 / 思考 / 联网 / 强度）只由设置页「AI 校准（Python）」持有。
- 本卡没有测试按钮；calib 六字段保存只走 `settings:patch`，`config.save` 0 次。
- 页头（图标 / CALIBRATION WORKSPACE 眉题 / 字幕校准标题 / 未开始状态胶囊 / Hermes 内核就绪行）已移除；内核就绪不常驻显示，仅不可用时在 03 运行控制台以告警提示。

### 字幕合成（新增）

- 输入：视频、字幕、可选外挂音轨；模式：soft（MP4 软封装）/ burn（MP4 硬字幕）/ mkv（多轨 MKV）。
- 输出位置可留空；指定时必须绝对路径，扩展名与容器一致（`.mp4` / `.mkv`）。
- 状态完整：`idle / waiting-host / ready / running / success / partial / failed`；半成品不会被标记为成功。
- 保留新增 `pane-compose`，状态节点 `composeResult / composeStage / composeOut`。

**契约口径（R4-03）**：

- `ComposeRunOptions.audio` 已落地。`buildComposeRequest` 只在 `ComposeInputs.audio` 非空时写入 `audio` 绝对路径，空串 / 纯空白不带该键；不选音轨时请求形状与旧版一致。
- 音轨非空时由 Python 走 `merge_pair`，成功后 `mode` 记为 `merge`；视频 / 字幕 / 音轨的实际存在性由 main 的 `composeSubtitles` 在调用 Python 前校验（渲染层禁止 Node / fs）。
- UI 预检负责空输入、绝对路径与输出扩展名；soft / burn 出 MP4，mkv 仍用 `container: 'mkv'` + `mode: 'soft'` 表达，保持三模式语义不变。
- 宿主未暴露 `composeRun` 时，状态明确为 `等待宿主 compose:run`，不伪造成功。

## 既有 DOM id

`page-subtitle`、`pane-task`、`pane-transcribe`、`pane-translate`、`pane-calib`、`pane-compose`、`taskDrop`、`taskSummary`、`taskBody`、`taskStatus`、`trBody`、`trStage`、`trOut`、`trResultSummary`、`tlBody`、`tlStage`、`calibAiNote`、`calibStage`、`calibProgress` 全部保留；旧四段交互由 Electron UI 冒烟覆盖。

## 验证

```bash
npx tsx src/renderer/src/features/subtitle/verify/subtitle-contract-smoke.mts
npm run typecheck
npm run build
npx electron tools/electron_ui_smoke.js
npm run test:blocks:scan
npm run test:settings:electron
npm run test:settings:plug
```

### 本轮结果（2026-11-28，R4-03a）

| 验证 | 结果 |
|---|---|
| `npm run typecheck` | 通过（node + web 均 0 错误） |
| `npm run build` | 通过；恢复字幕积木后渲染层 113 modules |
| `subtitle-contract-smoke.mts` | PASS：转录只带 language；偏好无 deeplKey；segments 映射且无 ERROR；无 audio 不带键 / 有 audio 原样透传 / 空白省略；三模式映射正确；宿主缺失 `host-not-ready`；10 个积木源文件无 window 直连 / Node-Electron / 兄弟页 import；19 个 DOM id 齐全；page.tsx 102 行；旧页与生产引用为 0 |
| `electron_ui_smoke.js` | PASS：字幕校准 AI 提示、明日方舟模式、DeepL Key 显隐、设置主题切换均正常；无 console.error |
| `electron_settings_smoke.js` | PASS：`cards=10 passwords=2`；calib 组只读快照不影响桥接 |
| `npm run test:settings:plug` | PASS：有设置 7 导航 / 10 卡；移出设置后 6 导航、其余页（含字幕 5 段）可用；恢复后完整 |
| 字幕目录拔插 | 移出 `features/subtitle` 后 `npm run build` 退出 0：113 → 103 modules，产物 JS 无「字幕合成 / pane-compose / composeResult」字符串；恢复并 rebuild 后 113 modules，字幕串回到页面 chunk |
| 五段可见性 | Electron DOM 检查：`segs=任务创建,语音转录,字幕翻译,字幕校准,字幕合成`；`panes=pane-task,pane-transcribe,pane-translate,pane-calib,pane-compose` |
| `npm run test:blocks:scan` | 0 violations / 0 files；`page-bridge-bypass = 0`，字幕积木无新增技术债 |

## 迁移边界

- 删除 `src/renderer/src/pages/SubtitlePage.tsx` 与 `src/renderer/src/pages/subtitle/**`；
- `app/legacy-pages.tsx` 只登记 download / edit / pipeline；
- 不改 `main / preload / shared`、`package.json`、Python、home / download / edit / pipeline；
- 生产代码不再引用 `pages/SubtitlePage` 或 `pages/subtitle`（由契约冒烟第 [7] 项断言）。
