<!-- @version 4.22.5 -->

# VT-CalibAgent v3 — W8 收口验收归档（plan v2 §13 / §8.5）

日期：2026-12-03 · 环境：本地 Windows / Node 24.22.3 / pwsh 7.6.4 · 计划：plan v2（hash bf5d0e5e…）

## §13 验收清单（逐条勾选）

- [x] **采优补劣**：Z1–Z10 / D1–D9 落点 = `packages/agent-core`（常驻网关/runtime/policy/telemetry）、`packages/calib-memory`（digest/跨轮交接）、`packages/calib-learning`（沉淀/promote/dream，自补 Z4/Z5）、`packages/calib-context`（预算/裁剪/spill）、`packages/calib-rounds`（轮次驱动器）。测试：test:agent-core 10、test:agent:gateway 10、test:calib:memory 6、test:calib:digest 4、test:calib:context 3、test:calib:learning 6。
- [x] **API/MCP 重构**：LLM 不再逐次 spawn Python（`LlmGateway.complete/stream/preflight` + 错误分类 + redact）；MCP 壳委托权威引擎（`python/calib_mcp_server.py` + `calib_engine_adapter.py`，21 工具与 shared 契约逐项 parity）；glossary 非空接地（marker/delegate 热规则）；证据工具真实可用且带 SSRF/白名单闸。测试：test:calib:mcp 4、test:calib:schema 1、test:calib:delegate 7、test:security:v3 3。
- [x] **两轮精校 + 一轮总结**：R1/R2/SUMMARY 预设独立版本化（presetVersion 1.0.0）；R2 以 r1_out 为起点 + prev_changes 注入、不回退 R1；SUMMARY 只读 map-reduce 产 summary.json（title/tags≤10/chapters 8–20/segments10/术语建议/blockers）。测试：test:calib:rounds 6、test:calib:summary 5、test:host:summary 1、test:eval:v3（两轮+总结黄金用例）。
- [x] **4h 超长上下文**：3200 cue 无 OOM + 单块 ≤ 窗口 60%（test:calib:longrun 1）；4800 cue（4h）Host 常驻 RSS 峰值 176.5MB < 500MB（test:perf:v3 1）；digest 跨块/跨轮保真；预算裁剪 + spill 生效（test:calib:context 3、test:calib:usage 2）。
- [x] **不串**：重放原始/一校产物跳过 R1、同名不同内容新谱系、手改 revision fence（test:calib:registry 17、test:calib:rounds 6）；A/B 交错零污染（test:calib:memory 6 + test:host:chaos 2 并发谱系产物与单跑逐字节一致）；旧 text_hash/旧 chunk_id 提交被拒（memory 隔离用例）。
- [x] **不新开页面**：全部 UI 在字幕校准板块内（CalibPane 内联 v3 区/总结卡）；flag 关 v2 逐字节不变（Electron mode=0 PASS）。
- [x] **铁律**：序号/时间轴/空行/换行/BOM/CRLF 零改动、非 fix-en 英文行 0 改动 —— 20 片源逐片 invariants 全绿 + 黄金语料 hash 可复现（test:eval:v3）、Electron 四形态时间轴/源 hash 断言。

## W8 退出门禁（§8.5）

| 套件 | 结果 |
|---|---|
| test:calib:learning（沉淀游标/判据、promote 0.85 闸、dream 节流/聚类/衰减/锁） | 6/6 |
| test:calib:promote（权威库原子写/回滚/去重/已 confirmed 跳过） | 2/2 |
| test:host:kb（轮尾沉淀不入库 + 显式 promote + dream 节流 端到端） | 1/1 |
| test:eval:v3（20 片源回归 + 两轮+总结黄金端到端） | 2/2 |
| test:security:v3（SSRF 域白名单/注入 role:tool/密钥 redaction 全链路） | 3/3 |
| test:host:chaos（取消竞态不复活 + A/B 交错零污染） | 2/2 |
| test:perf:v3（4h Host RSS<500MB + 分块粒度 + 用量报表核对） | 1/1 |
| test:host:calib:electron（mode 1 / settings / rollback / 0） | 4/4 PASS |
| 全量回归 31 套件（含 settings 四套件、workspace 依赖图 0 违规） | 全绿 |

聚合复跑：`npm run gate:w8`（串行，归档 `docs/gates/w8-results.json`）。
回滚演练：`docs/release/rollback.md` §v3 W8.4（PASS）；灰度梯：`docs/release/gray-release.md` §v3。

## 本轮明确不做（留痕）

- **默认开（default-on）与旧 CalibJobService 门面移除**：热回滚演练已 PASS，但默认开需 beta 真实用户样本 + 人工抽检（gray-release.md 退出条件），本轮保持缺省关；门面移除留待后续发布窗口。
- **真实端点 A/B**：仍待密钥（v2 遗留）；本轮以 stub summarizer / mock proposer 门禁为准，不假装完成真实端点评测。