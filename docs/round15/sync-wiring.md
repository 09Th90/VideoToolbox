# Round 15 · 字幕校准库 / 声纹模板库同步接线

- 日期：2026-12-03
- 范围：**只改 TS 仓**（`视频工具箱-TypeScript`）；共享 Python 引擎 `视频工具箱` 零改动
- 同步策略（用户拍板）：**下载（拉取）手动，上传（推送）自动**

## 1. 结论

两条通道此前在 TS 侧都是断链，现在已接通：

| 通道 | 修复前 | 修复后 |
| --- | --- | --- |
| 字幕校准知识库 | 设置页开关只写 `update.autoSync`，仓内零消费者；「立即更新」仅回写配置；校准链路直连 `calib_core.engine.process()`，绕开引擎的 `_sync_maybe_auto` / `_sync_inject_all` 钩子 | 设置页显示远端真实条数；「立即下载」经 `sync_bridge.py` 走引擎 `sync` 子命令；校准收尾后自动推送本机学习增量 |
| 声纹模板库 | `voiceprint_sync.py` 从未打包、TS 全仓零引用，只有 v1 的 `aboutToQuit` 会触发 | 安装包按需拷贝该模块；设置页显示模板/远端/待传/冲突数；「立即下载」可拉取；录声纹、删模板后自动推送；退出前兜底推送 |

## 2. 根因（修复前实测）

1. **校准链路绕开引擎钩子**：`subtitle-python.ts → src/features/_subtitle_cli.py → _subtitle_service._run_process() → calib_core.engine.process()`，不经过 `calib_core/cli.py` 的 `_sync_maybe_auto()` / `_sync_inject_all()`，也不经过 `learn.py` 的 push 钩子。因此引擎侧那套三道门 + 冲突隔离 + tombstone 完全没有参与。
2. **声纹模块未进安装包**：`installer/build.ps1` 只拷 `src\calib_core`，`features\voiceprint\voiceprint_sync.py` 缺失。
3. **设置页是假开关**：`SyncSection.tsx` 仅 `update.autoSync`，无任何读取/写入同步状态的路径。
4. **仓根 `data/calib_sync` 是 11-28 残留**（`sync_root=""`，24 行「远端不可用」），会误导判断。

## 3. 方案边界

- 引擎代码一行不改；TS 侧通过 `python/sync_bridge.py` 作为**唯一**同步入口，子进程调用引擎 CLI。
- 上传自动、下载手动：不做后台轮询拉取，避免把远端别人的改动无提示地灌进本机。
- 开关只有一个「自动上传」（`update.autoSync`，默认开）；下载始终是按钮，不受开关影响。
- 不新增 IPC 通道：沿用 `settings:action`，新增 `SettingsActionOp = 'syncStatus' | 'syncPull'`。

## 4. 改动清单

