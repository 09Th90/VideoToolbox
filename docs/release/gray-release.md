<!-- @version 4.22.5 -->

# 灰度发布（P8-S8-5）

自 2026-12-01 起，CalibAgent 不再提供独立「驾驶舱」页面；字幕处理 →「字幕校准」直接调用 `window.vt.calibAgent`，旧 `calib:run` 仅保留 main 侧兼容 handler，不再作为 UI 入口。

| 阶段 | 范围 | 进入条件 | 退出条件 |
|---|---|---|---|
| alpha | 内部安装包 / 20 片源回归 | G7 全绿 + 安装版烟测通过 | 连续 3 次真实片源 start→done，无取消残留 |
| beta | 小范围用户 | alpha 无 P0/P1 缺陷 | 2 周无数据损坏、无密钥泄漏 |
| default | 全量 | beta 通过 + 人工抽检确认 | 保留上一版安装包，可整包回退 |

回退：安装上一版安装包即可；卸载重装不删除 `%APPDATA%\视频工具箱` 下的设置、会话和校准作业记录。旧 `calib:run` IPC 仍注册，但当前字幕校准页不再调用它。

> 本轮到 alpha：安装版烟测已通过，beta/default 需要真实用户样本和人工抽检后才能推进。

## v3 Agent 链路灰度梯（W8.4，2026-12-03）

| 阶段 | 开关形态 | 状态 | 进入条件 |
|---|---|---|---|
| flag 关 | 缺省（env 未设 + `calib.agentV3=false`） | 已验证 | mode=0 Electron 门禁：v2 逐字节不变 |
| 灰度开 | `VT_CALIB_AGENT_V3=1` 或设置补丁 `calib.agentV3=true` | 已验证 | mode=1 / settings 门禁：三轮 + 总结卡 + 侧车 |
| 热回滚 | 灰度开 → 撤 env + 补丁 false | 已验证 | mode=rollback 门禁：v2 立即可用、v3 产物零改动 |
| 默认开 | `CALIB_DEFAULTS.agentV3=true` | **未执行** | 需 beta 真实用户样本 + 人工抽检（见上表）；本轮保持缺省关 |

- 开关热生效：Main `ensureFlagFresh()` TTL 5s；渲染层空闲 5s 复核谱系，无需重启。
- 默认开与旧 `CalibJobService` 门面移除是后续发布窗口动作，前置条件 = 本梯热回滚演练 PASS（已满足）+ beta 退出条件（未满足）。
- 复跑：`npm run test:host:calib:electron`（四形态）、`npm run gate:w8`（W8 聚合）。
