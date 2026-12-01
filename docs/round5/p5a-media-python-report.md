# P5a 实现报告：TS 侧媒体服务 Python 端到端测试（R5/I4 · P5 前半）

- 日期：2026-11-28
- 执行：P5a 测试子模型
- 被测对象：Python 媒体服务壳（P1 交付，`src/features/_media_service.py` 1453 行 + `_media_cli.py`，经 `agent_cli.py media-service` 注册；本任务零改动生产代码）
- 契约：`contracts/media-service.schema.json`（26 examples / 33 $defs）；`docs/round5/media-adr.md`（ADR-0002）
- 运行方式：`node --import tsx --test tools/media/python.test.ts`（与 `test:subtitle:python` 同款运行器；按任务书未改 `package.json`）

---

## 1. 交付清单（4 个文件，全部为新增，越界为零）

| 文件 | 说明 |
|---|---|
| `tools/media/lib/harness.mjs` | 媒体测试夹具：import subtitle harness 复用其模块级隔离（`HARNESS_DATA_ROOT` 临时数据根、`VT_NO_SYNC`/`VT_NO_CALIB_SYNC`/`VT_SYNC_*`/`VT_TEST_*` 钉死、sitecustomize 写入路径重定向——import 即生效，零二次实现）；导出 `runMediaService(request, {extraEnv?, timeoutMs?, cwd?, dataRoot?, env?, entry?, exe?})`（spawn `<root>/tools/python/python.exe` + `VT_MEDIA_SERVICE_ENTRY` 可覆盖入口，stdin 写请求 JSON，隔离 env 在 extraEnv 之后强制覆盖——照 `runSubtitleService` L156-167，超时 `taskkill /T /F` 杀进程树），返回 `{code(rc), stdout, stderr, envelope(stdout 信封), events(stderr NDJSON 行), timedOut}`；`mediaEntry()` 入口解析；`mediaJobDir()` = `<数据根>/data/media_jobs/<sha256(jobId)[:24]>`；三个本地 mock：`startMediaHttpMock`（文件路由，127.0.0.1）、`startHangingHttpMock`（接受连接永不响应，供挂起超时）、`startLocalForwardProxyMock`（正向代理，见 §2） |
| `tools/media/python.test.ts` | 真实 Python 端到端 23 条用例（node:test），不 import 任何 `src/main` 适配层——端到端直跑 Python，绕开 TS 适配层（适配层集成属 P5b 的 electron 检查） |
| `docs/round5/logs/p5a-media-python-20261128-1300.log` | 23/23 通过的证据日志（113.8s） |
| `docs/round5/logs/p5a-subtitle-regression-20261128-1300.log` | `test:subtitle:python` 8/8 回归日志 |

未触碰：`src/` 任何生产代码、`tools/media/media-service.test.ts`（P2）、`package.json`、`tools/subtitle/lib/harness.mjs`（只 import）、Python 工程源码、`tools/gates/`。

---

## 2. 关键设计：封闭网络（只许 127.0.0.1）

实现期发现（引擎既有行为，未改）：凡走到 `fetch_info_json` / `ytdlp_proxy_args` 的链路，都会——

1. `_system_proxy_url()`：对本机候选代理做**真实出网探测**（经代理请求 gstatic generate_204）；
2. `_refresh_guest_cookies()`：拿代理后访问 **youtube.com** 抓游客 cookie；
3. `download-run` 的 `lock_proxy=True`：探测代理控制口并锁定出口节点（实测曾触达本机真实代理客户端，日志「已锁定出口节点 韩国-IEPL-G1-1」，首下载前白等 ~80s）。

处理（只用生产文档开关 + 测试 env，不改任何生产代码/配置）：

- `VT_YTDLP_PROXY=http://127.0.0.1:<测试正向代理>`：`ytdlp_proxy_args` 的 ① 显式覆盖通道，**原样返回、完全跳过**系统代理探测与内置 mihomo 引导（cookies.py 的游客 cookie 抓取经此代理访问 youtube.com 被本地代理 403 拒绝，立即按「不可用」继续，无网络）；
- `VT_PROXY_LOCK=0`：`proxy.py` 文档开关，`proxy_lock_acquire` 直接返回（跳过控制口探测与节点锁定）；
- `startLocalForwardProxyMock`：只转发 `http://127.0.0.1:*`（绝对 form GET），非本机 host 与 `CONNECT` 一律 403 —— **结构性禁止出网**；`throttle` 每 32KB 停 0.4s（约 40s 传输窗口，供跨进程取消）。

