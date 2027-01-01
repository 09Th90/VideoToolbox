# 历史校准数据与多游戏双库补齐报告

- 日期：2027-01-01
- 仓库：`D:\Agent Work\软件开发\视频工具箱-TypeScript`（分支 `main`）
- 执行前试算报告：`docs/kb-history-backfill-plan-report.md` / `.json`（dry-run 生成，不写库）
- 落库前完整备份：`userData/backups/pre-history-backfill-20270101-164246/`（含 `kb/` 全树、根壳 JSON、`library-manifest.json` 与 sha256 清单）
- rejected/pending 与数据库冲突清单归档：`userData/backups/history-backfill-archive/`（`excluded-rejected-pending.json`、`db-conflicts.json`）

## 1. 落库后总规模

`python kb/manage.py verify --json` → `ok=true`、`errors=[]`（23 个校准库、24 个知识库 scope 索引一致、13 个侧车 SQLite 完整性通过）；60 个 SQLite 文件均已 `wal_checkpoint(TRUNCATE)` 落盘并通过 `integrity_check`。

### 校准库词条（`kb/calib/<scope>/calib.sqlite`，`candidates` 表）

- 按 scope 库累加行数 **14,063**（去重合并口径 **13,955**；跨 scope 同名 key 重叠 **108** 个，约占 0.77%，来自通用词跨主题重叠，`kb_lookup` 按目标 scope 库检索互不干扰）。
- `confirmed` **801** 条，`candidate` **13,154** 条。
- 与补齐前相比：校准 scope 从 1 个（`wuthering-waves`）扩展到 **23 个**，词条总量从 1,532 条增长约 8.2 倍。
- 为什么大量是 `candidate`：`kb_glossary` 与 `vt_calib_kb` 预取只注入 `confirmed`，因此大批量词典/实体变体落 `candidate` 后可被 `kb_lookup` 正常检索（且检索排序里 `candidate` 优先返回），但不会涌入自动热规则；如需人工确认某批词条转正，可用既有 `calib_kb_promote` 或小工具逐批晋升。
- `confirmed` 从 376 增至 801 的来源：原库 376 条全部保留不动；新增 398 条来自 `data/refs/ww40_main_ko_part1_terms.tsv` 带官方出处的韩→中基准术语（韩文错形不会误撞中文通用语境），另约 27 条来自历史快照中原本 `confirmed` 但当前库缺失的词条（保留其原状态并记录来源）。

| scope | 名称 | 词条总数 | confirmed | candidate |
|---|---|---:|---:|---:|
| `wuthering-waves` | 鸣潮 | 8,833 | 801 | 8,032 |
| `endfield` | 明日方舟：终末地 | 2,392 | 0 | 2,392 |
| `arknights` | 明日方舟 | 1,566 | 0 | 1,566 |
| `pgr` | 战双帕弥什 | 236 | 0 | 236 |
| `tga-awards` | TGA 游戏大奖 | 179 | 0 | 179 |
| `multi-game-ost` | 综合手游OST | 137 | 0 | 137 |
| `react` | 音乐点评 | 101 | 0 | 101 |
| `pbz` | 影之刃零 | 87 | 0 | 87 |
| `gacha-mix` | 抽卡游戏综合话题 | 70 | 0 | 70 |
| `limbus-company` | 边狱公司 | 64 | 0 | 64 |
| `ff14-rs` | 最终幻想：共鸣（FFRS） | 62 | 0 | 62 |
| `honkai-star-rail` | 崩坏：星穹铁道 | 53 | 0 | 53 |
| `reverse-1999` | 重返未来：1999 | 47 | 0 | 47 |
| `ssv` | 星之救援者 | 35 | 0 | 35 |
| `silver-palace` | 白银之城 | 32 | 0 | 32 |
| `where-winds-meet` | 燕云十六声 | 32 | 0 | 32 |
| `morimens` | 忘却前夜 | 31 | 0 | 31 |
| `zelda` | 塞尔达传说 | 30 | 0 | 30 |
| `girls-frontline-2` | 少女前线2 | 19 | 0 | 19 |
| `pokemon` | 宝可梦 | 17 | 0 | 17 |
| `zh-only` | 中文行专属 | 16 | 0 | 16 |
| `bnb` | 不完全燃烧（Burn Nor Blaze） | 16 | 0 | 16 |
| `ff14` | 最终幻想14 | 8 | 0 | 8 |

