# P7-1 legacy 退役报告（删 legacy、留一套）

日期：2026-11-29　范围：仅退役 legacy edit 三件 + 死样式 + 过期话术；P6 已验收的 live / rect / shield 代码冻结，未改业务逻辑。

## 1. 删 / 改文件清单

### 1.1 删除文件（2）

| 文件 | 处置 | 依据 |
| --- | --- | --- |
| `src/renderer/src/pages/EditPage.tsx` | 删除 | legacy mock 编辑页，唯一引用方是 `legacy-pages.tsx`；新编辑积木 `features/edit/page.tsx` 是唯一 `#page-edit` 来源 |
| `src/renderer/src/ui/ComposeModal.tsx` | 删除 | legacy 内嵌字幕静态演示模态，唯一引用方是 `EditPage.tsx`；新 edit 内嵌字幕走 `features/edit/components/ComposePanel.tsx`（compose:run） |

### 1.2 修改文件（7）

| 文件 | 改动 |
| --- | --- |
| `src/renderer/src/app/legacy-pages.tsx` | 去掉 edit 的 import 与登记项，只保留 `pipeline`；头部注释同步为「edit 已由 features/edit 接管，legacy EditPage / ComposeModal 已删除」 |
| `src/renderer/src/lib/format.ts` | 删除仅 legacy 使用的 `fmtTimecode`；`fmtBytes` / `fmtDuration` / `nowClock` 保留（download / merge / split / home / subtitle / pipeline 仍引用） |
| `src/renderer/styles/pages.css` | 逐类删除 legacy edit 专属段（见 §2 判定表）；其它页共用段全部保留 |
| `src/renderer/src/features/edit/feature.json` | `player.command` purpose 与 `ui.description` 去掉「Phase 3 接入 / 本轮视频区占位」过期话术，改为「libmpv daemon 已接通，live 预览原生子窗」 |
| `src/renderer/src/features/edit/README.md` | 去掉「接管 legacy / 无 live player / Phase 3 接入 / 待播放器就绪」话术；播放同步、三方高亮、脏退出、倍速等行更新为 P6 已落地状态 |
| `src/renderer/src/features/edit/page.tsx` | 仅改顶部注释（live 播放器已接通），逻辑未动 |
| `src/renderer/src/features/edit/index.ts` | 仅改头部注释 |
| `tools/home/home-contract.test.ts` | legacy 登记项计数断言 2 → 1（subtitle / download / edit 均已迁积木，仅剩 pipeline）；7 导航断言与顺序表不变 |

### 1.3 未触碰（硬边界核对）

- `features/edit` 业务逻辑（组件 / hooks / model / api / types / edit.css）未改；`mock.ts` 的 `BG_PAGES` edit 条目保留不动；`src/shared` / `src/main` / `api.ts` 未改；Python 生产代码未动；`package.json` 未动；未新增 IPC 通道。

## 2. `pages.css` 逐类判定表

判定方法：先逐类 grep `src/`（含 `features/`、`pages/`、`ui/`），确认引用点；新 edit 仍引用的类若已在 `edit.css` 有 scoped 定义，pages.css 中的重复规则判死删除；与其它页共用的类保留。

### 2.1 删除（legacy 专属，无存活引用）

