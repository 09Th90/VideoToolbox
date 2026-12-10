<!-- @version 4.22.5 -->

# 回滚演练（P8-S8-7）

## 已演练：v2 卸载 / 重装

1. 安装 v2 到 `D:\VT-Clean`（`/S /DIR=D:\VT-Clean`）。
2. 在 PATH 仅保留 `System32` 的环境启动 `视频工具箱.exe`，进程存活。
3. 用 CDP 调 `window.vt.calibAgent.start`，`mode_pgr.srt` start→done，7/7 chunk 提交、真实改动 91 条 / 330s，截图落 `docs/gates/p8-evidence-calib-merge/real-api-bridge-full/subtitle-calib-page.png`。
4. 静默卸载 `卸载程序.exe /S /DIR=D:\VT-Clean`，安装目录移除；`%APPDATA%\视频工具箱` 保留。
5. 重装同一 v2 安装包，`installer-receipt.txt` 与 `runtime-manifest.json` 重建，历史数据仍可读。

脚本：`installer/rollback-v2.ps1`（可选 `-V1Installer`，卸载 v2 后调用 v1 安装包）。

## v2 → v1

- v1 基线提交：`31d771a chore(v1): Electron 33 基线快照（P0 迁移前）`。
- 本工作区没有保留 v1 安装包二进制；回滚时用该提交重建 v1 安装包，传入 `-V1Installer`。
- 只卸载程序、不删数据（默认 `KeepUserData=true`）；v1 启动后读取同一 `%APPDATA%\视频工具箱` 配置与会话。
- 整包回退：当前字幕校准页已直接接入 CalibAgent；回退时安装上一版安装包，不依赖隐藏开关。旧 `calib:run` handler 保留在 main 侧，仅用于兼容旧调用方。

## 限制

- 未在干净 Windows Sandbox/VM 内执行卸载/重装；本轮用独立安装目录 + 剥离 PATH 模拟无 Node/Python 环境。
- v1 安装包未在本轮重建，v2→v1 的二进制回滚只保留脚本和基线提交。

## v3 W8.4 热回滚演练（2026-12-03，PASS）

v3 Agent 链路（谱系三轮）与 v2 链路共存，回滚不依赖重装：

1. **flag 形态**：`VT_CALIB_AGENT_V3=1`（env）或设置 `calib.agentV3=true`（settings），任一开即 v3；缺省关 = v2 逐字节不变。
2. **演练步骤**（`tools/agent-host/electron-calib-e2e.js` mode=rollback，真实 UI 路径）：
   - env 开 → 黄金语料 `mode_pgr.srt` 跑完 R1→R2→SUMMARY（63 块全提交、总结卡/侧车断言通过）；
   - 运维撤 env + `window.api.settingsPatch({ calib: { agentV3: false } })`；
   - Main 侧 `ensureFlagFresh()` TTL 5s 内自刷新，无需重启；
   - 渲染层空闲 5s 复核谱系（`useSubtitleWorkspace`），resolve 失败即清空 v3 状态 → v2 按钮恢复；
   - 回滚后立即用 v2 链路再跑同一源（单块 251 cue）：start→done、时间轴逐字不变、marker 落盘；
   - 断言 v3 产物 sha256 与源文件 sha256 在回滚跑动前后零改动。
3. **结果**：`=== CALIB ELECTRON E2E WRAPPER [mode=rollback] PASS ===`；同轮 mode=1 / settings / 0 均 PASS（日志 `%TEMP%\vt-calib-e2e-w84b.log`）。
4. **门禁复跑**：`npm run test:host:calib:electron`（四形态串行）；聚合门禁 `npm run gate:w8`。

### 旧回退门面处置

- 旧 `CalibJobService`（Main 内 v2 链路）**保留**：mode=0 门禁与热回滚演练都依赖它；按 plan v2 §8.4，移除门面须在本演练通过后的独立发布窗口执行，本轮不移除。
- 数据兼容：v3 谱系登记 / 记忆 / 侧车均落在作业 workRoot 与 lineage 目录，回滚 v2 不读不写这些文件，互不污染（A/B 交错零污染门禁覆盖）。
