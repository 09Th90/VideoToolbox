# W3 / Round13 文件所有权与协作约束（冻结）

> 本文件由 Organizer 维护，Worker 只读。任何越界写入一律视为交付不合格。

## 1. 仓库与环境（事实）

| 项 | 值 |
| --- | --- |
| 目标仓（唯一可写） | `D:\Agent Work\软件开发\视频工具箱-TypeScript` |
| 源仓（只读 oracle，**禁止任何写入**） | `D:\Agent Work\软件开发\视频工具箱` |
| Node | `v24.22.3`（`.tools/node-v24.22.3-win-x64`，每条命令先注入 PATH） |
| 包管理 | npm 11.19.1（workspaces: apps/*, packages/*） |
| shell | Windows PowerShell 7（无 Bash） |
| Python | `C:\Users\LENOVO\AppData\Local\Doubao\User Data\sandbox_runtime\bases\fa694f517e5995233c80a9a8db5212c2\python\python.exe`（已在 PATH，`python` 可直呼） |
| Python 仓导入 cwd | `D:\Agent Work\软件开发\视频工具箱\src`（`from core... / from features...` 依赖该 cwd） |
| ffmpeg / ffprobe | `D:\ffmpeg\bin`（PATH 可见）；源仓 `tools\ffmpeg.exe` 亦可用 |

标准命令前缀（每个 PowerShell 调用都要重设，shell 状态不跨调用）：

```powershell
Set-Location "D:\Agent Work\软件开发\视频工具箱-TypeScript"
$env:PATH = "$PWD\.tools\node-v24.22.3-win-x64;$env:PATH"
```

## 2. 基线（P0 冻结）

- 冻结前基线：`npm run test:p0` → **30/30 PASS**（`docs/baseline/p0-gate-results.json`，日志 `docs/round12/p0-gate.log`）。
- 本轮冻结复跑：`docs/round13/p0-freeze.log`（结果见 §6）。
- 业务 IPC 通道 **40**（`ipc-registry.test.ts` 冻结）。**本轮禁止新增任何 IPC 通道**，只替换后端实现。

## 3. 文件所有权（互斥，冲突即违约）

| 角色 | 独占可写范围 |
| --- | --- |
| Organizer | `apps/desktop/src/main/services/media-python.ts`、`library-python.ts`、`subtitle-python.ts`、`package.json`、`tools/gates/p0-gate.mjs`、`docs/baseline/p0-gate-results.json`、`docs/round13/ownership.md`、`docs/round13/w3-report.md`、`docs/round13/python-keep-decision.md` |
| Worker A（merge） | `apps/desktop/src/main/services/merge-core.ts`、`merge-native.ts`、`tools/merge/**`、`tools/parity/merge-*.mjs`、`tools/parity/oracles/merge_*.py`、`docs/round13/behavior-merge.md`、`.cache/round13/merge/**` |
| Worker B（split） | `apps/desktop/src/main/services/split-core.ts`、`split-native.ts`、`tools/split/**`、`tools/parity/split-*.mjs`、`tools/parity/oracles/split_*.py`、`docs/round13/behavior-split.md`、`.cache/round13/split/**` |
| Worker C（library） | `apps/desktop/src/main/services/library-core.ts`、`library-native.ts`、`tools/library-native/**`、`tools/parity/library-*.mjs`、`tools/parity/oracles/library_*.py`、`docs/round13/behavior-library.md`、`.cache/round13/library/**` |
| Worker D（声纹筛选） | `apps/desktop/src/main/services/voiceprint-filter.ts`、`tools/voiceprint/filter-*.mjs|ts`、`tools/parity/oracles/voiceprint_*.py`、`docs/round13/behavior-voiceprint.md`、`.cache/round13/voiceprint/**` |
| Verifier | 只读全仓；只写 `docs/round13/verify-*.md`、`.cache/round13/verify/**` |

红线：

1. 源仓 `D:\Agent Work\软件开发\视频工具箱` 只读——包括不得在其中生成日志、临时文件、`__pycache__` 以外的新文件；Python oracle 的输出一律写绝对路径到目标仓 `.cache/round13/...`。
2. 共享适配层（`media-python.ts` / `library-python.ts` / `subtitle-python.ts`）只由 Organizer 在集成阶段改；Worker 只能读。
3. `package.json`、`tools/gates/p0-gate.mjs` 只由 Organizer 改（新增测试套件由 Organizer 登记）。
4. 不新增 IPC 通道、不改 preload/preload 契约、不改用户已有数据（`data/`、`%APPDATA%` 下的真实用户数据）。
5. 不把桩、mock、假绿灯当交付；真实 ffmpeg 用例素材限 2–5 秒。

## 4. 引擎开关约定（Organizer 集成时落地）

| 开关 | 取值 | 默认 | 语义 |
| --- | --- | --- | --- |
| `VT_MEDIA_ENGINE` | `native` \| `python` | `native` | merge-run / split-run 后端 |
| `VT_LIBRARY_ENGINE` | `native` \| `python` | `native` | library.scan / library.thumbs 后端 |
| `VT_VOICEPRINT_FILTER` | `on` \| `off` | `on` | 声纹筛选执行链总开关（另有 `selection.json.auto_filter` 二级开关） |

分派优先级（冻结）：显式 `deps.engine` > 注入 `deps.runner`（沿用 Python wire 路径，保证既有单测语义）> 环境变量 > 默认 `native`。

回退即可验证性：`VT_MEDIA_ENGINE=python` / `VT_LIBRARY_ENGINE=python` 必须能一键回到旧适配层，且旧适配层行为不变。

## 5. 每路必须交付的六件

1. 行为盘点（`docs/round13/behavior-*.md`）：Python oracle 的函数清单、每个分支的判定条件与边界，标注「已对齐 / 有意偏离 / 未覆盖」。
2. 核心纯函数模块（`*-core.ts`）：不 spawn 进程，可单测。
3. 原生执行器（`*-native.ts`）：真实 spawn ffmpeg/ffprobe，返回 DTO 与既有 `shared/types.ts` 完全一致。
4. 差分脚本（`tools/parity/*-parity.mjs` + `oracles/*.py`）：直接 import 源仓 Python 函数录制 golden，与 TS 侧逐字段/逐字节比对，写入 `docs/round13/parity/` 证据。
5. Node 单测（`node --import tsx --test`）：纯函数 + 真实 ffmpeg 小素材。
6. 未交付清单：明确写「没做到什么、为什么、证据在哪」。

## 6. P0 冻结复跑结果

- 命令：`npm run test:p0`（完整 30 套，未加 `--skip-electron`）
- 结果：**30/30 PASS**，`=== P0 GATE PASS ===`
- 时间：2026-12-02 13:41–13:52（约 11 分钟）
- 原始日志：`docs/round13/p0-freeze.log`
- 机器可读证据：`docs/baseline/p0-gate-results.json`（门禁脚本每次运行会覆写）
- 结论：基线干净，可作为本轮四路改造的对照。任何一路完成后若门禁转红，责任在该路的集成改动，不在基线。

### 本轮门禁目标

- 套件数由 30 增至 **≥34**（新增：merge 原生、split 原生、library 原生、voiceprint 筛选执行链）。
- 四条原生链路的真实 ffmpeg 用例须进 P0 套件，不允许只跑 mock。
