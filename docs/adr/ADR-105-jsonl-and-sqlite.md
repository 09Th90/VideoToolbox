<!-- @version 4.22.5 -->

# ADR-105：JSONL 为事实源 + SQLite 为索引；优先 `node:sqlite`

- 状态：Accepted（P0 仅验证 `node:sqlite` 可用性，存储层未实现）
- 日期：2026-12-01
- 关联：D5、P0-T11

## 背景

校准 run 需要“可审计、可回放、可断点续跑”。纯内存状态无法解释每一步为什么改、改了哪些 cue；纯数据库又让用户难以直接查看与 diff。Node 24 内置 `node:sqlite`（WAL 模式）后可去掉 `better-sqlite3` 原生编译负担。

## 决策

- **事实源**：每个 run 一个 JSONL 追加日志（`run.jsonl`），逐行记录 `run.started / step.started / proposal / decision / step.finished / run.finished`，只追加不改写。
- **索引**：`node:sqlite` 维护 `runs / steps / cues / changes` 表，WAL 模式，用于列表、筛选、统计与快速恢复；索引可随时从 JSONL 重建。
- 写路径：先追加 JSONL 并 `fsync`，再更新 SQLite；两者不一致时以 JSONL 为准，启动时做一次校验/重建。
- 暂不引入 `better-sqlite3`；若 `node:sqlite` API 在 Electron 45 内不可用或行为不稳定，再回退。

## 证据

P0 双重验证 `node:sqlite`：

- headless（`stdio-probe.mjs`）：`{ available: true, journalMode: "wal", count: 3, reopenedCount: 3, integrity: "ok" }`。
- Electron 45 内（`electron-host-spike.cjs`）：同样 WAL、插入 3 行、重开校验、`integrity_check` 通过。

诊断入口 `host.sqliteProbe` 由 `VT_HOST_DIAGNOSTICS=1` 控制，默认关闭。

## 后果

- 正面：无原生依赖；用户可直接读 JSONL 审计；索引损坏可重建。
- 负面：双写带来一致性窗口；JSONL 长期增长需要分段/归档策略。
- 约束：JSONL 每行必须是合法 JSON，禁止多行 pretty-print；写失败必须让该 step 失败，不得静默吞掉。
- 待办（P1）：定义 schema 版本与迁移；补 `run.jsonl` → SQLite 重建工具与一致性测试。
