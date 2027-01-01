---
name: calib-subtitle
description: 用 vt_calib 工具面把一份 .srt 字幕逐块校准为校准稿：打开会话、分块、逐块取上下文、校验并提交改动、定稿、验证。
version: 1.1.0
---

# 字幕校准（calib-subtitle）

本技能驱动一次完整的字幕校准作业。

工具在 Hermes 中注册为 `mcp__vt_calib__<工具名>`，例如 `mcp__vt_calib__calib_session_open`、`mcp__vt_calib__calib_plan`。下文为便于阅读省略前缀，写 `calib_session_open` 等，实际调用请使用带前缀的完整工具名。所有工具返回 `structuredContent.data` 为结构化结果；`isError=true` 时看 `data.errors`。

## 作业输入

作业消息里会给出：

- **源字幕文件**（sourcePath）：`.srt` 绝对路径
- **校准轮次**（pass）：`1` = 一校（默认），`2` = 二校（输入为一校产物）；具体口径见 SOUL 的「一校口径」「二校口径」
- **片源模式**（mode）：模式 key，如 `bi`、`endo-bi`、`wuwa-ko`
- **输出路径**（outPath，可空；为空时定稿写到会话工作目录下的 `<源文件名>.calib.srt`）
- **工作目录**（workDir）
- 选项（若给出）：`fixEn`（修正英文/参考行）、`report`（生成改动对照报告）、`statsOnly`（仅统计术语命中，不写输出文件）、`maxCues` / `maxChars`（分块预算）、`style`（`term` / `rewrite` / `smart`，默认 `smart`）、`音画证据`（开启且找到源媒体时给出 `mediaPath`）、`集群模式`（多参考模型建议，主模型仍唯一执行）

## 步骤

1. **打开会话**：`calib_session_open`
   - `sourcePath`、`mode` 必填；`workDir` 传作业给的工作目录
   - `engine: "delegate"`（委托权威引擎做规则、校验、重建）
   - `style` 传作业给的风格（默认 `smart`）
   - 作业提供 `mediaPath` 时一并传入 `calib_session_open({..., mediaPath})`，会话会绑定源媒体
   - 记住返回的 `sessionId`、`cueCount`、`rulesStats`
2. **分块**：`calib_plan` `{sessionId, maxCues?, maxChars?}`
   - 返回 `chunks: [{chunkId, startIndex, endIndex, cueCount, textHash}]`、`planHash`
3. **逐块处理**（按 `chunks` 顺序，不跳过、不合并提交）：
   1. `calib_chunk_context` `{sessionId, chunkId}` → 得到本块 `cues`（每条含 `cueIndex`、`timing`、`lines`）、`glossary`、`kb`、`rulesText`、`validationToken`、`wiki`（命中本块正文的知识库页摘要：`hits[{pageId, title, summary, ...}]` / `count` / `note`）
   2. 按 SOUL 的参考口径判断要改哪些 cue
   3. 需要查证时：
      - `kb_lookup` `{query, mode?, scope?, limit?, sidecar?}`（校准库：专名、术语的「错形 → 官方名」配对；可选侧车参考）
      - `wiki_search` `{query, mode?, scope?, category?, limit?}` / `wiki_get` `{pageId? | title?, mode?, scope?}`（知识库：内置小 wiki 的页面摘要与正文）
      - `web_search` `{query}` / `web_fetch` `{url}`（联网查证；未配置时工具会直接说明不可用）
      - `srt_context` `{sessionId, cueIndex, window?}`（查看邻近 cue 的当前文本）
      - `calib_check_candidate` `{sessionId, cueIndex, text}`（只读预检单条候选改动）
      - `media_audio_evidence` `{startSeconds?, durationSeconds?, path? | sessionId?}`（只读：原版字幕转录链路重转写该段音频；省略 path 时用已绑定源媒体）
      - `media_frame_evidence` `{startSeconds?, path? | sessionId?}`（只读：同源视觉模型描述该时刻画面文字/界面/场景）
      - `decision_ask` `{context, question, type?, options?}`（只读结构化决策参考：choice / noul / score；不可用时返回 `available=false` 与原因，不影响主流程）
   4. 组装 `changes`：`[{"cueIndex": <全局编号>, "text": "<该条改后的全部行>"}]`
      - `text` 是该条 cue 的**完整文本**（中文行 + 英文参考行原样），多行用 `\n` 连接
      - 只放要改的 cue；整块无需修改时用 `[]`
   5. `calib_validate_change` `{sessionId, chunkId, validationToken, changes}`
      - `errors` 非空：按 `violations[].message` 修正（如行数变化、英文参考行被改、cue 不属于本块、空文本）后重新校验
      - `advisories` / `suggestions`：语义与术语参考建议，自己决定是否采纳
   6. `calib_commit_chunk` `{sessionId, chunkId, validationToken, changes, idempotencyKey}`
      - `idempotencyKey` 用稳定字符串，例如 `"<sessionId>:<chunkId>"`
      - 返回 `ok: true` 才算本块完成；返回 `STALE_CONTEXT` 时重新 `calib_chunk_context` 取新 token 再提交
      - 同一块可多次提交（merge 模式），后续提交覆盖同 cue 的文本
4. **定稿**：全部块提交完成后 `calib_finalize` `{sessionId, outPath?}`
   - 返回 `outputPath`、`sha256`、`cueCount`、`changedCues`、`revision`
   - `outPath` 只能落在源文件目录、会话 workDir 内（或流水线工作区），越界会被拒绝
