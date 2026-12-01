# 第二轮：第一轮集成、接口冲突处理与 library 拔插验收

> 本报告是“集成与 library 拔插”报告；设置契约、密钥安全、IPC 12+4 与门禁测试见 `round2-settings-contract-matrix.md`，扫描基线见 `round2-gate-baseline.md`。
>
> **后续状态：第二轮设置服务 / IPC / 设置积木 / 真实配置链路 / settings 整目录拔插已完成并验收，见 `round2-settings-integration-report.md`。**

- 时间：2026-11-27（UTC+8）
- 目标工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 源 Python 工程：`D:\Agent Work\软件开发\视频工具箱`（只读；本轮未写入、未调用其业务命令）
- 性质：集成 + 结构验收；未开始下载、字幕编辑、播放器、真实媒体扫描等后续迭代。

## 结论

本轮 6 条验收项全部通过，但结论只覆盖“结构集成与拔插”：

1. `npm run typecheck`、`npm run build` 通过。
2. `npm run test:calib`、`npm run test:smoke` 通过；本轮开工基线本身也通过，不涉及“修复前失败”的对照。
3. library 目录移走后，构建与启动检查通过，导航无“视频库”，其余 5 页可用。
4. library 恢复后，导航与页面恢复，“视频库”恰好 1 次，无残留重复导航。
5. 隔离门禁无新增红灯：23 → 21，规则分类不变，减少的 2 条全部来自 library 兼容层。
6. 字幕四分段仍走原引擎：相关源码哈希逐字节不变；12 个 IPC 通道不变；术语库仍只有 1 份、无新增分叉。

**不宣称“视频库真实功能完成”**：library 仍是 `preview / mock`，扫描、缩略图、播放、打开目录继续如实返回 `unavailable`。本轮只证明它可以整目录拔插，不证明它已接真实媒体服务。

## 开工基线（实测，不采信任务包自述）

| 项 | 第一轮报告自述 | 本轮开工实测 | 说明 |
|---|---|---|---|
| `npm run typecheck` | 通过 | 通过，exit 0 | 一致 |
| `npm run build` | 通过 | 通过，exit 0 | 一致 |
| `npm run test:calib` | 通过 | 通过，exit 0；bi 111 / endo 41 / fix-en 30，12 模式全 PASS | 一致 |
| `npm run test:smoke` | 通过 | 通过；`modeCount=12`、`changes=111`、`byteEqual=true` | 一致 |
| 隔离门禁 | 24 红灯 / 6 文件 | **23 红灯 / 5 文件** | 差异来自 settings 任务已把 640 行 `SettingsPage.tsx` 拆成积木，`page-too-large` 由 1 变 0；不是本轮引入 |
| `npm run test:ui` | 未写基线 | **失败**：设置页懒挂载前取到 `null` | 自动发现引入的固定 250ms 等待问题，本轮修复测试脚本后转为通过 |

开工门禁分布：`sibling-page-import=1`、`bare-ipc=8`、`page-bridge-bypass=14`、其余规则 0；合计 23 / 5 文件。原始输出见 `docs/round2/logs/gate-before.json`。

## 接口冲突与处理

| # | 冲突 | 实际表现 | 处理 |
|---|---|---|---|
| 1 | library 有两个入口 | 自动发现已注册 `features/library`，但 `app/legacy-pages.tsx` 仍登记同 id，并通过 `pages/LibraryPage.tsx` 动态 import 积木页。移走积木目录后，旧登记仍会恢复“视频库”导航；同时触发 2 条门禁红灯 | 删除 `pages/LibraryPage.tsx`，删除 `legacy-pages.tsx` 的 library 登记。积木成为唯一入口 |
| 2 | settings 的主题上下文缺口 | 设置积木的 `InterfaceSection` 需要 `themeMode/onThemeMode/accent/onAccent`，但 `FeaturePageProps` 没有；自动发现入口只能走 DOM 桥，legacy 入口走 App 回调，两条路径行为不一致 | 在 `FeaturePageProps` 增加可选 `shell`，新增统一 `FeatureShellContext`；App 用 memo 打包后同时注入 legacy 与 feature 两条路径；`SettingsShellContext` 收敛为该类型的别名 |
| 3 | UI 冒烟脚本固定等待 | 设置页首次懒挂载约 390ms，脚本只等 250ms，`test:ui` 在设置页取空指针 | 将固定 `sleep(250)` 改为轮询等待 `#page-settings`（3s 上限）；属于测试稳健性修复，不改产品行为 |
| 4 | 基线口径不一致 | 第一轮报告 24 / 6，开工实测 23 / 5 | 复核确认是 settings 拆分已生效；本轮以实测 23 / 5 作为前后对照基线 |