### 侧车整行终稿库（`kb/sidecars/<scope>.sqlite`）

- 共 **13 个 SQLite**，收纳全部 **77 份侧车、124,708 行**（解析后行数与原 TSV 数据行一致；77 份签名 `(cues, first, last)` 100% 相符、SHA-256 与 `tools/library-manifest.json` 100% 相符）。
- 原始 TSV 保留在 `data/calib_sidecars/` 未改动；侧车按 scope 分库保存，`sidecar_files` 记文件名/mode/首末 cue/sha256/源片名，`sidecar_rows` 存整行终稿（支持 `\n` 转义展开的双行式；`endfield_endgame_cc2_20261116.tsv` 的 22 行 `旧文\t新文` 三列工作表单独标 `text_kind='old-new'`，同时存 `source_text` 与终稿 `text`）。
- 分 scope 分布：鸣潮 45 份 81,575 行、明日方舟 9 份 11,416 行、终末地 7 份 3,297 行、抽卡游戏综合话题 3 份 4,809 行（含 `gachasame` 与 2 份 `gacha_*`）、不完全燃烧 5 份 3,254 行、白银之城 1 份 10,056 行、TGA 1 份 5,805 行、边狱公司 1 份 1,585 行（Limbus×方舟联动）、重返未来1999 1 份 1,099 行、忘却前夜 1 份 841 行、战双 1 份 410 行、燕云十六声 1 份 343 行（`wwm` 实为燕云十六声，已纠正原 `wuwa-wwm` 误映射）、英雄联盟 1 份 218 行（K/DA《VILLAIN》）。

### 知识库小 wiki（`kb/wiki/<scope>/`）

- 从 1 篇（仅《环境与工具笔记》）扩展到 **236 页 / 约 237,274 字 / 24 个 scope**，Markdown 源文件与每 scope `wiki.sqlite` 索引完全一致。
- 内容构成：
  - 按游戏与类别分卷的官方实体词条页（整理自引擎 `_kb_view()` 5,426 个官方实体的 `canonical/en/ja/ko/aliases/parent/note`），单页正文控制在约 9,500 字以内自动分卷（一、二、…）；
  - 14 个有侧车的 scope 的《历史终稿侧车索引》页；
  - 按 scope 划分的 8 组 `sidecar_only` 高风险语境词说明页（明确标注“禁作全局裸键”，只进知识库说明，不进 `candidates`）；
  - `project/hermes-calib` 新增《历史校准资产迁移总览》页；原《环境与工具笔记》页原样保留。

## 2. 数据来源与隔离清单

- 合并纳入：
  - `pre-merge` 备份下 5 份快照（1,165 / 1,478 / 1,494 / 1,494 / 1,533 条，原文件未改）；
  - `data/calib_sync_kb_base.json` 391 条（原先 JSON 基线按 `entry.mode='bi'` 过滤，在非 `bi` 模式下查不到；现已并入 SQLite 后可被对应 scope 查到）；
  - `视频工具箱-校准库-v4.26.1.zip` 内 JSON（接受非 rejected 的 252 条）；
  - 同步日志 `applied.json` + `local_log` + `inbox`（1,164 条原始 upsert 操作归一为 401 条唯一操作，接纳 399、过滤 2）；
  - 分仓 `pre-kb-split` 只读差集核对（`calib_kb.sqlite` 1,532 条已全部在库，根 JSON 0 条）；
  - 官方基准表 `ww40_main_ko_part1_terms.tsv`（接受 398、跳过 2 行长度不足/无效行）；
  - 引擎 `engine/src/calib_core/data/*.py` 的 36 张 `_TERMS` 词典与实体变体（合并去重后统一落 `candidate`，剔除自映射、重复与短通用重叠）。
