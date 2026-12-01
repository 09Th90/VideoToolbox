# 第一轮：Python 服务盘点与 TS 积木隔离门禁基线

- 时间：2026-11-27 14:25（UTC+8）
- 源项目：`D:\Agent Work\软件开发\视频工具箱`
- 目标工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 性质：只读盘点 + 门禁基线；未改任何 Python 业务文件，未移任何真实功能目录。

## 结论

1. `status`、`info` 两个 Python CLI 可稳定运行；`status --json` 返回 19/19 功能可用，其中 `library` 的探针明细是 `features.library.media_registry`，说明视频库后端真实存在，只是没有 CLI 入口。
2. 视频库的扫描、缩略图、打开目录/播放逻辑集中在 PySide6 的 `features/library/page.py`，没有 `features/library/cli.py`，也没有 `_api/commands/library.py`；目标工程 `library` 积木当前只能返回 `unavailable`。
3. AI/ASR 在 Python 侧有真实的读取、保存、连通测试函数；但 `agent_cli.py` 没有 AI/ASR 子命令，目标设置页把 AI/ASR 写进自己的 `config.json`，与 Python 的 `data\ai_config.json` 是两套配置源。
4. 门禁共 7 条规则，8 个夹具全部按预期触发，合规夹具通过；目标工程现状为 **24 个红灯 / 6 个文件**（含 `LibraryPage.tsx` 兼容层）。
5. 主要红灯：`SettingsPage.tsx` 640 行；`main/index.ts` + `preload/index.ts` 共 8 个契约外 `win:` 通道；字幕页 13 处直接访问 `window.api`；`LibraryPage.tsx` 兼容层 1 处动态页面 import + 1 处 `window.api`。

## 服务映射表

> 建议服务名按目标工程 `feature.json` 的 `<域>.<能力>` 形式命名；本轮只登记，不创建服务、通道或 sidecar。