5. **验证**：`calib_verify` `{sessionId, outputPath: <finalize 返回的 outputPath>}`
   - 确认 `ok: true`、`errors` 为空（cue 数、时间轴、英文参考行与源文件一致）
6. **可选终检**：`calib_consistency` `{sessionId}`（跨 cue 一致性）、`calib_audit` `{sessionId}`（残留审计）——只报告、不改产物
7. **收尾**：`calib_session_close` `{sessionId}`（可选）
8. **回报**：用中文给出简短结果摘要——输出文件路径、总 cue 数、改动 cue 数、verify 结果；若某块多次失败或无法继续，说明卡在哪一步并原样引用工具返回的错误信息
9. **二校双库沉淀**（仅二校或明确要求时参考）：已识别的错形→正形可用 `calib_kb_candidates` 提取、`calib_kb_promote` 写入校准库；检索到的游戏 wiki 知识可用 `wiki_upsert` 写入知识库并附来源 URL

## 其他可选工具

- `calib_full_cues` `{sessionId}`：只读返回全量 cues
- `calib_validate_rewrite` `{original, rewritten}`：单条改写的结构校验
- `calib_rollback` / `calib_revision_log` / `calib_materialize`：修订账本回滚、历史、按 revision 物化
- `calib_kb_candidates` `{sessionId}`：从已采纳改动提取学习候选（只产出，不自动入库）
- `calib_meta` / `calib_ping`：片源档案、健康检查
- `calib_kb_promote` `{entries, kbPath?, minConfidence?}`：显式入库；`kbPath` 可省略，省略时按 `entry.mode` 路由到 `kb/calib/<scope>/calib.sqlite`（该 scope 尚无库时自动建库）；显式传 `.json` 路径时写该 JSON 的 `candidates`
- `wiki_upsert` `{title, content, scope? | mode?, category?, summary?, aliases?, tags?, sourceUrl?, sourceUrls?, pageId?, replace?}`：把查证得到的游戏知识写成知识库页（`source_type=model`，来源 URL 记入 `source_urls`；不带 `pageId` 时按标题/别名查找已有页，已有页默认追加，`replace=true` 时替换正文；追加到 `manual` 页时保留 `manual` 并合并 `contributors`）
- `wiki_list` `{mode?, scope?, category?, limit?}`：列出知识库页面

## 校准库与知识库（双库）

- 仓库根 `subtitle_learned_kb.json` 只保留最简壳（`storage` 指针：`libraryRoot: "kb"`、`calibRoot: "kb/calib"`、`wikiRoot: "kb/wiki"`、`candidatesDb: "kb/calib/<scope>/calib.sqlite"`、`candidatesBackend: "sqlite"`；`candidates: {}`；`training_*` 元数据）。不再有 `memory` 分区，也没有 `calib_memory` 工具。
- **校准库**（`kb/calib/<scope>/calib.sqlite`，每个 scope 一个 SQLite，WAL + `BEGIN IMMEDIATE`）：存字幕校准过程中发现的「错形 → 正形」配对（`candidates` 表，`status=confirmed` 为已确认，其余为候选）。`kb_lookup` / `kb_glossary` 合并当前 scope 的校准库与只读基线 `data/calib_sync_kb_base.json`（`source` 指向实际命中的文件）；按 `mode` 查询时只读对应 scope 库。`calib_chunk_context` 的 `glossary` / `kb` 给出本块命中的校准库热规则。
- **知识库**（`kb/wiki/<scope>/**/*.md` + 每 scope `wiki.sqlite` 搜索索引）：内置小 wiki。每页是带 YAML front matter 的 Markdown（`title`、`scope`、`category`、`aliases`、`tags`、`summary`、`source_type`、`source_urls`、`contributors`、`created_at`、`updated_at`）；`wiki_search` 按标题、别名、标签与正文检索并返回摘要，`wiki_get` 取正文，`wiki_list` 列页，`wiki_upsert` 写入（模型写默认 `source_type=model`）。手写页可用 `kb/manage.py wiki-upsert` 维护（`--content-file` 等参数）。
- **自动注入**：外部提供者插件 `vt_calib_kb` 只读渲染系统提示（标识行 `CALIB LIBRARY MEMORY`）：项目笔记（`kb/wiki/project/hermes-calib/**`，预算约 2200 字）+ 校准库概览（各 scope 条数/confirmed/路径）+ 知识库概览（scope/页数）；`prefetch` 命中本轮文本时附带 `CALIB LIBRARY RECALL`（校准库 confirmed 错形→正形）与 `WIKI RECALL`（知识库标题/别名/标签命中）。插件不再提供记忆写工具。
- 知识库索引由 `calib_wiki.py` 在页面新增/修改/删除或索引缺失、页面指纹变化时自动重建；`kb/manage.py stats` / `verify` 可体检整个 `kb/` 目录。

<!-- vt-calib-kb-params:start -->
- `kb_lookup` 可选参数（参数真源以 MCP `inputSchema` 为准）：`scope`（string，指定校准 scope 库如 `arknights`/`endfield`/`pgr`/`reverse-1999`/`morimens`/`silver-palace` 等，传 `"all"` 跨全部 scope 库查词条；省略时仍按 `mode` 映射 scope）；`sidecar`（object `{file?, cueIndexes?, text?, limit?}`，按侧车文件名、cue 序号或文本检索 `kb/sidecars/<scope>.sqlite` 中的历史整行终稿参考，返回在独立的 `sidecarMatches` 字段，不混入词条 `matches`；未传 `sidecar` 时行为与之前完全一致）。侧车整行终稿与历史 `candidate` 词条均为参考信息。
<!-- vt-calib-kb-params:end -->
