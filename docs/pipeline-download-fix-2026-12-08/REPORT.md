<!-- @version 4.22.5 -->

# 流水线链接下载修复报告（2026-12-08）

> 范围：修复「流水线」添加链接后无法正常下载（提取干等 180s×4 重试），而「视频下载」页同代理 7s 探测成功的问题；并补齐取消、真实状态、目录/登录态 UX。
> 结论：**流水线与下载页已收敛到同一下载会话装配函数，提取快速失败、可取消、状态真实、探测复用；三套流水线测试 + 新增单测 + 真实链接 smoke + UI 取消探针全绿；生产状态零写入。**

---

## 1. 根因（读码确认）

流水线与下载页底层共用 `core/download/job.py::run_download_job`，但流水线适配器把下载页的关键装配阉割了，导致同一条链接两条链路行为不一致：

1. **提取无 socket 超时**：`fetch_info_json` 的 `-J` 命令不带 `--socket-timeout`（下载参数 `ytdlp_dl_args` 有 20s）。代理半开连接时 `-J` 干等，被外层 180s kill，再 ×4 重试 → 用户看到的「提取超时 180s×4」。
2. **会话装配不一致**：流水线旧 `JobHooks` 不传 `cancel`/`register`、`lock_proxy=False`（下载页为 True，直链绑定出口 IP）、`sub_langs=""` 走 9 语言默认列表、不注入 `raw_info`（每次重新提取）。
3. **无取消链路**：daemon 无 `cancel` op，UI 无停止按钮，卡住只能干等。
4. **状态口径错误**：daemon `_job_status` 任一阶段 done 就判整条 done（Qt `status_text` 才是正确口径），出现「19 卡全已完成但进度 1/7」。
5. **目录/登录态 UX**：流水线页 `openDownloadDir` 读 TS config `dirs.download`（空），真实目录是 `engine.get_saved_download_dir()`；Edge 运行锁 cookie 库时只给警告不给入口。

## 2. 改动映射

### Python（`D:\Agent Work\软件开发\视频工具箱`）
| 文件 | 改动 |
|---|---|
| `src/core/download/session.py`（新建） | 单源装配 `build_download_session(...)`：统一 cancel/register/lock_proxy=True/sub_langs=原语言/raw_info 注入/封面取消；默认 `StreamingRunner(cancel)` |
| `src/core/download/probe_cache.py`（新建） | 探测结果 TTL 600s 记忆+磁盘跨进程缓存（`put`/`take`），供流水线复用下载页探测 |
| `src/core/download/subtitles.py` | 新增 `original_sub_lang(meta)`（单值原语言策略，从 `_media_service` 移入） |
| `src/core/download/ytdlp_util.py` | `-J` 加 `--socket-timeout 20 --retries 2`；新增 `_cookie_brief`；超时分支追加 cookie 来源诊断行（保留原「提取超时（180s，i/4）」文案） |
| `src/features/_media_service.py` | `_original_sub_lang` 委托 wrapper；`download-probe` 成功后 `probe_cache.put`；`download-run` 改调 `build_download_session` |
| `src/features/pipeline/pipeline.py` | `Ctx` 增 cancel/register；模块级 `job_status(...)` 正确口径；`_download_link_run_job` 重写（probe 复用 + build_download_session）；`cancel(jid)` 杀进程树；evaluate/_run_stage/retry/remove/clear 取消守卫 |
| `src/features/_pipeline_daemon.py` | `_map_job` 用 `job_status` 出 status+statusText；快照/差分带 `downloadDir`；新增 `pipeline.cancel` op（**含 OPS 白名单**）；`VT_FAKE_STAGE_DELAY` 慢假阶段供取消测试 |
| `tests/test_download_session.py`（新建） | 8 单测：会话 parity / -J 快速失败 / probe 缓存 / 状态口径 / 流水线复用 |