| # | 页面能力（目标工程现状） | 现有 Python 入口（真实代码 / CLI） | 建议服务名 | 当前缺口 |
|---|---|---|---|---|
| 1 | 设置页 · 全局 AI 读取（启用、密钥存在性、接口、文本/视觉模型） | `src/core/shared/ai.py:49-59` `ai_load_config()`；`status --json` 的 `ai.configured/base_url/model/vision_model`（`src/features/_api/commands/status.py:41-47`） | `ai.config.read` | `status` 只输出摘要，无 `enabled`、密钥是否存在、Jev 决策开关；目标页读自己的 `config.json`（`src/main/services/config.ts:23`），默认值 `src/shared/defaults.ts:9-15` 与 Python 实际值不一致 |
| 2 | 设置页 · 全局 AI 保存 / 测试接口 | `src/core/shared/ai.py:116-175` `ai_save_config`；`:187-211` `ai_test_connection`；`:62-73` `ai_match_settings`；GUI `src/vt_app/settings_page.py:1882-1955`、`1979-2028` | `ai.config.write` / `ai.test` | `agent_cli.py` 无 ai 子命令；目标 `SettingsPage.tsx:190-193` 只写本机 config；测试按钮 `:286` 是“演示界面”；密钥写入/脱敏策略未定义 |
| 3 | 设置页 · ASR 读取（模式、服务地址/模型、本地模型、协议、分离开关） | `tools/ai_client.py:1362-1401` `asr_config()`；`status --json` 的 `ai.asr.{mode,base_url,model,ready}`（`src/features/_api/commands/status.py:48-53`）；GUI `settings_page.py:1025-1190` | `asr.config.read` | `status` 缺 `local_model`、`local_model_dir`、`prompt`、`protocol`、`diarize`、`separate`；`ready` 依赖本地模型字段但未输出（`status.py:51-53`）；目标默认 `service`（`shared/defaults.ts:16-27`）与 Python 实际 `local` 不一致 |
| 4 | 设置页 · ASR 保存 / 测试 ASR 配置 | `src/core/shared/ai.py:312-329` `ai_test_asr`；`src/core/asr/engine_config.py:55` `apply_asr_to_engine`；GUI `settings_page.py:1888-1921`、`2110-2117` | `asr.config.write` / `asr.test` | 无 CLI；目标 `saveAsr`（`SettingsPage.tsx:195-198`）写本机 config；测试按钮 `:373` 是“演示界面” |
| 5 | 设置页 · 下载目录读取 / 应用 | `src/core/shared/config.py:102-123` `get_saved_download_dir` / `set_saved_download_dir`；GUI `settings_page.py:620-625`、`3053-3065` | `settings.dirs.read` / `settings.dirs.write` | 无 CLI/IPC；目标 `SettingsPage.tsx:229-231` 是硬编码 `I:\...`，浏览按钮为演示；`dirs.download` 只有类型和默认值（`shared/defaults.ts:5-7`） |
| 6 | 设置页 · 数据根目录读取 / 应用 / 还原 | `src/core/shared/env.py:189-244` `data_root_info` / `set_data_root`；GUI `settings_page.py:3068-3095` | `settings.data-root.read` / `settings.data-root.write` | 无 CLI/IPC；目标 `SettingsPage.tsx:233-237` 三个按钮均为演示；`status --json` 的 `data_root` 实际是源项目目录，不是目标工程目录 |
| 7 | 视频库 · 扫描目录、建立索引、增量变更 | `src/features/library/media_registry.py:391-404` `refresh`；`:406-442` `_collect_index`；`:518-528` `files`；GUI `page.py:153-193`；`status` 探针 `features.library.media_registry` | `library.scan` | 无 `features/library/cli.py`、无 `_api/commands/library.py`；`agent_cli.py:37-40` 的能力表没有 library；目标 `features/library/api.ts:61-67` 的 `scan` 返回 `unavailable` |
| 8 | 视频库 · 缩略图生成与缓存 | `src/features/library/page.py:195-223` `_thumb_worker`；缓存命名 `page.py:33-45`；`THUMB_DIR` | `library.thumbnail` | 逻辑在 PySide6 `LibraryPage` 内，非 headless；目标 `api.ts:43` 的 `thumbnails` 固定 `unavailable` |
| 9 | 视频库 · 打开所在目录 / 播放 | `page.py:323-333` `_on_card_click` / `_open_file`（`engine.open_folder` + `os.startfile`） | `library.open-folder` / `library.playback` | 无 CLI；依赖桌面 shell；目标 `api.ts:45-46`、`:97-99` 返回 `unavailable` |
| 10 | 视频库 / 任务页 · 媒体元信息（视频/音频/字幕摘要） | `info <file> --json`：`src/features/info/cli.py:10-12` → `src/features/_api/commands/info.py:14-34`、`:82-105`；实测字幕 `n_cues=142` | `media.info` | Python CLI 可跑，但没有 IPC；目标 `subtitle:probe` 只返回 `path/name/size/duration`（`src/main/ipc/runtime.ts:50-54`），没有 codec、流信息、字幕 cue 数 |
| 11 | 壳层 / 设置页 · 环境自检（工具、AI/ASR、功能清单） | `status --json`：`src/features/status/cli.py:13-15` → `src/features/_api/commands/status.py:13-54` | `system.status` | 目标只有 `ffmpeg:check`，仅检查 ffmpeg/ffprobe（`src/main/services/ffmpeg.ts:199-220`）；没有 AI/ASR/yt-dlp/deno/功能总览 |

## 命令证据

### status

```text
$ tools\python\python.exe src\agent_cli.py status --json
EXIT=0
ok=true
version=1.0.0
python=D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe
ffmpeg=ffmpeg.exe
ffprobe=ffprobe.exe
yt_dlp=yt-dlp.exe
deno=deno.exe
data_root=D:\Agent Work\软件开发\视频工具箱
data_dir=D:\Agent Work\软件开发\视频工具箱\data
ai.configured=true
ai.model=qwen4-max-preview
ai.vision_model=qwen4-max-preview
ai.asr.mode=local
ai.asr.model=qwen-audio-3.0-asr-flash
ai.asr.ready=true
features=19/19 available
features.library.detail=features.library.media_registry
```

原始输出：`docs/round1/status.json`。

### info

```text
$ tools\python\python.exe src\agent_cli.py info tools\fixtures\fixture_bi.srt --json
EXIT=0
ok=true
kind=subtitle
format=srt
n_cues=142
n_translated=0
```

原始输出：`docs/round1/info.json`。

### 门禁

```text
$ node tools\gates\check-blocks.mjs --self-test
[PASS] fixture good
[PASS] fixture sibling-page-import
[PASS] fixture renderer-node-electron
[PASS] fixture bare-ipc
[PASS] fixture missing-feature-json
[PASS] fixture invalid-feature-json
[PASS] fixture page-too-large
[PASS] fixture page-bridge-bypass
SELF-TEST PASSED
EXIT=0
```

