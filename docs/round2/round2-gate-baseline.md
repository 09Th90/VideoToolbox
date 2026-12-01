# 第二轮门禁基线（可重复扫描）

- 工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 最近扫描时间：**2026-11-27T17:38:03.516+08:00**（第二轮设置集成交付前复扫）
- 命令：`node tools/gates/check-blocks.mjs --root . --json`
- 结果：**21 violations / 4 files**，退出码 1（有红灯，符合预期）
- 原始输出：`logs/final-gate-scan.json`、`logs/final-gate-scan.txt`
- 上一快照：`logs/gate-settings-after-20261127.json`（本轮集成中扫描，同为 21 / 4；设置规则两项均为 0）
- 第一轮快照：`docs/round1/gate-baseline.json`（24 / 6）

> 本文件记录的是“本次扫描快照”，不是永久验收阈值。下一轮应重新记录扫描时间、数量和差异原因；不要把历史数字（24、23、21）当成固定门槛。

## 当前规则分布

| 规则 | 数量 | 说明 |
|---|---:|---|
| `sibling-page-import` | 0 | — |
| `renderer-node-electron` | 0 | — |
| `bare-ipc` | 8 | 窗口控制 4 通道 × 主进程/preload 各 4 处；既有技术债 |
| `missing-feature-json` | 0 | — |
| `invalid-feature-json` | 0 | — |
| `page-too-large` | 0 | — |
| `page-bridge-bypass` | 13 | 字幕页直连 `window.api / window.filePath`；既有技术债 |
| `settings-dual-write` | 0 | 新增规则；生产源码无第二配置源 |
| `settings-secret-leak` | 0 | 新增规则；生产源码未发现明显密钥外泄 |
| **合计** | **21 / 4** | 4 个文件：`src/main/index.ts`、`src/preload/index.ts`、`TaskPane.tsx`、`useSubtitleWorkspace.ts` |

## 历史数量与差异原因

| 阶段 / 证据 | 数量 | 差异原因 |
|---|---:|---|
| 第一轮报告口径 | 24 / 6 | 历史基线；`SettingsPage.tsx` 640 行触发 `page-too-large`，兼容层触发 `sibling-page-import` / `page-bridge-bypass` |
| `logs/gate-before.json`（15:08） | 23 / 5 | settings 已拆成积木，`page-too-large` 由 1 → 0；`sibling-page-import=1`、`page-bridge-bypass=14` 仍在 |
| `logs/gate-round2-before.json`（16:10） | 21 / 4 | 删除 library 兼容层 `pages/LibraryPage.tsx`：`sibling-page-import` 1 → 0、`page-bridge-bypass` 14 → 13；`bare-ipc=8` 不变 |
| `logs/gate-round2-settings-rules.json`（16:19） | 22 / 5 | 首次加入两条新规则；`src/main/ipc/ipc-registry.test.ts` 的测试文案含 `ai_config.json`，被 `settings-dual-write` 误报 1 条 |
| `logs/gate-round2-settings-rules-v2.json`（16:37） | 21 / 4 | 新规则扫描排除 `*.test.ts` / `*.spec.ts` 等测试文件；误报消失，`settings-dual-write` / `settings-secret-leak` 生产项均为 0 |
| `logs/gate-round2-final-scan.json`（16:43） | 21 / 4 | 设置 schema 增加 `dirs.dataRoot` 与顶层 `dataRoot` 补丁后复跑；门禁计数不变，仍全部是既有 `bare-ipc=8` + `page-bridge-bypass=13` |
| `logs/gate-round2-rescan-20261127-164852.json`（16:48，交付前复扫） | 21 / 4 | 设置/密钥/IPC 测试与 Electron 冒烟均通过后复扫；未改扫描范围，数量不变；新增两条规则的生产计数仍为 0 |
| `logs/final-gate-scan.json`（17:38，第二轮设置集成交付前） | 21 / 4 | 新增 Python 根自动发现、`config:set` 所有权拒绝、设置页清除密钥入口与真实 Python 测试后复扫；`settings-dual-write=0`、`settings-secret-leak=0`，红灯仍是既有 `bare-ipc=8` + `page-bridge-bypass=13`，未新增白名单 |

