<!-- @version 4.26.0 -->

# 引擎迁移状态与双栈收口清单（v4.26.0）

本文件记录 TS 主进程内 Python / Native 双栈的迁移终态、废弃回退开关与清理计划，避免后续维护者把已切换的实现当成默认路径，也避免把老客户端遗留通道误认为主干同步源。

## 1. 各服务引擎终态

| 服务 | 默认引擎 | Python 回退开关 / 状态 | 终态说明 |
| --- | --- | --- | --- |
| `compose`（字幕烧录/合成） | Native | 无（已收口） | `subtitle-python.ts` 仅保留 Python 侧 calib/translate/transcribe 等能力，compose 走原生实现 |
| `merge` / `split`（媒体拼接/切片） | Native | `VT_MEDIA_ENGINE=python`（已废弃） | `media-python.ts` 中 `resolveMediaEngine()` 默认 native；回退仅用于一键回退与差分对照 |
| `library`（媒体库扫描/缩略图） | Native | `VT_LIBRARY_ENGINE=python`（已废弃） | `library-python.ts` 中 `resolveLibraryEngine()` 默认 native；回退仅用于一键回退/对照 |
| `download`（probe/run/cancel） | Python（唯一实现） | 无回退开关 | yt-dlp 生态绑定 Python，不在本轮迁移范围 |
| `transcribe` / `translate` / `calib` | Python（唯一实现） | 无回退开关 | 校准真源与 ASR/翻译依赖均在 Python 工程，短期不迁 |
| `editor`（字幕读写/变换/波形） | Python（唯一实现） | 无回退开关 | editor 服务与 Python 侧模型强绑定，暂不迁 |

### 1.1 废弃时间表

- **v4.24.0（本轮）**：`VT_MEDIA_ENGINE=python`、`VT_LIBRARY_ENGINE=python` 标记 `@deprecated`，显式通过环境变量回退时每进程打印一次 `console.warn`；测试注入 `deps.runner` / `deps.engine` 不告警，保留差分对照。
- **v4.26.0（未完成，延期）**：原计划移除上述两个 Python 回退环境开关与对应旧适配分支，本轮未执行——`media-python.ts`（`resolveMediaEngine`）与 `library-python.ts`（`resolveLibraryEngine`）仍保留 `VT_MEDIA_ENGINE=python` / `VT_LIBRARY_ENGINE=python` 回退并打印废弃告警；延期至下一版本，移除前不得宣称已收口。
- 责任人：项目维护者（发布前在版本说明中确认开关清理情况）。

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

- 仓库内当前没有受跟踪的 `github_proxy.yaml`；离线安装包脚本 `engine/packaging/视频工具箱.iss` 已注明该文件自 2026-10-04 起不再随离线包分发。
- 在本机旧版分发工程目录 `D:\Agent Work\软件开发\视频工具箱\github_proxy.yaml` 找到历史分发副本，其 `vt-github` 段为：`owner: 09Th90`、`repo: VideoToolbox`、`branch: main`、`files: ["subtitle_calib_merged.py", "subtitle_learned_kb.json"]`（旧仓库布局为根目录文件，对应现仓库的 `engine/subtitle_calib_merged.py`）。
- 结论：**是** —— 历史老客户端仍指向 `09Th90/VideoToolbox@main` 的校准单体文件。按保守口径，本次**保留** `engine/subtitle_calib_merged.py` 的 git 跟踪，不从 `main` 移出；仅补充 `build_calib_monolith.py --check` 一致性门禁（CI 与 `npm run calib:monolith:check`，因 source 侧存在既有 5 条术语冲突基线，使用 `--gate-warn-only` 只放行既有告警）。
- 待老客户端迁移到独立同步仓或 v4.x JSONL 增量通道后，再执行 `git rm --cached` + 构建期生成 + `.gitignore` 的瘦身步骤。
- 本地改了 `engine/src/calib_core` 后，需重新生成单体再提交：

  ```bash
  python engine/scripts/dev/build_calib_monolith.py --out engine/subtitle_calib_merged.py
  npm run calib:monolith:check
  ```

  克隆仓库后若只跑 Python 且不跑 `npm run build` / `predev`，也按上面命令生成/刷新本地单体（当前仓库仍跟踪该文件，克隆后已存在）。
- 本次暂不移出跟踪，因此无需在 `predev` / `build` / 打包前置接入生成步骤；待未来移出跟踪时再接入 `ensure-calib-monolith.mjs`。

## 3. 清理里程碑

- 每个版本发布前核对本表与 `resolveMediaEngine` / `resolveLibraryEngine` 实际行为一致。
- 新增引擎接缝必须在 PR 说明中登记到本文件，并标明废弃开关与移除版本。
- 移除回退开关时同步删除对应测试中的环境变量分支，保留 native 默认路径断言。