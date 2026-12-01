# R5 阶段3终验报告：真实工程目录拔插 + 剩余回归 + KB 指纹终验

- 日期：2026-11-28
- 执行：阶段3终验子模型（只验证，不改任何 src/tools 代码）
- 口径：真实工程目录拔插（I3 口径，非副本）＋ P5b 矩阵未覆盖的剩余回归 ＋ 真实学习库指纹前后对照（F8 修复后口径）
- 工程根：`D:\Agent Work\软件开发\视频工具箱-TypeScript`（拔插目标 `src/renderer/src/features/<id>`，即渲染层积木目录；主进程 `src/main/ipc/features/*` 为后端 IPC 模块，不属于积木拔插范围）
- 一句话结论：**三轮真实拔插全绿（download 6→7 导航、merge/split 板块缺席/在位逐项断言通过），剩余回归 8/8 通过，真实学习库 KB 全程零写入（SHA256 / size / mtime_ns 三项与基线逐位一致），红灯 0 条。**

---

## 1. 真实工程拔插（I3 口径：真实目录 Move-Item 移出 → build → Electron 检查 → 移回 → 重建 → 复检）

### 1.1 执行方式与恢复保障

- 每个积木一轮独立脚本：`mv` 真实目录到工程外同级暂存区 `D:\Agent Work\软件开发\r5-plug-staging\<id>`（同盘符瞬时重命名）→ `npm run build` → `electron tools/home/home-electron-check.js`（P5b 扩展的 `HOME_PANEL_HOST` / `HOME_PANEL_PRESENT` / `HOME_PANEL_ABSENT` env 开关）→ `mv` 移回 → 重建 → 复检。
- **finally 恢复**：脚本内 `trap EXIT` 兜底——若脚本在任何一步退出且积木目录不在原位，自动移回；每轮正常移回后均输出 `RESTORED_VERIFIED`（`feature.json` 在位校验）。本轮三轮全部走正常移回路径，`[FINALLY]` 兜底未触发，暂存区结束时为空。
- 移出前 grep 确认渲染层无对 `features/download|merge|split` 的静态 import（仅 `legacy-pages.tsx` 一条注释提及），typecheck/vite 构建在三个移出态下均 exit 0。
- 检查器 env 口径与 `tools/media/media-plug-test.mjs`（P5b）完全一致：
  - 全在位 / 恢复态：`HOME_PANEL_HOST=download HOME_PANEL_PRESENT=merge,split`
  - download 移出：`HOME_PANEL_HOST=download HOME_PANEL_ABSENT=merge,split`（PRESENT 留空）
  - merge 移出：`PRESENT=split, ABSENT=merge`；split 移出：`PRESENT=merge, ABSENT=split`

### 1.2 三轮证据（逐轮数字）

前置基线（未做任何移动，现有 out/）：`navCount=7`、`startupId=page-home`、`panelHostActive=true`、`panelPresent merge=true / split=true`、settingsCards=10、subtitlePanes=5、consoleErrors=0 → **PASS**。

| 轮次 | 检查点 | nav | 板块断言 | 默认页 | console.error | 结果 |
|---|---|---|---|---|---|---|
| **download 移出** | check | **6**（首页/视频库/字幕处理/字幕编辑/流水线/设置） | 宿主页消失，merge/split 双板块缺席（`panelHostActive=false`，PRESENT 留空断言通过） | `page-home`（回退 download 之外） | 仅 2 条**预期白名单**消息（§1.3） | PASS（exit 0） |
| **download 恢复** | 复检 | **7**（视频处理回归） | merge=true、split=true | page-home | 0 | PASS |
| **merge 移出** | check | **7**（panel 不进导航） | `panelPresent=[split found=true]`、`panelAbsent=[merge found=false]` | page-home | 0 | PASS |
| **merge 恢复** | 复检 | **7** | merge=true、split=true | page-home | 0 | PASS |
| **split 移出** | check | **7** | `panelPresent=[merge found=true]`、`panelAbsent=[split found=false]` | page-home | 0 | PASS |
| **split 恢复** | 复检 | **7** | merge=true、split=true | page-home | 0 | PASS |

三轮全部 `REAL PLUG features/<id> PASS`；每轮两个 `npm run build`（移出态 / 恢复态）均 exit 0；settings 10 卡 / 2 密码框、字幕页 5 分段在全部检查点不回归。

### 1.3 download 移出态的悬空 panel.host console.error（预期白名单，P5b 报告 §1.4 口径）

宿主 manifest 缺失时，merge/split 的 panel 声明按注册表设计降级跳过并打 console.error，检查器仅在该场景放行精确匹配消息：

```text
[console.error] [features] 积木 "merge" 的 panel.host "download" 不是注册表内已存在的可见积木，已跳过该 panel 声明
[console.error] [features] 积木 "split" 的 panel.host "download" 不是注册表内已存在的可见积木，已跳过该 panel 声明
```

其余各轮 console.error = 0（grep 全部 6 个检查日志核实，仅 download 移出日志含上述 2 条白名单消息）。

---

## 2. 剩余回归扫描（P5b 矩阵未覆盖项）

P5b 已覆盖（本轮不重跑）：`media:*`、`smoke`、`subtitle:electron`、`calib`、`settings`、`ipc`、`subtitle:contract`、`home`、`home:plug`、`settings:plug`、`blocks:self`、`blocks:scan`、`status-info`、`media:unit/python/electron/plug`。

