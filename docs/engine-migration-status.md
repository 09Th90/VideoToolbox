
# 引擎迁移状态与双栈收口清单

本文件记录 TS 主进程内 Python / Native 双栈的迁移终态、废弃回退开关与清理计划，避免后续维护者把已切换的实现当成默认路径，也避免把老客户端遗留通道误认为主干同步源。

## 1. 各服务引擎终态

| 服务 | 默认引擎 | Python 回退开关 / 状态 | 终态说明 |
| --- | --- | --- | --- |
| `compose`（字幕烧录/合成） | Native | 无（已收口） | `subtitle-python.ts` 仅保留 Python 侧 calib/translate/transcribe 等能力，compose 走原生实现 |
| `merge` / `split`（媒体拼接/切片） | Native（唯一实现） | 无（已收口） | `ipc/features/merge.ts` 与 `job-adapters/split.ts` 直连 `merge-native.ts` / `split-native.ts`；`media-python.ts` 仅保留 download-* |
| `library`（媒体库扫描/缩略图） | Native（唯一实现） | 无（已收口） | `ipc/features/library.ts` 直连 `library-native.ts`；`library-python.ts` 已删除 |
| `download`（probe/run/cancel/pause/resume） | Python（唯一实现） | 无回退开关 | yt-dlp 生态绑定 Python，不在本轮迁移范围 |
| `transcribe` / `translate` / `calib` | Python（唯一实现） | 无回退开关 | 校准真源与 ASR/翻译依赖均在 Python 工程，短期不迁 |
| `editor`（字幕读写/变换/波形） | Python（唯一实现） | 无回退开关 | editor 服务与 Python 侧模型强绑定，暂不迁 |

### 1.1 收口时间线

- **v4.24.0**：媒体与视频库曾临时提供 deprecated 的 Python 回退环境开关，用于回退与差分对照。
- **v4.26.0**：原计划移除但延期，回退开关曾短暂保留。
- **本轮收口（v4.26.1 之后）**：两个环境变量与对应旧适配分支已彻底移除，TS 主进程不再读取这两个开关，也不存在 Python 回退；merge/split/library 均直连 native 实现。重新引入隐式 Python 回退前必须单独提交 ADR 并更新本表。
- 责任人：项目维护者（发布前核对本表与实际入口一致）。

### 1.2 保留的无头 Python 服务

- `agent_cli.py` 的 `media-service` / `library-service` 子命令与 `_media_service.py` / `_library_service.py` 仍保留，供外部 Agent、旧客户端和 Python 契约测试直接调用；它们不是桌面主进程的回退路径。
- TS 主进程的 `media-python.ts` 只服务 download-*，不得再承接 merge/split。

## 2. 校准同步通道：两套通道的区别

### 2.1 现行通道：`engine/src/calib_core/sync.py`（v4.x JSONL 增量）

- 数据形态：**条目级增量日志**（`baseline.json` + `inbox/<client_id>/<ts>.jsonl` + `local_log/...`），一行一个 JSON 条目（`upsert` / `tombstone`，带 `table/mode/key/value/evidence/...`）。
- 合并语义：本地按 `baseline ∪ 增量` 确定性合并、三道门校验、冲突隔离；支持增量同步、回滚与按 key 禁用。
- 入口：`kb-sync` / `kb-push`（校准入口自动执行/上传），数据根与通道配置由 `VT_SYNC_ROOT` / `VT_SYNC_DIR` 等控制。
- 这是仓库主干当前维护和推荐的同步通道。

### 2.2 遗留通道：`engine/src/core/calibrate/sync.py`（整文件 GitHub 同步，@deprecated）

- `_SYNC_CONN_DEFAULTS`（`github_proxy.yaml` 缺失时的兜底默认）当前指向 `09Th90/VideoToolbox@main`，目标文件为 `subtitle_calib_merged.py` 与 `subtitle_learned_kb.json`。
- 用途：仅为老版本客户端的整文件拉取/回写兼容（三方合并整文件），**不代表仓库主干当前仍在为老版本提供整文件同步源**。
- 与 2.1 的区别：整文件快照 vs 条目级 JSONL 增量；直接写 GitHub 文件 vs 哑存储 inbox；无冲突隔离/三道门条目级校验。
- 退场计划：等老客户端迁移到独立同步仓或 v4.x JSONL 增量通道后移除。

### 2.3 旧客户端 `github_proxy.yaml` 前置核查结论（2026-12-19）