```text
$ node tools\gates\check-blocks.mjs --root . --json
EXIT=1
TOTAL: 24 violations in 6 files
```

原始输出：`docs/round1/gate-baseline.json`、`docs/round1/gate-baseline.txt`。

## 现状红灯基线（按规则和文件）

| 规则 | 数量 | 文件:行 |
|---|---:|---|
| `sibling-page-import` 兄弟页面 import | 1 | `src/renderer/src/pages/LibraryPage.tsx:16`（`lazy(() => import('../features/library/page'))`） |
| `renderer-node-electron` 渲染层 Node/Electron 依赖 | 0 | — |
| `bare-ipc` 裸 IPC 通道 | 8 | `src/main/index.ts:37,57,58,63`（4）；`src/preload/index.ts:54,55,56,57`（4） |
| `missing-feature-json` 缺失 feature.json | 0 | — |
| `invalid-feature-json` feature.json 无效 | 0 | —（扫描时 `features/library/feature.json:7-20` 已是 v1 字段） |
| `page-too-large` 单页超 600 行 | 1 | `src/renderer/src/pages/SettingsPage.tsx:601`（实际 640 行） |
| `page-bridge-bypass` 页面直连 preload bridge | 14 | `src/renderer/src/pages/LibraryPage.tsx:24`（1）；`src/renderer/src/pages/subtitle/TaskPane.tsx:19,25`（2）；`src/renderer/src/pages/subtitle/useSubtitleWorkspace.ts:167,210,243,256,268,317,329,348,383,390,399`（11） |
| **合计** | **24** | **6 个文件** |

说明：`LibraryPage.tsx` 是 `src/renderer/src/features/library/README.md:132-136` 明确登记的兼容层。若按该例外剔除，`sibling-page-import` 降为 0、`page-bridge-bypass` 降为 13，合计 22 / 5 个文件；本报告保留原始门禁结果，不把文档例外自动洗成通过。

## 门禁夹具

| 夹具 | 预期触发 | 自测结果 |
|---|---|---|
| `tools/gates/fixtures/good` | 无 | PASS |
| `tools/gates/fixtures/sibling-page-import` | `sibling-page-import` | PASS |
| `tools/gates/fixtures/renderer-node-electron` | `renderer-node-electron` | PASS |
| `tools/gates/fixtures/bare-ipc` | `bare-ipc` | PASS |
| `tools/gates/fixtures/missing-feature-json` | `missing-feature-json` | PASS |
| `tools/gates/fixtures/invalid-feature-json` | `invalid-feature-json` | PASS |
| `tools/gates/fixtures/page-too-large` | `page-too-large` | PASS |
| `tools/gates/fixtures/page-bridge-bypass` | `page-bridge-bypass` | PASS |

门禁脚本：`tools/gates/check-blocks.mjs`。扫描自动跳过 `node_modules/out/build/dist/harness/.git`；不跟随真实功能目录移动。

## 验收对照

1. **服务证据**：11 条服务建议均带 `文件:行` 或 CLI 实测；`status --json` 的 `features.library` 探针额外证明视频库后端真实存在。
2. **夹具验证**：8 个夹具分别触发 7 条规则，合规夹具 `good` 为零红灯；自测 exit 0。
3. **status 可运行**：exit 0；关键结果见上，原始 JSON 在 `docs/round1/status.json`；`info` 同样 exit 0。
4. **Python 未改**：本轮只执行 `status` / `info` 读操作；关键 Python 文件 mtime 均早于本轮（`settings_page.py`、`status/cli.py`、`info/cli.py` 为 11-26，`library/page.py` 为 11-27 07:48，`media_registry.py` 为 11-26）。源项目 Git 工作区存在既有未提交改动（calib_core、download/page.py、library/page.py 等），不是本轮产生；本轮未执行任何写入、下载、投稿或长任务。

## 并发说明

目标工程在本轮期间（14:11–14:19）有并发写入：`features/library/feature.json`、`page.tsx`、`api.ts`、`README.md`、`app/feature-manifest.ts` 等。本报告是 14:25 的扫描快照；未移动任何真实功能目录。若后续继续改动，需重跑 `node tools\gates\check-blocks.mjs --root . --json` 刷新基线。