## 集成结果（按任务包）

| 任务包 | 接收产出 | 本轮实测 | 集成动作 |
|---|---|---|---|
| 页面自动发现 | `src/renderer/src/app/*`、`legacy-pages.tsx` | 导航 6 项，顺序 10/20/30/40/50/60，无重复；构建通过 | 保留骨架；仅删除 library 旧登记 |
| 按 feature 注册 IPC | `src/main/ipc/{registry,host,runtime}.ts`、`features/*` | `ipc-registry.test.ts` 10/10 通过；6 功能注册恰好 12 通道 | 未改契约；`ipc-contract.ts`、`ipc.ts`、`main/index.ts`、`preload/index.ts` 哈希不变 |
| library 积木 | `features/library/`（页面、api、preview、README） | 页面 176 行、10 张预览卡、PREVIEW 标记；能力状态 scan/thumbnails/pickFolder/openFolder/playback 均 `unavailable` | 删除兼容层与旧登记；完成移除/恢复拔插验收 |
| settings 草案 | `features/settings/`、`groups/*.json`、schema 冒烟 | schema 冒烟 PASS：3 组 / 15 字段；坏分片、重复 key、secret 掩码均按预期；页面 9 张卡 / 33 行字段（含 legacy 卡） | 注入壳层主题上下文；保留 legacy 兼容入口作为兜底 |
| Python 服务映射 | `docs/round1/round1-report.md`、`status.json`、`info.json` | 本轮未再调用 Python；沿用第一轮只读证据（status 19/19、library 探针 `media_registry`） | 本轮不新建 sidecar / 通道，不扩大范围 |
| 隔离门禁 | `tools/gates/check-blocks.mjs` + 8 夹具 | 自测 8/8 通过；工程扫描 23→21 | 未扩大白名单 |

## library 拔插验收

验收在系统临时目录的完整副本中进行（`%TEMP%\vt_round2_plug`，`node_modules` 用目录联接复用），使用 `try/finally` 强制恢复；真实工程目录未被移动。

| 阶段 | 构建 | 启动检查 | 关键结果 |
|---|---|---|---|
| library 在位（基线） | exit 0 | PASS | 导航 6 项；视频库 10 卡 + PREVIEW；字幕 4 段 / 4 面板；console 0 |
| 移走 `features/library/` | exit 0 | PASS | 导航 5 项：视频处理 / 字幕处理 / 字幕编辑 / 流水线 / 设置；无“视频库”；`#page-library` 不存在；其余页面全部 active 且有内容；字幕 4 段 / 4 面板；console 0 |
| `finally` 恢复目录 | — | — | `RESTORED_DIR=1`；临时副本 `library-hold` 已清空 |
| 恢复后重建 | exit 0 | PASS | 导航 6 项；“视频库”计数 1；10 卡 + PREVIEW；其余页面与移除态一致；console 0 |

原始输出：`docs/round2/logs/plug-build-removed.log`、`plug-check-removed.log`、`plug-build-restored.log`、`plug-check-restored.log`。

## 门禁前后对照

| 规则 | 开工（23 / 5） | 交付（21 / 4） | 变化 |
|---|---:|---:|---|
| `sibling-page-import` | 1 | 0 | -1（删除 `pages/LibraryPage.tsx`） |
| `renderer-node-electron` | 0 | 0 | 0 |
| `bare-ipc` | 8 | 8 | 0（窗口控制通道，未扩白名单） |
| `missing-feature-json` | 0 | 0 | 0 |
| `invalid-feature-json` | 0 | 0 | 0 |
| `page-too-large` | 0 | 0 | 0 |
| `page-bridge-bypass` | 14 | 13 | -1（同上，删除兼容层的 `window.api`） |
| **合计** | **23 / 5** | **21 / 4** | **-2 / -1** |

没有新增规则分类。剩余 21 条均为开工既有：8 条窗口控制裸 IPC（`win:minimize/toggle-maximize/close/maximized` 在主进程与 preload 各 4 处），13 条字幕页直连 `window.api / window.filePath`。

## 字幕与术语库不回归证据

