# W3 / Round13 交付报告：三条 ffmpeg 链路原生化 + 声纹筛选执行链

> 口径：本文所有数字来自本机真实命令输出；未跑过的一律写在「未验证」，不用近似实现冒充对齐。
> 源仓 `D:\Agent Work\软件开发\视频工具箱` 全程只读；未新增 IPC 通道。

## 1. 结论速览

| 链路 | 状态 | 关键证据 |
| --- | --- | --- |
| 音画合并 merge-run | 已交付，原生默认 | `tools/merge` 17/17；`test:parity:merge` OK（8 例 argv 逐字节） |
| 视频切片 split-run | 已交付，原生默认 | `tools/split` 24/24；`test:parity:split` OK（24 组用例） |
| 视频库 scan/thumbs | 已交付，原生默认 | `tools/library-native` 16/16；`test:parity:library` OK（7 条目 + 9 命名样本） |
| 声纹筛选执行链 | 已交付（编排归 TS，推理仍 Python） | `tools/voiceprint` + `tools/subtitle/voiceprint-chain` 22/22；真实 `filter_srt` 跑批证据 |
| 下载 / 实时 / 流水线 / 字幕 | 有意保留 Python | 决策见 `python-keep-decision.md` |

## 2. 新增与改动文件

### 2.1 新增（原生实现）

| 文件 | 行数 | 职责 |
| --- | --- | --- |
| `apps/desktop/src/main/services/merge-core.ts` | ~430 | 扫描 / 配对 / 命名 / 字幕归一 / argv 纯函数 |
| `apps/desktop/src/main/services/merge-native.ts` | ~450 | 真实 spawn 执行、重试、时长截短告警、三态 DTO |
| `apps/desktop/src/main/services/split-core.ts` | ~380 | 切点解析 / 方案规划 / 命名 / argv 纯函数 |
| `apps/desktop/src/main/services/split-native.ts` | ~640 | ffprobe 探测、copy→mkv→encode 兜底、逐段解码抽检 |
| `apps/desktop/src/main/services/library-core.ts` | ~180 | 29 项扩展名表、缩略图命名、ffprobe/ffmpeg argv |
| `apps/desktop/src/main/services/library-native.ts` | ~330 | 目录遍历、时长探测、抽帧与缓存 |
| `apps/desktop/src/main/services/voiceprint-filter.ts` | ~450 | 触发判定、参数装配、熔断/失败处置 |

### 2.2 改动（共享适配层，仅 Organizer）

| 文件 | 改动 |
| --- | --- |
| `media-python.ts` | 新增 `VT_MEDIA_ENGINE` / `resolveMediaEngine`，merge-run 与 split-run 前置分派到原生；`MediaAdapterDeps` 增加 `engine/ffmpeg/ffprobe/dataRoot` |
| `library-python.ts` | 新增 `VT_LIBRARY_ENGINE` / `resolveLibraryEngine`，scan/thumbs 分派到原生 |
| `subtitle-python.ts` | 新增 `applyVoiceprintFilter`（转录后触发）、`SubtitleAdapterDeps.voiceprintFilter/voiceprintDir` |
| `package.json` | 新增 7 个脚本：`test:merge:native`、`test:split:native`、`test:library:native`、`test:voiceprint:filter`、`test:parity:merge|split|library` |
| `tools/gates/p0-gate.mjs` | 套件 30 → 37 |

## 3. 回退开关（三条都能一键回旧路）

| 开关 | 默认 | 行为 |
| --- | --- | --- |
| `VT_MEDIA_ENGINE=native\|python` | native | merge-run / split-run |
| `VT_LIBRARY_ENGINE=native\|python` | native | library.scan / library.thumbs |
| `VT_VOICEPRINT_FILTER=on\|off` | on | 转录后声纹筛选总开关（`selection.json.auto_filter` 仍是二级开关） |

分派优先级：显式 `deps.engine` > 注入 `deps.runner`（Python wire 路径）> 环境变量 > 默认 native。
该优先级保证既有单测（注入 fake runner）语义不变，`VT_*=python` 时行为等价旧链路。

## 4. 差分证据（与源仓 Python 逐字段/逐字节比对）

| 链路 | 脚本 | 结果 | 落盘 |
| --- | --- | --- | --- |
| merge | `node tools/parity/merge-parity.mjs` | `[parity] OK merge`，退出码 0 | `docs/round13/parity/merge.{golden,actual}.json` |
| split | `node tools/parity/split-parity.mjs` | `[parity] OK split`，退出码 0 | `docs/round13/parity/split.{golden,actual}.json` |
| library | `node tools/parity/library-parity.mjs` | `PARITY OK`，退出码 0 | `docs/round13/parity/library.{golden,actual}.json` |