| 类 / 选择器 | 原引用点 | 处置 |
| --- | --- | --- |
| `.page.active.edit-page` | 仅 EditPage | 删 |
| `.edit-body` | 仅 EditPage | 删（新 edit 用 `.ed-body`） |
| `.vsplit` / `.hsplit` | 仅 EditPage | 删（新 edit 用 `.ed-vsplit` / `.ed-hsplit`；pipeline / subtitle 未用） |
| `.video-col` | 仅 EditPage | 删（新 edit 用 `.ed-video-col`） |
| `.video-host`（含 `.vh-play`、hover、`.vh-sub`） | 仅 EditPage | 删（新 edit 用 `.ed-video-host` / `.ed-content` / `.ed-video-tag`） |
| `.timeline` / `.timeline-ruler` / `.tick` / `.wave-canvas` / `.wave-bars` / `.cue-block` / `.playhead` | 仅 EditPage | 删（新 edit 时间轴为 Canvas，样式在 edit.css `.ed-timeline` 段） |
| `.cue-drawer`（含 `.open`、内嵌 `.table-wrap`） | 仅 EditPage | 删（新 edit 用 `.ed-cue-drawer`） |
| `.edit-status` / `.timecode` / `.wave-slot` | 仅 EditPage | 删（新 edit 用 `.ed-status` / `.ed-timecode` / `.ed-wave-slot`） |
| `.props-panel` / `.props-scroll` / `.props-top` / `.props-nav` | 仅 EditPage | 删（新 edit 用 `.ed-props-panel` / `.ed-props-scroll` / `.ed-props-top`；无 props-nav 对应物） |
| `.ps-caret`（含 collapsed 旋转） / `.ps-add` | 仅 EditPage | 删（新 edit 面板头为 `non-collapse` 静态头，无折叠箭头 / 添加按钮） |
| `table.cue-table col.c-no` / `col.c-time` / `td.c-time` | 仅 EditPage | 删（新 edit 用 `.ed-cue-row .c-no/.c-time/.c-text`，edit.css L212–215 已覆盖；subtitle 表格用 `table.grid`） |

### 2.2 删除重复规则（新 edit 仍用，但 `edit.css` 已有 scoped 定义，无需搬迁）

| 类 | edit.css 覆盖位置 | 处置 |
| --- | --- | --- |
| `.media-bar` / `.m-btn` / `.m-divider` / `.speed-combo` / `.combo-trigger` | edit.css L77–99（`.ed-video-col .media-bar` 等） | 删 pages.css 重复段 |
| `.props-preview` | edit.css L118–121 | 删重复 |
| `.props-section` / `.ps-head` / `.ps-title` / `.ps-body` | edit.css L122–128 | 删重复（legacy `.ps-head` 的 `cursor:pointer` 属折叠交互，新头静态，不带入） |
| `.align-grid` / `.align-cell` | edit.css L135–143 | 删重复 |
| `.props-num-grid` | edit.css L144–146 | 删重复 |
| `.color-row` / `.color-swatch` | edit.css L147–149 | 删重复（legacy `.color-swatch span` 子元素规则不带入，新实现为 `input[type=color]`） |
| `.p-title` / `.p-meta` | edit.css L116–117（`.ed-props-top` 作用域） | 删重复 |

### 2.3 保留（其它页共用 / 全局基类）

| 段 / 类 | 存活引用页 |
| --- | --- |
| `.page.active.dl-page` / `.sub-page`、`.seg-top`、`.stack-host`、`.seg-pane`、`.quality-list`、`table.grid col.col-*`、`.mini-progress` | download / subtitle |
| `.lib-grid` / `.lib-card` / `.lib-thumb` / `.lib-name` / `.lib-meta` | library |
| `.job-card` / `.job-head` / `.job-name` / `.job-status` / `.job-stages` / `.stage-link` / `.stage-connector` | pipeline |
| `.engine-pivot` / `.engine-host` / `.engine-stack`、`.drop-zone` / `.dz-main` / `.engine-toolbar` | subtitle |
| `.settings-*` / `.preset-cols` / `.preset-col` / `.preset-chips` / `.bg-row` / `.inline-switch-row` / `.about-btns` | settings |
| `.tab-stack` / `.log-body` / `.subtle-link` | pipeline / subtitle |
| `.table-wrap`、`.grid`、`.dim`、`.grow`、`.hrow`、`.mono`、`.field-row` / `.field-label` / `.field-note`、`.ctl`、`.input`、`.nowrap`、`.selected` | 定义在 `base.css` / `components.css`，非 pages.css，未动 |

> 说明：`.sub-badge` / `.sub-compose-status` / `.sub-status-head` / `.sub-status-message` / `.sub-status-grid` 由 `features/subtitle/styles/subtitle.css` 提供，edit 的 ComposePanel 复用；该加载关系在退役前即存在，本次未改动。

## 3. `fmtTimecode` grep 结论

全仓 grep（`src/`、`tools/`、`pages/`、`features/`，排除 `out/`、`docs/`）原始命中：