- 未激活但已保全/说明的数据：
  - `rejected` **346 条**（全部来自 zip 旧库）：不进 `candidates`，原件保留在 zip 与各快照中，完整清单另存 `userData/backups/history-backfill-archive/excluded-rejected-pending.json`；
  - `sidecar_only` **8 组**高风险通用词：不进 `candidates`，写入知识库语境参考页；
  - 过滤项（不进 `candidates`）：`KB_INJECT_BLOCKLIST`（16 个黑名单键）、退役键（`笛卡尔`、`信信`）、空词/自映射、去空白后 `<2` 字的错形、`>30` 字句级片段（具体每表计数见 `kb-history-backfill-plan-report.md` 的 `_TERMS` 过滤表）；
  - 旧 `userData/calib-memory.jsonl`（1,422 条 L0/L1 旧 cue 级记忆）保持原位归档，未混入词条表。
- 冲突裁决：`wuthering-waves` 库合并时有 1 条同错形不同正形冲突（保留高优先级原记录并把另一正形记入 `alts`，绝不覆盖原 `confirmed`），已记录在 `userData/backups/history-backfill-archive/db-conflicts.json`。

## 3. 代码与运行链路改动

1. `tools/python/calib_library.py`：补全 23 个 scope 映射和中文显示名，纠正 `wwm`（燕云十六声）与 `wwoc`（综合手游OST）原先误归鸣潮的问题；既有 `bi/endo/ak/pgr/ffrs/ff14` 等映射保持原样。
2. 新增 `tools/python/calib_sidecar_store.py`：侧车独立 SQLite（WAL、`busy_timeout=10000`、`BEGIN IMMEDIATE`、按文件 SHA-256 幂等跳过、原子替换与只读检索）。
3. `kb_lookup` 扩展（`tools/python/calib_tools/kb_tools.py` 与 `tools/python/calib_mcp_server.py`）：
   - 新增可选 `scope`（指定 scope 库或 `"all"` 跨全部 scope）和 `sidecar`（`{file?, cueIndexes?, text?, limit?}`）参数，对应返回独立的 `sidecarMatches`；
   - 工具总数仍为 **31**；`inputSchema` 同步更新；不传新参数时行为与之前完全一致；侧车整行永不混入词条 `matches`。
4. `kb/manage.py`：
   - 修复原 `backup`/`restore` 不互逆的缺陷（原 `restore` 会找不存在的 `calib_kb.sqlite` 并删掉 `kb/`）：现在备份带 sha256 清单，恢复先校验哈希、经临时目录原子替换；同时保留对旧 `pre-kb-split` 格式备份的兼容恢复；
   - `stats`/`verify` 纳入侧车库，`verify` 额外做侧车 `integrity_check` 与 meta 计数核对；新增 `sidecars` 与 `sidecar-search` 命令。
5. `engine/src/calib_core/data/modes.py`：61 个 `*_OVERRIDES_SRC` 原先硬编码指向旧 Python 仓库 `D:\Agent Work\软件开发\视频工具箱\...` 或 `g:\SOLO工作\...`，统一改为 `_calib_sidecar_local_path()` 解析本地 `data/calib_sidecars/`（支持 `VT_CALIB_SIDECAR_DIR` 覆盖）。已用 `engine/scripts/dev/build_calib_monolith.py` 重建 `engine/subtitle_calib_merged.py`（`--check` 通过），并同步仓库根 `subtitle_calib_merged.py`（根副本此前已落后于 `engine/src`，本次一并同步为同一份字节内容，既有术语内容与替换规则未改）。
6. 预设与技能说明：`hermes-preset/vt-calib/skills/calib-subtitle/SKILL.md` 补充 `kb_lookup` 新参数说明并用受管标记块包裹；`bridge/preset_seed.py` 在非首次播种时只同步该受管块，绝不覆盖模型对 `SKILL.md` 其余部分的自沉淀修改（有单测覆盖）。预设 README 单库描述已更新为双库多 scope。
7. `tools/library-manifest.json` 的 `candidateDb` 实际 scope 列表/计数/指纹/字节与 wiki 统计已同步更新；`sourceBaseline` 与历史迁移记录保持不变；根 `subtitle_learned_kb.json` 仍是 560B 最简壳。