### TypeScript（`D:\Agent Work\软件开发\视频工具箱-TypeScript`）
| 文件 | 改动 |
|---|---|
| `contracts/pipeline-service.schema.json` | 10 op；CancelRequest/CancelSuccess/CancelResult；StatusResult/StateDiff 加 downloadDir；PipelineJob 加 statusText |
| `apps/desktop/src/shared/types.ts` | statusText/downloadDir/cancel/PipelineCancelResult |
| `main/services/pipeline-daemon.ts` | parseAction 加 cancel（jobId 必填） |
| `renderer/.../usePipelineWorkspace.ts` | applyDiff 带 downloadDir；cancelJob；openDownloadDir/browseDownloadDir 优先 daemon downloadDir |
| `renderer/.../TaskCard.tsx` | statusLabel 优先 statusText；running 显示「停止」按钮 |
| `renderer/.../page.tsx` | cookie 警告 banner（去设置导入登录态 / 忽略）；TaskCard 传 onStop |
| `tools/pipeline/python.test.ts` | +test6（cancel/状态/目录/retry 撤销）、+test7（状态口径反例） |

## 3. 实证

| 项目 | 结果 | 日志/证据 |
|---|---|---|
| 新增单测 `test_download_session` | 8/8 OK | `logs/test-session.log` |
| media-service 回归 | 57/57 OK | `logs/test-media.log` |
| 流水线 python 真 daemon | 8/8 OK（含 cancel、状态口径） | `logs/test-python.log` |
| 流水线 daemon（fake transport） | 20/20 OK | `logs/test-daemon.log` |
| 流水线 e2e | 7/7 OK | `logs/test-e2e.log` |
| typecheck + build | 全 workspace 绿 | `logs/typecheck.log`、`logs/build.log` |
| UI 取消探针 | pass=true：running 出「停止」→ 点击 → failed「用户已取消」 | `evidence/ui-cancel-probe.json`、`ui-cancel-running.png`、`ui-cancel-failed.png` |
| 真实链接 smoke | pass=true | `evidence/smoke-real-link.json`、`logs/smoke.log` |

真实链接 smoke 明细（URL=`https://www.youtube.com/watch?v=41FRKVJ_Xtk`，代理 `http://127.0.0.1:7890`）：
- 下载页探测：12.5s，3 档 ≥720p，标题 `Wuthering Waves Music Hits Real Hard`。
- 流水线下载：59.2s，`reusedProbe=true`（日志「复用下载页探测结果，跳过重新提取」），原片 328.87MB 落 `D:\原片\Wuthering Waves Music Hits Real Hard (3)\`（按用户要求落 D:\原片）。
- 断代理注入（`--proxy http://127.0.0.1:9` 死端口）：42.2s 内两次尝试均秒级 ECONNREFUSED 失败，`had180sTimeout=false`，不再 180s 干等。

## 4. 验收逐条（计划 §2）

1. **单源 parity**：两调用点均 `build_download_session` 且 `lock_proxy=True`（单测 inspect 断言）。✔
2. **断代理快速失败**：死端口单次提取秒级失败、无 180s 干等（smoke fault）。✔
3. **取消杀进程树清残留**：`cancel` op + hooks cancel/register + `kill_process_tree`；UI 停止→failed「用户已取消」（python test6 + UI 探针）。✔
4. **状态真实**：`job_status` 与 Qt 同口径；任一 done 不再判整条 done（test7 反例 + 六样本）。✔
5. **探测 10min 复用**：probe_cache TTL600 跨进程；smoke `reusedProbe=true`。✔
6. **目录可开**：快照/差分带 downloadDir，UI 优先 daemon 值（test6 断言 downloadDir 为 string）。✔
7. **测试全绿 + typecheck**：见 §3。✔
8. **零生产副作用**：生产 `pipeline_state.json` SHA256 前后一致 `6CD06B04…D023`；测试/探针均临时数据根。✔（下载原片按用户指示落 D:\原片，属预期媒体产物，非状态/配置写入）

## 5. 范围外（另案，未改动）

- P0-2 重启竞态、P2 协议边界/retry 语义/quit.saved、P1-3 shots 断言过时、P3-1 真实阶段全量质量。
- `test:ipc` :563 既有失败（maximized sendToWindow），与本次无关。

## 6. 复跑命令

```powershell
# 单测 / 回归（Python 根）
& "D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe" -m unittest tests.test_download_session -v
# 三套流水线 + typecheck（TS 根）
npm run test:pipeline:python; npm run test:pipeline:daemon; npm run test:pipeline:e2e; npm run typecheck
# 真实链接 smoke / UI 取消探针（TS 根）
& "D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe" docs\pipeline-download-fix-2026-12-08\scripts\smoke_real_link.py
npm run build; .\node_modules\.bin\electron.cmd docs\pipeline-download-fix-2026-12-08\scripts\ui-cancel-probe.js
```