本轮补齐全部剩余测试脚本，**8/8 通过，红灯 0**（各测试自带隔离 env / 临时数据根，未手动改生产配置）：

| # | 脚本 | 结果 | 关键数字 |
|---|---|---|---|
| 1 | `test:ui`（build + Electron UI 交互冒烟） | **PASS** | `=== UI SMOKE PASS ===`；真实点击导航/分段/开关/下拉，aiNote/deepl 显隐、主题 light、consoleErrors=0 |
| 2 | `test:subtitle:python`（真实 Python 本地 mock 全链路） | **PASS** | **8/8**（statsOnly 108 零写入、DeepLx/DeepL/Whisper mock、真 ffmpeg soft/burn/mkv、AI 原子替换、超时/32MiB） |
| 3 | `test:settings:python` | **PASS** | **1/1**（真实 `agent_cli.py` + 临时 VT_DATA_ROOT，真实文件哈希前后一致） |
| 4 | `test:settings:real`（build + 真实 Python Electron 链路） | **PASS** | `SETTINGS REAL ELECTRON SMOKE PASS`：cards=10、patch=ok、reread=ok、clear=ok、config=untouched、真实用户配置未触碰=yes |
| 5 | `test:settings:electron`（build + 假 CLI Electron 冒烟） | **PASS** | `SETTINGS ELECTRON SMOKE PASS`：cards=10、passwords=2、settings:get/patch/test、config:get/set=ok、真实配置目录未触碰=yes |
| 6 | `test:status-info:electron`（build + 真实 Python 只读链路） | **PASS** | `STATUS REAL ELECTRON PASS`：startup=page-home、**Python 功能模块 19/19 在位**、cardCount=4、preload=[statusGet/infoProbe/pickMedia]、ai_config 与 fixture 哈希前后逐位不变 |
| 7 | `test:home:electron`（build + 官方脚本口径，无 panel env） | **PASS** | `HOME ELECTRON CHECK PASS`：navCount=7、startupId=page-home、quickCount=6、subtitlePanes=5、settingsCards=10/2 |
| 8 | `test:subtitle:plug`（副本拔插，P5b 矩阵外补齐） | **PASS** | `SUBTITLE PLUG TEST PASS`：有 subtitle 7 导航/5 段 → 移出 6 导航且字幕页消失 → 恢复 7 导航/5 段 |

---

## 3. KB 指纹终验（F8 修复后口径）

真实学习库 `D:\Agent Work\软件开发\视频工具箱\subtitle_learned_kb.json`，用生产自带 Python（`tools\python\python.exe -I`，hashlib + os.stat）在**全部工作开始前**与**全部测试跑完后**各采样一次：

| 采样点 | SHA256 | size | mtime_ns |
|---|---|---|---|
| 基线（13:24，拔插/回归之前） | `3B405C4ED7932E7F22CB1A079759B08BEC132BF8B12ADDE8F8F81B6F54F4680C` | 2224530 | 1795839878258491000 |
| 终验（13:31，8 项回归 + 7 轮 build + 7 轮 Electron 检查之后） | `3B405C4ED7932E7F22CB1A079759B08BEC132BF8B12ADDE8F8F81B6F54F4680C` | 2224530 | 1795839878258491000 |

**三项逐位一致**（与 P5b 报告 §4 的基线亦为同一指纹）——真实库内容与 mtime 双零变化，本轮全部链路（含 status-info/settings 两条真实 Python 链）零写入。

---

## 4. 红灯清单

**无。** 三轮真实拔插（6 次 Electron 检查 + 6 次 build）、基线检查、8 项回归全部 exit 0；目录恢复三次 `RESTORED_VERIFIED`；KB 指纹零漂移；未发现需要主模型裁决的异常。

---

## 5. 证据日志清单（`docs/round5/logs/`）

| 日志 | 内容 |
|---|---|
| `r5-real-plug-baseline-20261128-132421.log` | 拔插前基线检查（nav 7 + 双板块） |
| `r5-real-plug-download-20261128-132519.log` | download 三步数字 + 移回验证 + 复检 |
| `r5-real-plug-merge-20261128-132604.log` | merge 三步数字 |
| `r5-real-plug-split-20261128-132644.log` | split 三步数字 |
| `r5-regression-summary-20261128-132754.log` | 8 项回归汇总（PASS/FAIL + tail） |
| `r5-regression-{ui,subtitle-python,settings-python,settings-real,settings-electron,status-info-electron,home-electron,subtitle-plug}-20261128-132754.log` | 各测试完整输出 |

---

## 6. 复跑命令

```bash
cd "D:/Agent Work/软件开发/视频工具箱-TypeScript"
# 真实拔插（每轮独立，任一轮失败时目录由脚本 trap 恢复）：
#   移出 src/renderer/src/features/<id> → npm run build → HOME_PANEL_* electron tools/home/home-electron-check.js
#   → 移回 → npm run build → 复检（env 口径见 §1.1）
npm run test:ui
npm run test:subtitle:python
npm run test:settings:python
npm run test:settings:real
npm run test:settings:electron
npm run test:status-info:electron
npm run test:home:electron
npm run test:subtitle:plug
```

> 备注：拔插未纳入 npm scripts（与 I3 相同，真实目录 Move-Item 属人工/脚本操作，不适合进 CI 脚本）；副本等价验证已有 `test:media:plug` / `test:home:plug` / `test:settings:plug` / `test:subtitle:plug` 覆盖。