| 检查 | 方法 | 结果 |
|---|---|---|
| 字幕引擎源码 | 修改前后 SHA256 对比 `calibrate.ts`、`translate.ts`、`transcribe.ts`、`calib-data.ts`、`calib-ai.ts` | **全部一致** |
| 字幕页面 | 同上对比 `SubtitlePage.tsx`、四个 pane、`useSubtitleWorkspace.ts` | **全部一致** |
| IPC 契约 | 同上对比 `ipc-contract.ts`、`ipc.ts`、`main/index.ts`、`preload/index.ts` | **全部一致** |
| 12 通道 | `npx tsx src/main/ipc/ipc-registry.test.ts` | 10/10 通过；通道名逐字不变、归属唯一、6 功能恰好 12 通道 |
| 校准等价 | `npm run test:calib` | 12 模式 + bi/CRLF/endo/fix-en 全 PASS；bi 111 改动、report 行 node 111 = py 111 |
| 真实建窗校准 | `npm run test:smoke` | `changes=111`、`byteEqual=true`、报告 `.md` 生成 |
| 术语库唯一性 | 全工程检索 `*calib*term*` | 仅 `src/main/data/calib-terms.json`（构建复制到 `out/main/data` 属产物）；无第二份源术语库 |
| 术语库规模 | 读取 JSON | 12 张表 / 13 个模式；`BILINGUAL_TERMS=919`、`ENDFIELD_TERMS=243`、`AK_TERMS=349` 等与第一轮一致 |

哈希清单：`docs/round2/logs/hashes-before.txt`、`hashes-after.txt`（逐行相同）。

## 验证命令与关键输出

| 命令 | Exit | 关键输出 | 日志 |
|---|---:|---|---|
| `npm run typecheck` | 0 | node + web 均无错误 | `logs/typecheck.log` |
| `npm run build` | 0 | main 66.88 kB / preload 3.71 kB / renderer 785.37 kB；98 模块 | `logs/build.log` |
| `npm run test:calib` | 0 | 15 个 PASS 行；12 模式 + 4 个特殊夹具 | `logs/test-calib.log` |
| `npm run test:smoke` | 0 | `SMOKE PASS`；`modeCount=12`、`ffmpegOk=true`、`changes=111`、`byteEqual=true` | `logs/test-smoke.log` |
| `npm run test:ui` | 0 | `UI SMOKE PASS`；AI 提示、片源模式、DeepL 显隐、主题浅色全部 true | `logs/test-ui.log` |
| `node tools/gates/check-blocks.mjs --root . --json` | 1（有红灯） | 21 / 4；无新增规则 | `logs/gate-after.json` |
| `node tools/gates/check-blocks.mjs --self-test` | 0 | 8 个夹具全部按预期触发；`SELF-TEST PASSED` | `logs/gate-self-test.log` |
| `npx tsx src/main/ipc/ipc-registry.test.ts` | 0 | 10 tests / 10 pass | `logs/ipc-registry-test.log` |
| `npx tsx src/renderer/src/features/settings/verify/schema-smoke.mts` | 0 | 3 组 / 15 字段；PASS | `logs/settings-schema-smoke.log` |
| 临时副本拔插脚本 | 0 / 0 | 移除态 PASS、恢复态 PASS | `logs/plug-*.log` |

## 最终文件清单

### 修改

| 文件 | 改动 |
|---|---|
| `src/renderer/src/app/feature-types.ts` | 新增 `FeatureShellContext`；`FeaturePageProps` 增加可选 `shell` |
| `src/renderer/src/app/feature-page.tsx` | 宿主透传 `shell` 给积木页面 |
| `src/renderer/src/app/index.ts` | 导出 `FeatureShellContext` |
| `src/renderer/src/App.tsx` | memo 打包壳层上下文，同时注入 legacy 与 feature 两条渲染路径 |
| `src/renderer/src/app/legacy-pages.tsx` | 删除 library import 与登记 |
| `src/renderer/src/features/settings/page.tsx` | `SettingsPageProps` 收敛为 `FeaturePageProps`；更新注释 |
| `src/renderer/src/features/settings/runtime/shell.ts` | `SettingsShellContext` 改为 `FeatureShellContext` 别名 |
| `src/renderer/src/features/settings/legacy/InterfaceSection.tsx` | 更新主题注入说明与兜底文案 |
| `src/renderer/src/features/settings/compat.tsx` | 更新兼容入口注释 |
| `src/renderer/src/features/library/index.ts` | 更新唯一入口注释 |
| `src/renderer/src/features/library/README.md` | 兼容层章节改为拔插边界与实测结果 |
| `src/renderer/src/features/settings/README.md` | 更新主题注入与 `test:ui` 限制说明 |
| `README.md` | 目录树移除 `LibraryPage.tsx`，补充 `app/`、`features/`；preload 方法数改为 12 invoke + 2 事件 |
| `tools/electron_ui_smoke.js` | 设置页固定等待改为轮询 `#page-settings` |