| 命中点 | 类型 | 处置 |
| --- | --- | --- |
| `src/renderer/src/lib/format.ts` 定义 `fmtTimecode` | 定义 | 删除函数本体 |
| `src/renderer/src/pages/EditPage.tsx` L4 import、L384 / L386 调用 | 唯一调用方，随 legacy 文件删除 | 不迁移 |

结论：**仅 legacy EditPage 使用，删除即可，不迁 `features/edit/lib/`**。新 edit 时间显示走 `model.ts` 的 `msToShortClock`（StatusBar），subtitle 走 `formatTimecodeFromMs`，均不依赖 `fmtTimecode`，无双份。

## 4. 门禁实跑结果（日志 `docs/round7/logs/p7-1-*.log`）

| 门禁 | 命令 | exit | 实测数字 |
| --- | --- | ---: | --- |
| 类型检查 | `npm run typecheck` | 0 | 无错误（web 侧 tsc） |
| 构建 | `npm run build` | 0 | main 41 / preload 4 / renderer **152** modules（基线 154，−2 为删除的两个 legacy 文件），built 成功 |
| home 契约 | `npm run test:home` | 0 | **4 / 4 pass，0 fail**；导航 **7** 项：首页 / 视频处理 / 视频库 / 字幕处理 / 字幕编辑 / 流水线 / 设置；7 导航顺序断言通过 |
| 阻断规则扫描 | `npm run test:blocks:scan` | 0 | **14 规则，violations 0，files 0** |
| IPC 契约 | `npm run test:ipc` | 0 | **12 / 12 pass，0 fail**；30 个 invoke 通道白名单不变 |
| editor 单测（补跑） | `node --import tsx --test tools/editor/*.test.ts` | 0 | **84 / 84 pass，0 fail** |
| Electron 全页巡检 | `npm run test:home:electron` | 0 | **PASS**；`navCount=7`，`visited=[home, download, library, subtitle, edit, pipeline, settings]` 7 页全部激活；subtitlePanes=5、settingsCards=10；**consoleErrors=0**（日志无 `[console.error]` 行，exit 0） |
| 编辑页冒烟 | `npx electron tools/editor/electron-edit-smoke.js` | 0 | **PASS**；`contentPresent=true`（`#page-edit` 非空）、`framePresent=true`、corners=4、`wheelCanceled=true`；console.error / passive 匹配 0 |
| 退出后进程残留 | `u07_probe.py snapshot` | 0 | **electron 0 / python 0 / pythonw 0**（`p7-1-after.json`） |

### 4.1 Electron 巡检明细（`p7-1-home-electron.log`）

```
navCount: 7
navLabels: [首页, 视频处理, 视频库, 字幕处理, 字幕编辑, 流水线, 设置]
visited: [home, download, library, subtitle, edit, pipeline, settings]
quickCount: 6
startupId: page-home
consoleErrors: 0（无 [console.error] 输出，脚本 exit 0）
```

`#page-edit` 来源唯一性：全仓 grep `id="page-edit"` 仅 `features/edit/page.tsx` L83 一处（L121 为 `getElementById` 引用）；`src/` + `tools/` 内 `EditPage` / `ComposeModal` / `fmtTimecode` 仅剩注释性文字（legacy-pages.tsx 头注、README、home 测试头注），无代码引用。

## 5. 残留 grep 复核

- `EditPage|ComposeModal|fmtTimecode`：`src/` 命中 3 处均为注释（`legacy-pages.tsx` 头注、`edit/README.md`）；`tools/` 命中 1 处为 `home-contract.test.ts` 头注；`out/` 为旧构建产物，本次 build 已刷新；`docs/` 历史报告按约定保留。
- `#page-edit`：来源文件 1 处。
- `legacy-pages.tsx` 编译通过（typecheck 0、build 0），pipeline 正常登记并在 Electron 巡检中激活。

## 6. 遗留 / 边界

- 未跑 transparent 检查器与 P6 live 两轮：本包为静态退役，P6 冻结代码未改；如需回归可按 `p6-live-preview-report.md` 命令复跑。
- edit ComposePanel 复用 subtitle.css 的 `sub-*` 类，加载关系为退役前既有状态，本次未调整。