- 仓库内当前没有受跟踪的 `github_proxy.yaml`；旧 Qt 离线打包脚本（本轮归档，见 §4）已注明该文件自 2026-10-04 起不再随离线包分发。
- 在本机旧版分发工程目录 `D:\Agent Work\软件开发\视频工具箱\github_proxy.yaml` 找到历史分发副本，其 `vt-github` 段为：`owner: 09Th90`、`repo: VideoToolbox`、`branch: main`、`files: ["subtitle_calib_merged.py", "subtitle_learned_kb.json"]`（旧仓库布局为根目录文件，对应现仓库的 `engine/subtitle_calib_merged.py`）。
- 结论：**是** —— 历史老客户端仍指向 `09Th90/VideoToolbox@main` 的校准单体文件。按保守口径，继续**保留** `engine/subtitle_calib_merged.py` 的 git 跟踪，不从 `main` 移出；保留 `build_calib_monolith.py --check` 一致性门禁（CI 与 `npm run calib:monolith:check`）。
- **老客户端落盘约定（2026-12-20 明确）**：为兼容 `github_proxy.yaml` 老客户端的整文件通道（`files` 为仓库根相对路径），继续在 `main` 仓库根目录保留 `subtitle_calib_merged.py` 与 `subtitle_learned_kb.json` 副本，由老客户端退出同步提交维护；根目录副本与 `engine/subtitle_calib_merged.py` 真源生成物不要求一致（如 `1c5640f` 中根副本 24693 行、engine 版 25855 行，且根副本会随老客户端回写变化）。主干一致性门禁唯一校验 `engine/subtitle_calib_merged.py`：`engine/scripts/dev/build_calib_monolith.py` 按脚本自身位置（`engine/scripts/dev/` 上三级目录）定位 `engine/`，仅在 `cwd/src/calib_core/__init__.py` 存在时采用 `os.getcwd()`，不再以 `cwd/subtitle_calib_merged.py` 是否存在判断 `ROOT`，因此根目录副本存在或更新都不影响 `npm run calib:monolith:check` 与 CI。不要删除或移动根目录副本，不要把 `--check` 指向根目录副本，也不要用根目录副本覆盖 `engine/subtitle_calib_merged.py`。
- 门禁基线（2026-12-20 实测）：`CHECK OK`，hard 0 / warn 39；warn 为短键过泛与角色名共存提示，不阻断门禁。当前不使用 `--gate-warn-only` 之类的告警豁免绕过硬门禁；后续新增术语时应逐步收窄 warning，而不是放宽门禁。
- `.gitattributes` 已把 `engine/subtitle_calib_merged.py` 标记为 `linguist-generated=true`，保留跟踪期间折叠 diff、降低审查噪声。
- 本地改了 `engine/src/calib_core` 后，需重新生成单体再提交：

  ```bash
  python engine/scripts/dev/build_calib_monolith.py --out engine/subtitle_calib_merged.py
  npm run calib:monolith:check
  ```

  克隆仓库后若只跑 Python 且不跑 `npm run build` / `predev`，也按上面命令生成/刷新本地单体（当前仓库仍跟踪该文件，克隆后已存在）。
- 本次暂不移出跟踪，因此无需在 `predev` / `build` / 打包前置接入生成步骤；退场时按下文 §2.5 接入构建期生成。

### 2.4 本地同步基准文件现状（2026-12-20 核对）

- `data/calib_sync_base.py`（约 2.35 MB）与 `data/calib_sync_kb_base.json`（约 220 KB）是旧整文件三方合并的运行期祖先/知识库快照；当前 `git ls-files -- data/` 只含 `data/calib_sync/config.json`，两个基准文件**未被 Git 跟踪**，由 `.gitignore` 的 `/data/` 规则忽略。
- 禁止为了“方便分发”执行 `git add -f` 把它们重新带回版本控制；也不要重新生成或“净化” `data/calib_sync_base.py`——它当前承担旧实体墓碑/三方合并祖先语义，覆盖会改变旧通道的合并结果。
- 若未来因分发需要重新跟踪，必须按 §2.5 的老客户端退场里程碑统一处理，并从同步仓或运行期卫生初始化，而不是重新常驻主仓库。

### 2.5 老客户端退场里程碑（M-CALIB-LEGACY-1）

**触发条件**：确认不再有旧客户端从 `09Th90/VideoToolbox@main` 拉取 `subtitle_calib_merged.py` / `subtitle_learned_kb.json`（已迁移到独立同步仓/分支，或活跃客户端全部改走 v4.x JSONL 增量），并由维护者在发布说明中确认。

**退场前准备**

