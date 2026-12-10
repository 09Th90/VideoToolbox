<!-- @version 4.22.5 -->

# 校准库同步记录（Python 工程 → TS 工程）

- 日期：2026-12-01
- 来源：`D:\Agent Work\软件开发\视频工具箱`
- 目标：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 同步时源库指纹：`D5291972820891D19F46FC8CAB348BABDEEB55BDB7AE9B3389F4809F2E29CF24`（383,901 B，mtime 2026-12-01 15:50:27）

## 1. 同步清单

| 相对路径 | 类型 | 大小 | SHA256 |
| --- | --- | ---: | --- |
| `subtitle_learned_kb.json` | 学习库主文件 | 383,901 B | `D5291972…2E29CF24` |
| `data\calib_sync_kb_base.json` | 远端比对基线库 | 220,247 B | `57BEE91C…12AE3B3EC` |
| `data\calib_sync_base.py` | 基线合并/校准脚本 | 2,348,337 B | `2181C6C2…09D8B9E` |
| `data\calib_sidecars\` | 人工覆盖表 28 个 `.tsv` | 1,223,581 B | 逐文件哈希校验全部一致 |

库结构核验：`version=1`、`candidates=582`、`archive_import_20261201=5`，JSON 可正常解析。

## 2. 运行时读取规则（未改动）

v2 的 Python MCP `kb_lookup` 读取顺序为：

1. 环境变量 `VT_CALIB_KB`
2. 环境变量 `VT_LEARNED_KB`
3. `<VT_PYTHON_ROOT>\subtitle_learned_kb.json`

安装版默认把 `VT_PYTHON_ROOT` 指向用户选择的 Python 引擎根，因此**仓库根这份副本不会自动被安装版读取**，它作为数据资产/基线保留；若要强制走仓库这份，设置 `VT_CALIB_KB` 指向它即可。安装包（`installer/build.ps1`）当前只打包 `calib_core` 代码快照，不打包 KB。

## 3. 未同步项及原因

| 项 | 原因 |
| --- | --- |
| `data\calib_sync\`（config/applied/pushed_ids/local_log/38 MB 日志） | 属本机客户端身份与同步进度；源 `client_id=f8bed935…`，TS 已有自己的 `client_id=fdd26e38…`，直接合并会互相踩增量 |
| `data\calib_sync_remote\`（镜像、archive、vp_inbox） | 远端收发箱，含声纹收件箱 `vp_inbox`，不属校准库本体 |
| `data\entities\`（16 个评测集，2.67 MB） | 属评测语料而非校准运行库，需要时另行同步 |

## 4. 执行事故与恢复（如实记录）

首次复制误用了目录级 `/E` 模式，把源工程根层整体向 TS 工程根写入，触发约 2 分钟后被中止。影响与处置：

- **已删除**误复制的根层 32 个文件（`SKILL.md`、`AGENTS.md`、`CLAUDE.md`、`subtitle_calib_merged.py` 及 `.bak`、学习库 `.bak`、各校准报告、`LICENSE`、`requirements.txt`、`nul` 等），删除前逐一核对与源文件哈希一致。
- **`.git` 被源仓库覆盖**：HEAD 已指回 `refs/heads/arch/v2`（`d7e21d5`），index 已用 `git reset --mixed HEAD` 重建；`git fsck` 仅剩悬空对象（正常）。`arch/v2` 4 条提交与 reflog 完好。
- **`.gitignore`、`README.md` 被源版本覆盖**：已恢复为 `arch/v2` 版本（201 B / 12,056 B；比事故前工作树各多 15 B / 149 B，应为 12:47 提交时的更新）。
- **业务代码未受损**：对 `docs/`、`installer/`、`python/`、`data/`、`contracts/`、`packages/`、`tools/` 逐文件做「mtime + 大小 + SHA256」比对源工程同名文件，命中 0 个，确认未被覆盖。
- **残留影响**：`.git/logs/HEAD` 与 `.git/index` 的原始记录被源版本覆盖，事故前均为未暂存修改（无 staged 内容），无暂存状态丢失；`.git/objects` 混入源仓库对象，仅增大体积，可用 `git gc` 清理。

## 5. 当前 git 状态

- 分支：`arch/v2`，HEAD `d7e21d5`。
- 工作树：已跟踪改动 104 项（101 修改 / 3 删除）；未跟踪 82 项，其中本次同步新增 4 项（`subtitle_learned_kb.json`、`data/calib_sidecars/`、`data/calib_sync_base.py`、`data/calib_sync_kb_base.json`）与本文档 1 项，均未提交。