结论：最终证据运行的全部流量（探测/下载/cookie 尝试）都钉在 127.0.0.1。诚实边界：**封网之前的开发期运行**（最终证据运行之前）曾在未加 seal 时触发上述引擎出网探测——该现象促成了本节设计，最终运行无外部流量。

---

## 3. 用例清单（23 条，全部通过）

| 分组 | 用例（✓=23 条全过） |
|---|---|
| probe（4） | HLS mock 成功（formats 仅 ≥720p、按 height 降序、每高度一档、recommended=第一档、字段集冻结）；直链单文件 no-quality（retryable=false，result=null）；404 → probe-failed（吃满引擎 4 次重试 ≈42s，retryable=true）；挂起 mock + `timeoutMs=1000` → timeout 信封（服务自查杀提取进程，非调用方合成） |
| download-run（3） | 直链成功（`result.dir`=任务文件夹≠父目录、video 存在、nFiles=实际文件数、job.json=completed 且带 jobId/requestId、直链 durationSec=null 契约允许、下载完成日志 + 下载 N% progress）；formatId 不存在 → format-not-found（job.json=failed）；跨进程取消——起 run → 等 job.json → 等 `.part` 出现 → 写 `cancel.request` 到 `<数据根>/data/media_jobs/<sha256(jobId)[:24]>/` → canceled 信封 + job.json=cancelled + 清理语义（见 §4） |
| download-cancel（4） | not-running 幂等（accepted=false）；running → cancelling + `cancel.request` 内容（requestId/requestedAt）；终态（completed/cancelled）重复取消 accepted=false 且不再写 cancel.request；waitMs 内外部翻终态 → 轮询收敛 accepted=true state=cancelled |
| merge（5） | auto 无字幕（copy、`<inputDir>/合成结果`、`ep01_merged.mp4`、实测时长 2.5–3.6s）；SRT 软字幕（`-shortest` 截短 + D8 中文 warning + **durationSec 与 ffprobe 实测偏差 <0.35s**）；manual VP8/webm 首败 → H.264 重编码重试（mode=reencode）；partial 一成一败（partialOutput=true、成功项保留）；全失败 merge-failed（result=null） |
| split（4） | copy 两段 verified（lavfi `-g 30` 控 GOP，segments=outputs.length，切片 progress 事件）；durations 语法 `2s,2s`（默认目录=`<数据根>/data/agent_out/<stem>_split`，无时间戳，ADR §5.5）；单关键帧源（`-g 1000`）copy → partial + failed[index=2]；points/durations 混用（都给/都不给）→ invalid-request |
| 协议（2） | stdout 恰好一个 JSON 信封 + stderr NDJSON：seq 严格递增 1..N（短 op 无心跳场景）、scope 恒 download、ts ISO-8601、requestId 逐条回显（每条用例都过此框架；线程并发场景放宽为「1..N 无空洞排列」）；未知字段/错误 version/非法 requestId/未知 op → invalid-request（信封本身也过 ErrorEnvelope 定向校验） |
| schema（2） | 每个成功/失败/partial 输出经 **Python jsonschema 子进程**双口径校验（根 oneOf + 按 op/status 定向 $def：ProbeSuccess/DownloadRunSuccess/DownloadCancelSuccess/MergeSuccess/MergePartial/SplitSuccess/SplitPartial/ErrorEnvelope）；stderr 事件逐条过 LogEvent/ProgressEvent；契约 26 条 examples 全过 |
| 隔离（before/after 钩子 + 1） | 全部用例前后真实学习库 `D:\Agent Work\软件开发\视频工具箱\subtitle_learned_kb.json` 指纹一致（SHA256/size 判失败、mtime 同字节重写只记录——按任务书口径） |

---

## 4. 与契约/引擎的行为差异（照实记录，未修引擎）