- [ ] 为旧客户端建立独立同步仓或独立分支，提供可长期保留的 `subtitle_calib_merged.py` / `subtitle_learned_kb.json` 同步源，并更新旧版分发包中的 `github_proxy.yaml`。
- [ ] 落地构建期生成：新增 `ensure-calib-monolith.mjs` 并接入 `predev` / `build` / installer 前置，无跟踪单体的干净克隆可自动生成并通过 `npm run calib:monolith:check`。
- [ ] 为 `data/calib_sync_base.py` / `data/calib_sync_kb_base.json` 准备运行期初始化或同步拉取方案；确认新克隆、安装器升级和旧状态迁移在缺少这两个本地文件时仍能正常启动。
- [ ] 更新纯 Python 开发说明：克隆后先执行生成步骤，再运行校准相关脚本/测试。

**退场执行**

- [ ] `git rm --cached engine/subtitle_calib_merged.py`，将路径加入 `.gitignore`；保留 `.gitattributes` 的 generated 标记以便按需启用。
- [ ] 确认 `data/calib_sync_base.py` / `data/calib_sync_kb_base.json` 仍未被跟踪；若历史上曾被 `git add -f`，一并 `git rm --cached` 并删除 `.gitattributes` 中不再有意义的条目。
- [ ] 调整 CI 步骤：先生成单体再跑 Python 校准测试；复跑 `npm run calib:monolith:check` 与干净克隆构建。

**回滚**：退场提交可整体 revert；执行退场前不改单体内容，旧客户端拉取与现网同步不受影响。

## 3. 清理里程碑

- 每个版本发布前核对上表与实际入口一致；merge/split/library 必须直连 native，不得回退 Python。
- 新增引擎接缝必须在 PR 说明中登记到本文件，并标明废弃开关与移除版本；隐式双栈默认拒绝。
- 已收口服务的环境变量分支与旧适配测试同步删除，保留 native 默认路径断言。

## 4. 旧 Qt 桌面层归档（2026-12-20）

- **归档锚点**：本地分支 `archive/qt-ui-v4.26.1` 与 annotated tag `qt-ui-v4.26.1-archive`，指向清理前提交（`eaf9b4b`，即双栈收口与校准单体治理之后）。该分支与 tag 仅保留在本地，不随 `arch/v2` 推送；需要查阅或恢复旧 Qt 实现时直接 `git checkout archive/qt-ui-v4.26.1` 或从 tag 取文件。
- **已从主分支移除**：`src/video_toolbox_qt.py`、`ui_theme.py`、`qt_compat.py`、`vt_update_check.py`、`vt_app/`、`vt_fluent/`、`vt_engine_ui/`、`vt_engine/threads/`、旧 `视频工具箱.bat`、`core/asr/ui_patch.py`；16 个功能包的 `*_page.py` / `subtitle_editor*.py` / `overlay.py` / `subtitle_compose.py` 等 Qt 页面；`engine/packaging/` 旧打包目录、Qt UI 自测/截图/QSS 基线脚本与 `_golden/qss_usage.json`、`home_golden.*`、`setting_golden.*` 等黄金资产。
- **保留的无头能力**：`agent_cli.py`、`video_toolbox.py`、`_media_service.py`、`_library_service.py`、各功能 `cli.py` 与服务层；`subtitle_editor_core.py`、`_editor_service.py`、`_waveform.py`、`_mpv_loader.py`、`subtitle_compose_core.py`、`media_registry.py`、`pipeline.py`、`features/live/bus.py` 等无头实现；功能包的 `GuiSpec` / `_registry.py` 导航元数据暂留作兼容字段，不再存在对应 Qt 页面。
- **依赖与状态口径**：`engine/requirements.txt` 移除 `PySide6` 与 `PySide6-Fluent-Widgets`；`status` 的 `workbench`（字幕工作台）因 `backend="vt_engine_ui"` 已归档，探针如实报告 `available=false` / `缺少模块 vt_engine_ui`，其余注册功能保持可用；`contracts/status-info.schema.json` 已同步为 20 个注册功能。
- **边界说明**：`core/shared/uibrand.py`、`core/shared/runtime.py`、`pipeline.py`、`media_registry.py` 内仍保留带降级的可选 Qt 引用或历史说明（不 import 即可运行）；`tools/visual/*`、`tools/parity/oracles/*` 与 `engine/scripts/dev/_selftest_*` 中仅检验外置旧 Python 工程或历史事实的脚本不在本轮删除范围。
- **恢复方式**：优先 `git checkout archive/qt-ui-v4.26.1 -- <path>` 单文件取回；不要在 `arch/v2` 上直接恢复 Qt 页面并重新接入 Electron 入口。