结论：
- 24 → 23 是 settings 页面拆分的结果，不是本轮引入；
- 23 → 21 是 library 兼容层清理的结果，不是为过门禁扩白名单；
- 21 → 22 → 21 只涉及“新规则遇到测试文本误报 → 排除测试文件”，没有改既有 7 条规则的语义；
- 当前 21 条全部是既有红灯，本轮未修业务红灯。

### 与第一轮快照的逐规则差异

| 规则 | 第一轮 24/6 | 本轮 21/4 | 差异 |
|---|---:|---:|---:|
| `sibling-page-import` | 1 | 0 | -1 |
| `renderer-node-electron` | 0 | 0 | 0 |
| `bare-ipc` | 8 | 8 | 0 |
| `missing-feature-json` | 0 | 0 | 0 |
| `invalid-feature-json` | 0 | 0 | 0 |
| `page-too-large` | 1 | 0 | -1 |
| `page-bridge-bypass` | 14 | 13 | -1 |
| `settings-dual-write` | 未纳入（第二轮新增） | 0 | 规则新增后生产计数为 0 |
| `settings-secret-leak` | 未纳入（第二轮新增） | 0 | 规则新增后生产计数为 0 |
| **合计** | **24 / 6** | **21 / 4** | **-3 / -2** |

差异全部来自前序的 settings 页面拆分与 library 兼容层清理：旧 `SettingsPage.tsx` 不再触发 `page-too-large`，旧 settings 兼容 import 不再触发 `sibling-page-import`，旧 library 页面不再贡献 1 条 `page-bridge-bypass`。第二轮设置集成本身没有增加或减少任何既有红灯，也没有扩大白名单。

## 新增规则的语义（未改既有 7 条）

### `settings-dual-write`

- 设置字段唯一写回：`settings:patch → services/settings.ts → Python stdin`；
- 未迁分区才允许 `config.save`；
- 禁止设置积木直连 `config:set`、直接写文件、出现 `ai_config.json` 第二配置源；
- 扫描范围：生产 `src`（排除测试文件）+ 设置积木 + 主进程设置服务/处理器。

### `settings-secret-leak`

- 密钥不得进入：argv、返回值、stdout、stderr、异常消息、日志；
- **stdin 是唯一允许的密钥传输通道**，不作为泄漏判红；
- 扫描范围：设置积木、`services/settings.ts`、`ipc/features/settings.ts`、旧 config 服务/处理器。

## 自测（只验证夹具，不替代工程扫描）

- `npm run test:blocks:self` → `SELF-TEST PASSED`，10/10：
  - 8 个既有夹具各自只触发对应规则；
  - `settings-dual-write` 夹具（页面 `configSet` + 服务写 `ai_config.json`）→ 该规则命中 **4 条 / 退出码 1**；
  - `settings-secret-leak` 夹具（`values.ai.key` 进入 console/stdout/stderr/argv/异常）→ 该规则命中 **5 条 / 退出码 1**。
- 负向夹具单扫证据：`logs/fixture-dual-write-scan-20261127-164827.json`、`logs/fixture-secret-leak-scan-20261127-164827.json`；两者均只触发目标规则，未混入其他规则。
- 自测命令不会扫描真实工程；工程扫描单独由 `test:blocks:scan` 执行。

## 门禁入口约定

| 命令 | 预期退出码 | 用途 |
|---|---:|---|
| `npm run test:blocks:self` | 0 | 只验证夹具；任一夹具预期不符 → 1 |
| `npm run test:blocks:scan` | 0（无红灯）/ 1（有红灯） | 扫描真实工程；JSON 输出到 stdout |

`test:blocks:scan` 当前返回 1 是事实，不是脚本失败。后续比较应看“数量是否增加、规则分类是否新增、差异原因是否记录”，而不是把 21 或 24 当成固定门槛。

## 复现方式

```powershell
cd "D:\Agent Work\软件开发\视频工具箱-TypeScript"
npm run test:blocks:self
npm run test:blocks:scan
# 建议把输出重定向到带时间戳的新日志，而不是覆盖本基线：
# node tools/gates/check-blocks.mjs --root . --json > docs/round2/logs/gate-<YYYYMMDD-HHMM>.json
```