### 删除

| 文件 | 理由 |
|---|---|
| `src/renderer/src/pages/LibraryPage.tsx` | 已被自动发现取代；保留会导致移走 library 后旧导航复活，并触发 2 条门禁红灯 |

### 新增

| 文件 | 用途 |
|---|---|
| `docs/round2/round2-report.md` | 本报告 |
| `docs/round2/logs/*` | 证据日志：命令输出、门禁前后、拔插、哈希、夹具自测 |

## 未解决项（不阻塞本轮验收，但不应遗忘）

1. **8 条窗口控制裸 IPC 仍在契约外**：`win:minimize` / `win:toggle-maximize` / `win:close` / `win:maximized` 在主进程与 preload 各 4 处。它们不属于 12 个业务通道；本轮未为过门禁而扩白名单。建议下一轮单独建“窗口控制契约”（或明确登记为例外），不要塞进 `IpcContract`。
2. **13 条字幕页直连 `window.api / window.filePath`**：`TaskPane.tsx` 2 条、`useSubtitleWorkspace.ts` 11 条。属于既有技术债；本轮不动，避免影响真实字幕功能。建议下一轮抽 `features/subtitle/api.ts` 后再迁移。
3. **library 仍是 preview / mock**：扫描、缩略图、播放、打开目录、目录选择全部 `unavailable`；`PREVIEW_FOLDER` 仍是 `I:\...` 占位路径。结构拔插通过不等于真实媒体服务完成。
4. **settings 的 AI / ASR 仍是 TS 本机配置**：写 `userData/config.json`，未接 Python `data/ai_config.json`；测试接口 / 测试 ASR 按钮仍只给“未接入”提示；目录浏览按钮同样未接对话框。第一轮服务映射表已登记缺口，本轮未新建 sidecar。
5. **settings 仍保留双入口兜底**：`pages/SettingsPage.tsx` 只做再导出，`features/settings/compat.tsx` 仍存在；因 feature id 优先，不会重复导航。是否删除兜底，需要下一轮确认没有“积木缺失时回退旧设置页”的需求。
6. **根 README 仍有历史口径**（例如视频库仍标注为演示板块）——与本轮事实一致，未做全面文档翻新。

## 第二轮建议（仅建议，未开始）

1. 先处理门禁剩余红灯：窗口控制契约化（独立于 12 业务通道），预计一次去掉 8 条；再抽字幕 `api.ts`，预计去掉 13 条。
2. 给特征注册表补自动化测试：manifest 解析、同 id 合并、目录移除/恢复的导航快照；把本轮临时拔插脚本固化为 `test:plug`（仍在临时副本执行）。
3. 把 `docs/round2/logs/gate-after.json` 作为新基线，CI 增加“红灯数不得增加、规则分类不得新增”的对比。
4. library 真实服务另行立项：Python 侧 `library.scan / thumbnail / open-folder / playback` 需要 CLI 或 sidecar；在此之前保持 `unavailable`，不伪造数据。
5. settings 配置源统一（TS `config.json` vs Python `ai_config.json`）需要单独立项，先定“谁是唯一真源、密钥如何脱敏迁移”，再动写入路径。
6. 若确认不需要旧设置页兜底，下一轮删除 `pages/SettingsPage.tsx` 与 `features/settings/compat.tsx`，把主题上下文只留 `FeaturePageProps.shell` 一条路径。

## 边界确认

- 未修改源 Python 工程任何文件；未执行下载、转录、翻译、校准、投稿等真实任务。
- 未新增业务 IPC 通道；12 个通道名称与参数未变。
- 未新增术语库、未切换第二套字幕引擎。
- 未把 preview / mock 标成真实完成。
- 拔插测试只在临时副本执行，真实工程 `features/library/` 未被移动；临时副本 `finally` 恢复成功。
