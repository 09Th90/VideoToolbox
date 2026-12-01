# G7（P7 评测/学习/安全/性能）报告

- 日期：2026-12-01
- 命令：`npm run gate:g7`
- 结果：**G7 PASS 6/6**（`docs/gates/g7-results.json`）

## 评测结果（Mock，非真实 LLM 质量结论）

| 指标 | 首轮 | 次轮 |
|---|---:|---:|
| 片源 | 15（黄金语料） | 15 |
| cue | 1010 | 1010 |
| 采纳 cue | 34 | 0 |
| 拒绝 cue | 32 | 0 |

- 次轮返修指标归零来自“记忆里有已采纳文本即跳过、拒绝项不重试”的确定性 mock 策略，只证明链路可观测，不代表真实翻译质量。
- 拒绝原因聚类：`ENGLISH_LINE_LOCKED` 32；规则候选写入 `docs/eval/rule-candidates.json`，状态全部 `pending-human-review`，不自动生效。
- A/B（`docs/eval/g7-ab.json`）：`A-accept-reject` 采纳 10 / 拒绝 9；`B-marker` 采纳 19 / 拒绝 0；文件内明确标注 `provider: mock`、无真实 key。
- 真实 LLM 端点/密钥未接入，真实 3 片源 A/B 仍待用户提供 key 后补跑。

## 安全

`test:security` 3/3：

- SSRF：`127.0.0.1`、`localhost`、`169.254.169.254`、`[::1]`、`file://`、userinfo 绕过全部拒绝。
- 路径：`calib_finalize` / `calib_verify` 只能写/读源目录或会话工作目录；越界路径拒绝且不落盘。
- 畸形入参：缺文件、非 SRT、`maxCues=NaN`、`changes=not-array` 返回错误不崩溃。
- 子进程不经过 shell；Cockpit / 作业 / 评测源码无硬编码密钥。

## 性能

`test:perf`：1000 cue / 25 chunk / 全链路 **699 ms** / Node RSS 峰值 **62.5 MB**（门禁 < 500 MB）。

## 黄金回归

- `test:calib` 17/17，12 模式 + bi/CRLF/fix-en/endo 全部与直接 Python 引擎一致。
- `golden:check` 15 样本、12/12 模式覆盖、无哈希漂移。
- 20 个真实片源 2882 cue 结构等价（`test:real`，G8 复跑）。

## 偏差与待确认

- 无真实 LLM key：评测与 A/B 为 mock，不能作为模型质量结论。
- G7 要求的“1 次人工抽检”尚待用户确认；自动结构抽检（时间轴/英文行/verify）已通过。
