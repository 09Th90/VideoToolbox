# Round8 进度快照（B-0…B-3 集成验收完成，待主模型终审）

> 状态：已过期历史快照（2026-11-30 阶段记录，2026-12-19 清理标注）；Round8 后续总结见 `docs/round8/round8-report.md`。

- 日期：2026-11-30
- 状态：**A（视频库）已交付；B-0 / B-1 / B-2 / B-3 全链已完成并落证据**。B-3 全量回归 27 项 **27 pass / 0 red**；首轮 `test:library:smoke` residual-process 红灯已按「快照前显式收口 daemon + 等待 cli 退出」的测试侧口径修正并复跑转绿（9/9），断言未放宽；待主模型终审的仅 Round8 阶段总结与记忆更新。
- 停止时的工程状态：TS `typecheck` / `build` 绿；回归收尾 electron / python / pythonw / ffmpeg / mpv 残留进程均为 0；生产 `data/pipeline_state.json` 跑前跑后 sha256+size+mtime 逐位一致，无锁、无崩溃标记。

## 已完成

### A 视频库接真（A-0…A-3）
- 契约：`docs/round8/library-adr.md` + `contracts/library-service.schema.json`；`library.scan` / `library.thumbs` 走无 Qt Python 服务，`shell:open` 共享打开通道，目录选择复用 `settings:pickDirectory`；业务通道 **30→33**。
- Python：`src/features/_library_service.py` / `_library_cli.py`（additive 注册），缩略图命名与 `page.thumb_cache_name` 逐字等价并有 parity 测试。
- TS：`features/library` 全量接真，退役 `data/preview.ts` 与 preview 分支；页面走真实扫描/缩略图/空态/失败态。
- 验收：`test:library:contract` 9/9（28 assert）、`test:library:python`、smoke、plug（7→6→7，15/15 文件 hash 0 mismatch）、三态截图 3 张、15 项门禁 exit 0；KB 与 `calib_core/**` 19 条指纹 A/B 一致（KB `A432…AD6B7` / 2224530）。
- 已知偏差：A-3 七页巡检中 edit 页背景为既有透明设计（shield 方案），非回归；`page.py` 为 Qt 侧并行开发漂移，单列不判红。

### B 流水线（B-0、B-1）
- B-0：`docs/round8/pipeline-inventory.md` + `pipeline-adr.md` + `contracts/pipeline-service.schema.json` 冻结；常驻 daemon、单实例锁、9 op、`pipeline:command` 1 个业务通道（33→34）、`pipeline:state` 独立事件平面。
- B-1：`src/features/_pipeline_daemon.py`(649) / `_pipeline_cli.py`(60)，agent_cli additive；冷启动 878–1053ms；单实例/quit 落盘/崩溃标记/fake-stages 生产态拒绝；`tools/pipeline/python.test.ts` 6 例；生产状态文件三重防误开（`--data-root` 强制、fake-stages+生产 state 拒绝、指纹 A/B）。
- 契约 schema 已补 `already-running`，错误码 9 个；`src/shared/types.ts` 已预留 pipeline 类型（34 通道口径），IPC 未接线。

### B-2 TS 接线与积木
- 业务通道 **33→34**（新增唯一 invoke 通道 `pipeline:command`；`pipeline:state` / `pipeline:log` 为独立事件平面，不计）；主进程 daemon 客户端 `pipeline-daemon.ts`；渲染积木 `features/pipeline/**`（page / api / hook / stages / components）。
- mock 退役：`PipelinePage.tsx`、`legacy-pages.tsx`、`PIPELINE_JOBS`、`PIPE_LOGS`、pipeline 专属 CSS 全部删除，grep 0 命中；home legacy 计数 1→0，导航仍 7。
- 门禁：typecheck / build / syntax / home / blocks / ipc / subtitle-contract / library-contract / pipeline:daemon / pipeline:python 全绿；七页巡检 consoleErrors=[]。

### B-3 集成验收（7 页核对 / 拔插 / 截图 / 回归 / 全链）
- **7 页全接真核对**：home / download / library / subtitle / edit / pipeline / settings 业务调用全部经各页 `api.ts` 薄包装到 preload 白名单；mock 残留仅 settings legacy 2 处静态色板常量 + 4 个 0 引用死导出（详见 `b-3-report.md` §2）。
- **pipeline 拔插**：`tools/pipeline/pipeline-plug-test.mjs`，临时副本 + junction + try/finally 恢复；导航 **7→6→7**，`#page-pipeline` 在场→不存在→复原，16 个积木文件 sha256+size mismatch 0，三相位 consoleErrors=[]，exit 0。
- **三态 + 导航截图**：`tools/pipeline/electron-pipeline-shots.js`，success / empty / failed / nav 共 4 张（2720×1800），consoleErrors=0，mock/演示文案命中 0；成功态夹具为真实感任务名「【鸣潮】3.0 PV · 字幕全流程」，卡片显示「8/8 阶段完成」；失败态指向不存在 Python 根，全程不带 `--fake-stages`、不触生产根。
- **全量回归**：27 项 **27 pass / 0 red / 0 pending**；`test:library:smoke` 9/9（残留判定时点修正后复跑转绿）；收尾残留进程全 0。
- **展示侧补齐**：`TaskCard.tsx` 完成度改由 stages 计数派生（done→100%/n/8，failed→已完成 n/8·可重试，running 保留后端 progress）；未改 shared 类型、未引 mock。
- **全链（并行 Agent）**：e2e 7/7、81 assertions；外网 socket 出口 0；11 条 daemon argv data-root 全临时；生产状态文件 A/B 逐位一致，无 lock/crash，残留 python []。
- 报告：`docs/round8/b-3-report.md`（§0 回执 / §1 文件清单 / §2 核对表 / §3 拔插 / §4 截图 / §5 全链 / §6 外网与生产 / §7 回归表 / §8 偏差与风险）。

## 未完成（下次从这里继续）

1. **终审与记忆**：主模型审 B-2 / B-3 关键源码与日志，写 Round8 阶段总结报告（`round8-report.md`，本包按约束未写），再更新长期记忆。
2. **偏差候选清理**（详见 `b-3-report.md` §8，本轮未擅改）：`subtitle:writeSrt` 死通道去留、settings legacy mock 常量摘除、fake-stages `ready` 谓词漂移、ADR D8 环境变量未实现、链接链 7/8 阶段口径、后端全阶段进度聚合口径。

## 续跑注意

- 复用 OrganizerAgent 的现场已清理；新会话需重新派发，先读本文件 + `docs/round8/{library,pipeline}-adr.md` + `b-1/b-2/b-3-report.md`。
- 不要重跑 A 包；A 的冻结契约与 33 通道计数已是现行口径。
- 生产 `data/pipeline_state.json`（930,606 B / 232 job）只读；任何 pipeline 测试必须带 `--data-root <%TEMP%>`。
- 外部漂移（`page.py`、`calib_core`、KB、工作树）按 run-delta=0 单列，不判红。
- 并行 Agent 独占 `tools/pipeline/e2e.test.ts` 与 `b-3-e2e-*` / `b-3-netguard-*` / `b-3-prodstate-*` 日志；B-3 第二部分产物前缀为 `b-3-regression-*` / `b-3-pipeline-*` / `b-3-fingerprint-*`，不要互相覆盖。