## 4. 幂等与测试门禁结果

- 正式 `--apply` 幂等实测：连续第二次/第三次运行时，`sidecarUpserted=0`、`sidecarSkippedSameHash=77`、235 页 wiki 全部 `unchanged=235`、所有 scope `netNewKeys=0 / existingRowsUpdated=0`，**全部 60 个 `kb/` 下 `.sqlite`/`.md` 文件 SHA-256 变化数为 0**。
- 一次过程异常如实说明：首次执行第二次 `--apply` 时，PowerShell 管道重定向下的子进程曾一次性以 `3221225477`（0xC0000005）异常退出，标准输出缓冲丢失；事后立即检查 `wuthering-waves` 库 `integrity_check=ok`、`meta` 时间戳仍为第一次正常提交时间，无半提交数据。随后以 `python -u -X faulthandler` 与 Python 子进程连续复跑 3 次均正常退出（code=0）且结果字节级幂等，未再复现该异常。
- 自动化测试：
  - `tools/tests` Python 单测：59 个全 PASS（含新增侧车库、迁移幂等/过滤/冲突保护、`kb_lookup` scope/sidecar 子进程验证、`manage` backup→restore roundtrip、`preset_seed` 受管块保护模型自沉淀）；其中 `test_vt_calib_kb_provider.py` 两处原先写死 `(1532,376)` 和依赖首行未 strip 字符串的脆弱断言已改为与生产数据规模解耦的独立哨兵断言。skipped=1 为原仓库迁移前备份不在仓内时的既有跳过项。
  - `tools/python/tests` Python 单测：21 个全 PASS。
  - `npm run typecheck`：通过（exit 0）。
  - `npm run build`：通过（exit 0）。
  - `npm run test:ipc`：18 条目 PASS。
  - `npm run gate`：7 条目 PASS（含 `check-calib-monolith` CHECK OK）。

## 5. 真实 MCP stdio 抽验（不起模型作业、零额外模型 token 消耗）

以生产环境变量（`VT_DATA_ROOT`、`VT_KB_ROOT`、`VT_PYTHON_ROOT`）启动 `tools/python/calib_mcp_server.py` 走 stdio JSON-RPC：

- `tools/list` 返回 31 个工具，`kb_lookup` schema 包含 `scope` 与 `sidecar`。
- 8 个新 scope（`arknights`、`endfield`、`pgr`、`reverse-1999`、`morimens`、`silver-palace`、`ff14-rs`、`tga-awards`）各抽 2 个已知错形用对应 `mode` 调 `kb_lookup`，**16/16** 命中目标正形（例如 `mode='reverse1999'` 查 `伊索德` 命中 `伊索尔德`、`mode='pgr-en'` 查 `涅槃` 命中 `涅缇娅` 等）。
- `sidecar` 精确取行验证：`reverse1999_concert_zh.tsv` 的 cue 1/2 返回 `这是真的吗？重返未来的音乐会？天啊。` / `没想到真有这一天。`；`ak_cc5_891_override.tsv` 的 cue 2 返回 `来，我们试试吧。`。
- `wiki_search` 用 `scope='morimens'` 能命中新增的忘却前夜官方词条分卷页。
- 管理脚本验证：`python kb/manage.py sidecars` / `sidecar-search --file reverse1999_concert_zh.tsv --cues 1,2` 可直接查询；`stats` 同时展示词条与侧车规模。

## 6. 回退命令

```powershell
# 完整恢复到本次补齐前的 kb/、根 JSON 与 library-manifest.json（会先校验备份 sha256）
engine\tools\python\python.exe -B kb\manage.py restore --from userData\backups\pre-history-backfill-20270101-164246 --yes

# 代码回退（按提交顺序反向 revert）
git revert <报告提交> <库数据提交> <代码工具链提交>
```