| 文件 | 作用 |
| --- | --- |
| `python/sync_bridge.py`（新增） | 五个子命令 `status / calib-pull / calib-push / vp-pull / vp-push`；单 JSON 信封输出；`_StdoutGuard` 把引擎 print 改道 stderr |
| `apps/desktop/src/main/services/sync-service.ts`（新增） | 桥的进程封装：`buildSyncEnv` / `describePull` / `status` / `pull` / `push` / `pushAll` + 快照类型映射 |
| `apps/desktop/src/main/services/sync-runtime.ts`（新增） | 单例、`autoUploadEnabled()`、`pushInBackground()`（同通道 10s 限流 + inFlight 去重）、`pushAllOnQuit()`（3s 预算） |
| `apps/desktop/src/main/services/settings-actions.ts` | 新增 `SettingsSyncPort`，`syncStatus` / `syncPull` 两个 op；失败也回传快照 + 原文 |
| `apps/desktop/src/main/ipc/features/settings-actions.ts` | 注入真实端口实现 |
| `apps/desktop/src/shared/types.ts` | `SettingsActionOp`、`SettingsActionRequest.channel`、`SettingsActionResult.sync`、`SyncChannel` / `SyncCalibStatus` / `SyncVoiceprintStatus` / `SyncStatusSnapshot` |
| `apps/desktop/src/renderer/src/features/settings/legacy/SyncSection.tsx` | 重写为真实面板：两条通道的条数、两个「立即下载」、显式能力缺口说明 |
| `apps/desktop/src/renderer/src/features/settings/page.tsx` | 把分组编辑动作整体搬到 `hooks/useGroupActions.ts`，页面入口 703 → 374 行，恢复 `page-too-large` 门禁 |
| `apps/desktop/src/main/ipc/features/calib.ts` | `calib:run` 成功后 `pushInBackground('calib')` |
| `apps/desktop/src/main/services/calib-job-ipc.ts` | 校准事件 `job.done` / `*.done` / `*.finished` 触发推送 |
| `apps/desktop/src/main/ipc/features/voiceprint.ts` | 录声纹 / 删模板成功后推送 |
| `apps/desktop/src/main/index.ts` | `window-all-closed` 追加 `pushAllOnQuit()` |
| `installer/build.ps1` | 拷贝 `python\*.py`；引擎侧存在 `voiceprint_sync.py` 时拷入 `python-engine\voiceprint\`，缺失不阻断并记 `voiceprintSync=false`；runtime-manifest 增两项 SHA256 |
| `tools/calib-sync/sync-bridge.test.ts`、`tools/voiceprint/vp-bridge.test.ts`、`tools/settings/sync-service.test.ts`（新增） | 桥往返 / 离线失败 / 门禁 / 映射 / 超时 / 队列 |
| `package.json`、`tools/gates/p0-gate.mjs` | `test:sync:service` / `test:sync:calib` / `test:sync:voiceprint` 入 p0 |

## 5. 桥的三条硬规矩

1. **导入前取远端真值**：引擎 `voiceprint_sync.status()` 的 `_ensure_dirs()` 会把 `<数据根>/data/calib_sync_remote` 建成空目录，导致之后 pull 误判「远端已挂载」。桥在任何引擎模块 import 之前先 `_pre_remote_state()` 记快照，`status` 之后再 `_cleanup_phantom_remote()` 只删空目录。
2. **返回结构统一**：所有子命令一律回 `_cmd_status()` 的完整信封再追加 `pulled/uploaded/synced/pushed`，避免 flat / 嵌套两种结构让 TS 解析失败。
3. **异常也是信封**：任何异常统一 `{ok:false,code,error}`，退出码恒 0，由 TS 侧判定成败。

## 6. 环境变量口径（易混）

| 变量 | 含义 |
| --- | --- |
| `VT_DATA_ROOT` | **程序根**（其下才是 `data/`），不是数据目录本身 |
| `VT_SYNC_ROOT` | 远端哑存储根，缺省 `<程序根>/data/calib_sync_remote` |
| `VT_SYNC_DIR` | 本机同步状态目录（`applied.json` / `local_log` / `pushed_ids`） |
| `VT_VP_SYNC_ROOT` | 声纹远端单独指定 |
| `VT_NO_CALIB_SYNC` / `VT_NO_VP_SYNC` / `VT_NO_SYNC` / `VT_SYNC_MODE=legacy` | 引擎门禁 |
| `VT_KB_READONLY` | 阻止写学习库 |

## 7. 能力缺口（必须知情）

TS 校准链路**不读** `applied.json`，只消费学习库候选。因此在远端合并出的 **terms / context 增量对 TS 校准不生效**（实测远端 777 条里 ctx 66 条、terms 0 条；学习库候选 105 条可生效）。设置页已用一行说明如实提示，未把「已下载 N 条」写成全部生效。

声纹 `미니보기` 冲突每次同步会重复记一条：属引擎「本地自录优先」的设计行为，本次不改引擎，仅在此登记。

## 8. 验收证据

| 项 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过（desktop node + web 双 tsconfig） |
| `npm run test:sync:service` | 9 例通过 |
| `npm run test:sync:calib` | 3 例通过 |
| `npm run test:sync:voiceprint` | 1 例通过 |
| `npm run test:settings:actions` | 20 例通过（含 4 个同步用例） |
| `npm run test:settings` / `:v2` / `:config-v2` | 通过 |
| `npm run test:blocks:scan` | 0 违规（`page-too-large` 已随页面拆分消掉） |
| `npm run test:blocks:self` / `test:syntax` | 通过 / 104 个脚本 0 失败 |
| `npm run test:calib:mcp` / `test:voiceprint` / `test:subtitle:python` / `test:voiceprint:filter` | 4 / 8 / 8 / 22 例通过 |

未纳入本轮（环境类，与本次改动无关）：`test:settings:plug` 仍是「导航 10 项 vs 期望 8 项」的旧基线（新增 AI 托管、自动化两个积木后未更新）；`test:settings:electron` 卡在 `dataRoot 不是临时目录` 与 `settings:test fetch failed`（网络）。

## 9. 回滚

只回退 TS 仓：删除 `python/sync_bridge.py`、`sync-service.ts`、`sync-runtime.ts`、`hooks/useGroupActions.ts`，还原 `settings-actions.ts` / `types.ts` / `SyncSection.tsx` / `page.tsx` / 四个触发点 / `build.ps1`。引擎侧无需任何动作；远端哑存储与本机 `data/calib_sync` 保持原样，不会因回滚丢数据。