1. **取消清理的 Windows 句柄竞态**（本轮核心发现）：`StreamingRunner` 在下一条输出行到达时 `proc.kill()`，`run_download_job` 随即调用一次 `_cleanup_cancelled()` 的 `os.remove(.part)`；Windows 上 `TerminateProcess` 后内核/AV 释放 `.part` 写句柄可能晚于该次删除（实测残留 130KB `.part`，服务退出后立即可删，证明是瞬态锁）。于是取消终态出现两种**契约均合法**的形态（ADR §5.3「partialOutput=true 表示任务目录仍有文件」）：
   - A：清理成功 → 无 `.part/.ytdl`、`partialOutput` 不为 true、空任务文件夹删除；
   - B：竞态落败 → 残留仅限临时后缀文件且 `partialOutput=true`（UI 显示「已取消，存在残留」）。
   测试按不变量断言（`partialOutput ⟺ 目录残留`、任何形态不得残留成品视频），命中形态 B 时 `console.warn` 记录。P1 Python 测试 `test_download_run_cancel_midway` 的「必须无残留」严格断言在该竞态下属侥幸通过。
2. **取消用下载源实际 ~3.1MB**（P1 测试注释称 24MB）：纯色 lavfi 源 CRF 极小，`-b:v 512k` ABR 无 filler 也压不上码率；取消窗口改由代理节流（0.4s/32KB ≈ 40s）保证，与文件大小解耦。
3. **探测 404 吃满引擎 4 次重试 ≈42s**（封网后仍同 P1 口径，5/10/15s 退避）；未缩短。
4. **直链 `durationSec=null`**：generic 提取器 meta 无 duration（契约允许 `["number","null"]`），测试同时兼容 null 与正数。
5. **未发现字段级契约偏差**：五类 op 的 params/result、错误码（probe-failed/no-quality/format-not-found/canceled/partial/merge-failed/invalid-request/not-found/timeout）、scope=download、心跳/进度事件形态均按 schema 呈现。

---

## 5. 隔离证据（真实学习库零写入）

- 全程环境：subtitle harness 模块级临时数据根 + `VT_NO_SYNC=1` + `VT_NO_CALIB_SYNC=1` + `VT_SYNC_*`/`VT_TEST_*` 钉死 + sitecustomize 写入重定向；`runMediaService` 在 extraEnv 之后再次强制覆盖同一组变量。
- 指纹（最终证据运行前 / 后 / 字幕回归后，三次采样一致）：
  - `SHA256=3B405C4ED7932E7F22CB1A079759B08BEC132BF8B12ADDE8F8F81B6F54F4680C`（与 ADR §9 冻结值一致）
  - `size=2224530`、`mtimeMs=1795839878258.491`（三次完全相同 → 本任务全部运行**连 mtime 都未触碰**）
- 测试内 `before`/`after` 钩子独立断言 SHA256/size 一致；mtime 同字节重写按任务书口径只记录（本轮三次采样 mtime 均未变化，未触发该分支）。
- 说明：本任务首次全量运行（封网前）与 P1 报告记载的 mtime 基线（1795837231555102000）之间存在 mtime 差异，但内容哈希始终等于冻结值——该重写发生在本任务测试运行之外（与 P1 报告 §5 记录的并行基线测试现象同源），非本任务写入。

---

## 6. 回归

| 项 | 结果 |
|---|---|
| `test:subtitle:python`（media harness import 后） | **8/8 pass**（26s，日志 `p5a-subtitle-regression-20261128-1300.log`）；harness 只加导出未改既有行为，subtitle 侧零污染 |
| 退出码约定 | 每条用例断言 rc 与信封一致（ok=0，failed/partial/canceled/timeout=1） |

## 7. 边界与交接（P5b）

- 本套测试不 import `src/main`（媒体适配层 `media-python.ts`/`download-queue.ts` 由 P2 交付、其 fake-runner 单测为 `tools/media/media-service.test.ts`，两者本任务零接触）；适配层与 Python 服务的真实集成（含队列、超时信封合成、32MiB 截断）在 P5b 的 electron 检查中验证。
- `tools/` 不在 `tsconfig.node.json` include 内，`npm run typecheck` 口径不变。
- 取消清理竞态（§4.1）建议 P5b 适配层按「`partialOutput=true` → UI 提示已取消存在残留」呈现，不要假设 `.part` 必然清空。