差分方式：Python oracle 以 `cwd=<源仓>\src` 直接 import `features/_media_service.py`、`core/download/media.py`、`features/split/video_split.py`、`features/library/_library_service.py`，必要时打桩 `get_duration` / `run_process` 抓取 argv；TS 侧调用同一批纯函数，逐项比对（路径相对化、数值统一舍入）。

## 5. 真实 ffmpeg 产物（2–5 秒素材，非桩）

- merge：`.cache/round13/merge/sample/` 下 copy / srt / burn / mkv / reencode 五个产物，ffprobe 回读 `sample-probe.json`；其中 mkv 产物字幕流编码为 `ass`、srt 为 `mov_text`，VP8 素材在 copy 失败后由手动重编码重试成功。
- split：`.cache/round13/split/` 下 copy 与 encode 各 3 段 + `manifest.json`；copy 段时长 1.107/1.678/2.096s 属关键帧 GOP 偏移（容差内），encode 段切点精确。
- library：`.cache/round13/library/evidence/thumb-sample.jpg`（260×196，JPEG 魔数校验通过）。

## 6. 全量门禁（最终）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npm run typecheck` | **exit 0**（desktop node+web、shared、agent-core、calib-* 全过） |
| 构建 | `npm run build` | **exit 0**（`docs/round13/build.log`，renderer/main 产物正常） |
| P0 门禁 | `npm run test:p0` | **37/37 PASS，`=== P0 GATE PASS ===`**（`docs/round13/p0-final.log`，证据 `docs/baseline/p0-gate-results.json`） |
| Electron UI 冒烟 | 门禁内 `test:ui` → `npm run build && electron tools/electron_ui_smoke.js` | **PASS（46.4s）** |
| Electron 启动冒烟 | 门禁内 `test:smoke` | **PASS（42.6s）** |

套件数 30 → 37，新增 7 项全部进 P0：`test:merge:native`(17)、`test:split:native`(24)、`test:library:native`(16)、`test:voiceprint:filter`(22)、`test:parity:merge|split|library`。
基线对照：冻结前 30/30，冻结日志 `docs/round13/p0-freeze.log`；最终 37/37，无回归。

下载 / 实时 / 流水线页面：`test:parity:settings`、`test:live:contract`、`test:live:daemon`(36.5s)、`test:pipeline:daemon`、`test:pipeline:e2e`、`test:ui` 全部 PASS。

## 7. 独立验收（第三方子模型，不采信实施方汇报）

- 复跑：四条链路 17/24/16/22 全绿，三条 parity 0 差异，`test:ipc` 12/12。
- 变异验证：两处
  - A：`merge-native.ts` 把 `retried` 恒置 false → 17 中 1 失败（actual `copy` ≠ expected `reencode`）→ 还原后 17/17；
  - C：`voiceprint-filter.ts` 空名单也 `run:true` → 22 中 3 失败 → 还原后 22/22；
  - 还原核验：文件哈希与基线一致、`git status --porcelain` 与基线逐行一致、源码无变异残留。
- 报告：`docs/round13/verify-report.md`、`docs/round13/verify-mutation.md`。

## 8. 未交付 / 未验证（如实）

1. **声纹「真人命中保留」**未验证：本机有人声素材不可得，正弦音轨 6 条 cue 全落 `review`（`keep=0`），`keep>0` 分支未在真实素材上跑过。证据 `.cache/round13/voiceprint/filter-real.json`。
2. **声纹真实熔断（aborted=true）**未验证：仅单测覆盖 stats 透传与「成品不动」。真实引擎的 `_疑似误杀.srt` 候选产物未跑出。
3. **split 的 partial（部分段失败）**仅代码对齐：测试环境无法构造确定性「部分段失败」样本，现有失败用例是全失败 `split-failed`。
4. **merge 的 engine-unavailable** 依赖路径存在性判断，未在「ffmpeg 被删」的真实环境验证（split 已有 `-version` 预检 + 单测）。
5. **`ipc-registry.test.ts` 5 个 compose 行为用例为红（37/42）**：该文件不在 P0 套件内；根因是 W2 的 compose 原生化后，注册表用例仍按旧 Python 接线注入假 runner + 文本夹具，原生路径真实 ffmpeg 解析文本失败。旁证 `test:compose` 11/11 绿。**属 Round13 之前的遗留**，本轮未修（改它会动 40 通道契约用例的夹具设计）。详见 `verify-report.md` F-1。
6. **merge parity 的 `codecAuto` 子项**两侧内联判定，未走源仓 oracle（其余分支均为真调用）。
7. 声纹筛选在转录 IPC 中为**同步等待**：开启后用户会多等一次筛选耗时（约与素材时长同阶），本轮不做异步化。
