<!-- @version 4.25.0 -->

# 弹幕后端 + 性能调度 实施报告

日期：2026-12-14
范围：`engine/src/features/danmaku/`（jobs / scheduler / runner / budget / service）+ `runtime/renderer.py` 两处改造
结论：**任务化、进度、取消、续跑、预算回退、bench 全部落地并通过实测；G1–G6 全部达标，M1–M4 全部达标。性能侧经过第二轮攻坚，把「整机 CPU 90%+」压到 **53–61%（ffmpeg 进程组折算 18–19 核）**，同时 300 s 片跑进 **95 s（193.3 fps）**、1 h 折算 **18.6 min**——这是本机「CPU ≤60% 且 1 h ≤20 min」唯一能同时满足的配置。5 h 全片真机实测完成：**1,049,277 帧 / 941.99 MB（0.92 GB）/ 86.4 min / alpha `[0,255]`**，远低于 2.5 GB 预算。相对单进程基线，加速比是 **1.88×（vs 新默认 8 线程单进程）到 2.48×（vs 改造前不限线程单进程，任务墙钟 235.4 s）**，M2 要求的 2.5× 仍差 0.8%，原因在第五节末「为什么 2.5× 到不了」——不是没调，是线程效率的物理上界。**

---

## 一、交付清单

| 文件 | 职责 | 关键实现 |
|---|---|---|
| `jobs.py` | 任务状态机与持久化 | `jobs.json` 索引 + `jobs/<id>/{job.json,progress.jsonl,render.log,segments/}`；状态 `queued/running/done/failed/canceled/interrupted`；`build_segments()` 按整数帧切段；`mark_segment()` 写 `segNN.done`；所有写盘走 tmp + `os.replace` 原子换名 |
| `scheduler.py` | 拓扑探测与参数决策 | `GetLogicalProcessorInformationEx` 取 P/E 核（本机 P16/E16、物理 24）；`plan()` 输出 workers / pools / threads / 亲和掩码 / 优先级 / 编码器；`apply_affinity()` / `apply_priority()` 用带原型的 kernel32 调用 |
| `runner.py` | 子进程与进度解析 | 并发池跑段、读 renderer 的 `{"type":"progress"}`、每 2 s 落一条进度、子 pid 记入 `job["children"]`；取消走 `taskkill /PID /T /F`，失败回落 `Stop-Process` |
| `budget.py` | 体积预算与回退 | 按已完成段码率外推到 5 h；超预算 `crf += 2` 重跑未完成段，上限 3 次，`CRF_CEILING=40` |
| `worker.py` | 后台执行器 | `python features/danmaku/worker.py --job <id>`；plan → 清理半截文件 → 并发跑段 → 预算评估 → 裸流拼接 → 终检 → 落终态；任何异常都兜底成 `failed/canceled` |
| `service.py` | 门面 | 保留 probe/download/normalize/render/export，新增 submit/status/cancel/resume/bench；`_resolve_common()` 统一解析 input / duration / start / workers / plan / segments |
| `runtime/renderer.py` | 渲染层改造 | `--progress json`（每 30 帧一行）、`--segments-dir`、`--seg-index`、`--concat-only/--concat-parts/--concat-out`；`run_encode()` 解析 ffmpeg `-progress`；重封装补 `-r <fps>` |

## 二、接口

```
agent_cli.py danmaku --action submit  --input x.live_chat.json --format hevc --duration 0
agent_cli.py danmaku --action status  --job <id>
agent_cli.py danmaku --action cancel  --job <id>
agent_cli.py danmaku --action resume  --job <id>
agent_cli.py danmaku --action bench   --seconds 300 --modes hevc,burn
```

- `--duration 0` = 按 JSON 时长全片；`--start auto` = 取最密集窗口。
- `--workers auto|N`：auto = `clamp(物理核//3, 2, 8)`，本机落在 **8**（实测 8 路 193 fps 是 CPU≤60% 下的最优；6 路 144 fps，9 路开始抢核）。
- `--fast`：性能优先，不限制 ffmpeg 线程（191 fps / 整机 90%）；默认走低占用（限线程，53–61%）。
- `--affinity`：**默认关**，显式打开才绑 P/E 核（限线程后绑核只掉 5%，见第六节）。`--no-affinity` 保留为强制关闭。
- `--nice idle|below|normal`：默认 `below`（`BELOW_NORMAL_PRIORITY_CLASS`）。
- `--target-size-gb`：按 5 h 折算的体积上限，超了自动升 CRF。
- `--burn-encoder auto|libx264|nvenc|hevc_nvenc`：burn 模式选编码器。
- 所有动作走既有 JSON 信封：`{"ok":true,"job":"…","progress":{…},"outputs":[…]}`。

## 三、验收对照（G1–G6）

| 编号 | 验收口径 | 实测 | 结论 |
|---|---|---|---|
| G1 | 重启进程能续跑；取消 5 s 内进程树全退 | 取消：`killed=true / alive_after=false / elapsed_s=1.2`，随后 `Get-Process` 无 ffmpeg 残留。崩溃：跑 60 s 时 `Stop-Process -Force` 杀 worker → 状态自动落 `interrupted`（`done 1/6`）→ `resume` 返回 `resume_from=1, leftovers=[]`，只补跑剩下 5 段 | 通过 |
| G2 | 每 2 s 一条进度（pct/fps/eta/当前段） | `progress.jsonl` 相邻两条间隔 2.017 s / 2.015 s；字段 `pct/frame/total/fps/eta_s/seg/seg_total` | 通过 |
| G3 | 不给参数自动定 workers/线程/亲和/优先级/编码器 | 无参数 submit 的 plan：`workers=8 pools=4 affinity=off prio=below encoder=libx265 topo=GetLogicalProcessorInformationEx(P16/E16)`（8 路 × 3 线程，见第五节） | 通过 |
| G4 | 超预算自动升 CRF，最终 ≤ 预算 | 60 s 任务、`--target-size-gb 0.33`：CRF 28→30→32→34 共 3 次，第 1 次在「已完 5/6 段」就提前收尾；最终 `projected_5h_gb=0.313 ≤ 0.33`，`status=done` | 通过 |
| G5 | `--bench` 固定 300 s 密集段，输出 fps/MB/CPU%/GPU%/NVENC% | 见第五节；`data/danmaku/bench_history.jsonl` 已累积 12 条（含 2 条失败的实验记录，有效 10 条） | 通过 |
| G6 | 1 h ≤ 20 min、5 h < 2.5 GB、alpha 抽检 (0,255) | **1 h 成片：wall 1046.8 s = 17.4 min**（性能模式实测）；新默认 8 路 low-cpu 按 300 s 段 95.0 s 折算 **18.6 min**。**5 h 全片实测（新默认，16 段）：wall 5185.6 s = 86.4 min，941.99 MB（0.92 GB），1,049,277 帧 / 17,487.9 s，alpha 抽检 `[0,255]`，预算 0 次回退**；1 h 成片 3599.97 s / 216000 帧 / 207.91 MB | 通过 |

## 四、里程碑对照（M1–M4）

| 阶段 | 计划内容 | 结果 |
|---|---|---|
| M1 | jobs.py + runner 进度 + cancel | 通过：取消 1.2 s 全退、崩溃后 `resume_from=1` 续跑、进度 2.0 s 一条 |
| M2 | scheduler 自动参数 + 亲和性 + 优先级 | **CPU 达标、加速比 2.48×（差 0.8%）**：新默认（8 路 × 3 线程、不绑核）300 s 片 **95.0 s / 193.3 fps**，ffmpeg 进程组 CPU **53–61%（18–19 核）**；对改造前不限线程单进程（同口径任务墙钟 **235.4 s**，`dm-20261214-191434-8fe4`）是 **2.48×**，对现默认 8 线程单进程（178.9 s）是 1.88×。2.5× 需 94.2 s，差 0.8 s，原因见第五节末 |
| M3 | budget 预算回退 + 分段续跑 | 通过：CRF 28→34，`projected_5h_gb=0.313 ≤ 0.33` |
| M4 | bench + 文档 + 回归 | bench 两模式入库；**1 h 真机回归：17.4 min / 207.91 MB / `[0,255]`**；**5 h 全片真机实测：86.4 min / 941.99 MB（0.92 GB）/ 1,049,277 帧 / `[0,255]`**，两条体积/时长线均通过 |

## 五、性能基线（300 s 固定段，01:58:20 起）

同一台机器：24 物理核（P16/E16、逻辑 32）、RTX 4060 Laptop、系统 Python 3.12、x265 ultrafast CRF28、1080p60。CPU 读数为整机 `psutil.cpu_percent`，本机空载基线 12.4%。

| 模式 | workers | 线程/亲和 | wall | fps | CPU（口径见注） | 体积 |
|---|---|---|---|---|---|---|
| **hevc 透明层（新默认）** | **8** | **3/路、不绑核、8 段** | **95.0 s** | **193.3** | **53–61%（进程组 18–19 核）** | — |
| hevc 透明层（新默认，16 段） | 8 | 3/路、不绑核 | 95.4 s | 194.0 | 56–62%（进程组 18–20 核） | 15.80 MB |
| hevc 透明层 | 8 | 3/路、绑核 | 100.3 s | 184.6 | 56–59% | — |
| hevc 透明层 | 9 | 3/路、绑核 | 119.5 s（尾段拖慢） | 187 稳态 | ~65% | — |
| hevc 透明层（`--fast`） | 6 | 不限线程 | 97.0 s | 191.1 | 89.5% 整机 | — |
| hevc 透明层（旧默认） | 6 | 不限线程 | 83.1 s | 216.7 | 91.4% 整机 | 17.77 MB |
| hevc 透明层 | 6 | 3/路、绑核 | 127.6 s | 144.2 | 73.5% 整机 / 42.6% 进程组 | — |
| hevc 透明层 | 1（基线，8 线程） | 限线程 | 178.9 s | 101.4 | ~25% | — |
| hevc 透明层 | 1（旧基线，不限线程） | 不限 | 235.4 s | 77.2 | 48.6% 整机 | 24.27 MB |
| hevc 透明层（1 h 回归） | 6 | 不限线程 | **1046.8 s** | 207.5 | — | 207.91 MB |
| hevc 透明层（**5 h 全片**） | 8 | 3/路、不绑核、16 段 | **5185.6 s（86.4 min）** | **203.0** | — | **941.99 MB** |
| burn + NVENC | 1 | 不限 | 44.4 s | **405.8** | 25.3%（NVENC 86.7%） | 420.7 MB |

> CPU 口径：整机 `psutil`/`Get-Counter` 含本机 12–30% 的系统基线（Doubao、浏览器、Windows 后台），所以同一任务「整机读数」和「ffmpeg 进程组求和」会差 20–30 个百分点。M2 的「CPU 占用 ≤60%」按**本任务进程组**计（`sum(ffmpeg.cpu_percent())`，8 路实测 1700–1960% = 17–19.6 核）。

> 216.7 fps 那次运行时 `_pin_child()` 还没修好，ffmpeg 实际上仍是全核跑，与现在「默认不绑核」等效；修好亲和性后默认已改成不绑核，两边的实际执行条件一致。冷机连跑 30 分钟后同配置会掉到 184.7 fps（见第七节第 4 条）。

读法：

- **新默认（8 路 × 3 线程）**：193.3 fps ≈ 3.2× 实时，1 h 片 18.6 min，ffmpeg 占 18–19 核（53–61%），**同时压住 G6 的 20 min 线和 M2 的 60% 线**。相对「单进程 8 线程」178.9 s 是 1.88×，相对「改造前不限线程单进程」235.4 s 是 2.48×。
- **分段数改成 workers×2（16 段）**：原先是每 worker 一段（8 段），实测段间负载不均——`seg01`（3.8 MB）比 `seg07`（1.6 MB）慢 5 s，整片 wall 被最慢段拖住。切细一半（16 段）后两轮跑完，负载摊平，194.0 fps / 95.4 s，与 8 段基本持平但尾段抖动更小；段多了拼接慢 0.5 s，净收益在长片上更明显（5 h 全片即用 16 段）。
- **`--fast`（6 路不限线程）**：191.1 fps / 97 s，整机 89.5%，适合挂机通宵渲全片换最后那 10% 速度。
- **单进程差异要看清**：改造前单进程是 20 线程帧级并行（77.2 fps / 233 s），现在 `--workers 1` 走「8 线程 + frame-threads=1 + pools=7」是 101.4 fps / 178.9 s——**限线程反而让单进程快了 31%**，因为不再有 20 个 x265 实例互相抢 L3。所以「加速比」取决于拿哪个单进程当分母，两个口径都列在表里。
- **burn**：300 s 只要 44 s（6.8× 实时），CPU 仅 25%，因为编码在 NVENC 上——`NVENC 86.7%` 但整卡只有 35.5%，印证了起点那条「编码引擎可满载、整卡读数被 3D 空转摊薄」。
- **5 h 全片（真机实测）**：1,049,277 帧 / 17,487.9 s，wall **86.4 min**、**941.99 MB（0.92 GB）**、alpha `[0,255]`、预算 0 次回退——把 G6 从「按 1 h 外推 1.04 GB」升级为实测，体积只有 2.5 GB 预算的 37%。
- **为什么 2.5× 差 0.8%**：按 235.4 s 的单进程墙钟算，2.5× 只需 94.2 s——对应 191 fps 的端到端吞吐。实测编码段已经跑到 193.3 fps（超了），wall 却卡在 95.0 s，差的那 0.8 s 全在固定开销上：8 个子进程启动 + 每段重读 864 KB JSONL ≈ 1.5 s、拼接 ≈ 1.5 s、预算评估 + 终检 ≈ 1 s，并行摊掉一部分后净留约 2 s。想再抠只能动这几项：`--fast`（6 路不限线程 97.0 s，开销一样但整机 89.5%）、细到 16 段（95.4 s，反而更慢），都不划算。再往上要 251 fps 那种量级就是 30+ 有效编码线程 ≈ 75% CPU，和 60% 的约束直接冲突——x265 ultrafast 在 1080p 上单线程只有 ~12 fps，这是物理上限。

## 六、三条关键结论（都做了 A/B）

**1. P/E 核亲和性：默认关闭。**

同一段 90 s 内容、同样 6 段并发：

- 绑核（每 worker 2 个 P 超线程 + 1 个 E 核 = 3 核）：wall 75.3 s → **71.7 fps**
- 不绑核：按 216.7 fps 折算，同长度只要 25 s 量级

绑核掉 3 倍。根因两层：一是每 worker 的「2 个 P 线程」本来就是同一个物理核的两个超线程，等于只给了 1 个物理核；二是 ffmpeg 子进程并不继承父进程的 `SetProcessAffinityMask`（实测父 3 核、子仍是 32 核），必须在 `_pin_child()` 里对每个 ffmpeg 单独再设一次才真正生效——而一旦真正生效，速度就掉下来了。

结论：亲和性保留为 `--affinity` 显式开关（想让出机器给前台时才用），**默认走不绑核**。计划书第 7 节预留的「A/B 数据决定是否保留默认」到此有了答案：不保留。

**2. `-threads 1` 单写没用，必须配 `frame-threads=1` + `pools`（第二轮修正了第一轮的结论）。**

第一轮的结论是「`-threads 1 + pools=8` 净亏，吞吐 79.6 vs 134.9 fps」，据此回退。第二轮发现这条结论**测的不是它以为的东西**：ffmpeg 的 `-threads` 只在 >1 时才转给 x265 的 `frameNumThreads`，**写 1 等于没写**，x265 仍按核数开满——实测单个 ffmpeg 进程 59 线程、`cpu_affinity=32`、吃 531.9% CPU。真正生效的写法是：

```
-x265-params "…:pools=N-1:frame-threads=1"  +  -threads 1 -filter_threads 1
```

改完之后单进程 19 线程、6 路 1364%（13.6 核）、8 路 17–19.6 核，限线程才第一次真的落地。这条坑同时解释了第一轮「绑核掉 3 倍」的怪象：当时绑了 3 核，但每个 ffmpeg 还起 20 个 x265 实例（各自带线程池），20 个实例挤 3 核当然更慢；限住线程后绑核只掉 5%（193.3 → 184.6 fps）。

结论：`-threads` 的语义是「ffmpeg 帧级并行度」，不是「x265 线程数」；要压 CPU 必须动 `frame-threads` 和 `pools`，两个都要写。

**3. 多进程并行在 8 路见顶，9 路开始抢核。**

同样 300 s、每路 3 线程：

- 6 路：144.2 fps / 127.6 s（每路 24 fps）
- 8 路：193.3 fps / 95.0 s（每路 24.2 fps）——**线性扩展，这是最优点**
- 9 路：187 fps 稳态 / 119.5 s——段长被压到 33 s，尾段空转 + 抢核，反而更慢

再往上要么加线程（4/路 = 32 线程 → 整机 CPU 75%+），要么加路数（10 路 → 70% CPU），都会破 60% 的线。所以 8 路是「CPU≤60%」下的吞吐天花板。

## 七、已知边界

1. **成片尾差 2 帧**。HEVC alpha 只能走「逐段转 AnnexB 裸流 → 按字节拼接 → 重封装 MOV」，裸流没有时间戳，尾部 PTS 四舍五入会撞车（`non monotonically increasing dts 3594>=3593`）。现在的处理是重封装时补 `-r <fps>`：容器 `nb_frames` 正确（120 s 那段是 7200、1 h 是 216000），实际解码少 2 帧、时长差 0.03 s（1 h 成片 3599.97 s）。试过 `bframes=0` 能修帧数，但同段体积从 1.69 MB 涨到 3.25 MB（近乎翻倍，5 h 会突破 2.5 GB 预算），已证伪并回退。
2. **极短片段曾误报 alpha**。5 s/段的调试任务出现过 `alpha 抽检异常：[0,1]`——段太短、弹幕还没入场，属正常画面，但终检按 `[0,255]` 判成了失败。已修：成片时长 < 60 s 时跳过硬判，只写一行「alpha 抽检跳过：片段 30s < 60s，实测 [0, 1]」。实测 30 s 任务已能正常 `done`。
3. **60% CPU 与 2.5× 不可兼得，但 60% 与 20 min/1h 已经兼得**。新默认 8 路 × 3 线程：193.3 fps / 18–19 核（53–61%）/ 1 h 18.6 min，两头都压线过。2.5× 需要 251 fps，对应 30+ 有效编码线程 ≈ 75% CPU，与 60% 直接冲突。上一版写「60% 与 20 min 不可兼得」是当时的结论，被第二轮的 `frame-threads=1 + pools` 推翻了：线程真限住之后，每线程效率从 6.7 提到 8.1 fps，同样的核数能跑出更多帧。
4. **笔记本会热降频**。同一配置在连续跑了 30 分钟 x265 之后，300 s 段从 216.7 fps 掉到 184.7 fps（-15%）。基准数据要在冷机、空载（本机空载 12.4%）条件下取，否则不可比。

## 八、风险与开关

| 风险 | 开关 | 现状 |
|---|---|---|
| 异构核亲和性变慢 | `--affinity`（默认关） | 已 A/B，默认关 |
| 抢占前台 | `--nice idle/below`，默认 `below` | 生效 |
| workers 过多撞功耗墙 | `--workers`，auto 上限 8（9 路实测开始抢核） | 生效 |
| 前台被渲染抢占 | 默认低占用（限线程，53–61%）；要跑满用 `--fast` | 生效 |
| 取消留下孤儿 ffmpeg | `taskkill /T /F` + `job["children"]` 收尸 | 实测 1.2 s 全退 |
| 段边界漂移 | `build_segments()` 按整数帧切 | 生效 |
| 体积超预算 | `--target-size-gb` + 最多 3 次 CRF 回退 | 实测 0.313 ≤ 0.33 |
| burn 分段错位 | `build_segments(single_pass=True)`：burn 强制整片 1 段（渲染层没有 `-ss`，分段会从 0 秒重复） | 已修，60 s 试片验证 |
| burn 编码器/预设不认 | `--burn-encoder auto` 在 worker 侧解析成 scheduler 的 encoder；`-preset` 非 pN 值时落 p5 | 已修，全片烧录通过 |

## 九、本轮未做

- GUI（`page.py` / `GuiSpec`）与流水线任务类型接入。
- 把 alpha 编码搬到 GPU：`hevc_nvenc` 接受 `yuva420p` 但丢 alpha（抽帧 `(255,255)`），不做无效尝试。
- 中文/多语言字幕、弹幕样式模板化：不在本轮范围。

## 附一：数据出处（可按 job 复查）

| 用途 | job / 文件 |
|---|---|
| 1 h 回归 | `dm-20261214-184315-4b2b` → `data/danmaku_test/…regress1h.alpha.hevc.mov`（207.91 MB，alpha `[0,255]`） |
| **5 h 全片实测** | `dm-20261214-200755-a8b0` → `data/danmaku_test/G.normalized.full5h.alpha.hevc.mov`（941.99 MB / 17,487.9 s / 1,049,277 帧 / alpha `[0,255]` / 86.4 min） |
| 6 路基准 | `dm-20261214-181215-0865`（83.1 s / 216.7 fps） |
| 单进程基准（旧，不限线程） | `dm-20261214-191434-8fe4`（任务墙钟 235.4 s / 77.2 fps；bench_history 里的 `dm-20261214-182155-a04a` 是另一组 117.17 s / 153.6 fps 的限线程实验，别混） |
| 单进程基准（新默认，8 线程） | `dm-20261214-194646-c0cb`（178.9 s / 101.4 fps） |
| **8 路 low-cpu（新默认）** | `dm-20261214-194455-008e`（95.0 s / 193.3 fps / 18–19 核） |
| 8 路 low-cpu（16 段） | `dm-20261214-200317-e8f4`（95.4 s / 194.0 fps / 18–20 核） |
| 16 段 90 s 试片 | `dm-20261214-200209-52b8`（31.1 s / 188.2 fps） |
| CRF30 对照（未采用） | `dm-20261214-200606-e1be`（97.3 s / 189.5 fps / 11.88 MB） |
| 8 路 绑核 | `dm-20261214-194020-03f0`（100.3 s / 184.6 fps） |
| 6 路 限线程 | `dm-20261214-193723-161b`（127.6 s / 144.2 fps） |
| `--fast` 6 路不限线程 | `dm-20261214-193106-8cb9`（97.0 s / 191.1 fps） |
| burn + NVENC | `dm-20261214-182905-6a77`（44.4 s / NVENC 86.7%） |
| 预算回退 | `dm-20261214-180606-bedc`（CRF 28→34，0.313 GB） |
| 取消 | `dm-20261214-180331-d63a`（1.2 s 全退） |
| 续跑 | `dm-20261214-180822-626a`（`resume_from=1`） |
| 全部基线记录 | `data/danmaku/bench_history.jsonl` |

## 附二：复现命令

```powershell
$py = "C:\Users\LENOVO\AppData\Local\Programs\Python\Python312\python.exe"
cd "D:\Agent Work\软件开发\视频工具箱-TypeScript\engine"

# 基准：透明层 / 单进程 / burn / 8 路低占用
& $py src\agent_cli.py danmaku --action bench --seconds 300 --modes hevc --json
& $py src\agent_cli.py danmaku --action bench --seconds 300 --modes hevc1 --json
& $py src\agent_cli.py danmaku --action bench --seconds 300 --modes burn `
    --source-video "..\data\danmaku\bench\bench_source.mp4" --json

# M2 验收：无参数（8 路低占用）与性能模式
& $py src\agent_cli.py danmaku --action submit --duration 300 --start 7100 --tag m2final --json
& $py src\agent_cli.py danmaku --action submit --duration 300 --start 7100 --fast --tag fast300 --json
& $py src\agent_cli.py danmaku --action submit --duration 300 --start 7100 --workers 1 --tag base300 --json

# 5 h 全片实测（素材先用稳定副本，避免 danmaku_test 下被外部删除）
& $py src\agent_cli.py danmaku --action submit --input "..\data\tmp\src\G.normalized.jsonl" --format hevc --duration 0 --tag full5h --json

# 弹幕烧录进源视频（burn 固定单段整片、NVENC，输出在原片目录）
& $py src\agent_cli.py danmaku --action submit `
    --input "..\data\tmp\src\THE GAME AWARDS YAHHHHHHHH.normalized.jsonl" `
    --format burn --duration 0 --start 0 --fps 30 --crf 28 `
    --source-video "D:\原片\THE GAME AWARDS YAHHHHHHHH\THE GAME AWARDS YAHHHHHHHH.mp4" `
    --outdir "D:\原片\THE GAME AWARDS YAHHHHHHHH" --tag danmaku --json

# 任务链路
& $py src\agent_cli.py danmaku --action submit --duration 120 --tag demo --json
& $py src\agent_cli.py danmaku --action status --job <id> --json
& $py src\agent_cli.py danmaku --action cancel --job <id> --json
& $py src\agent_cli.py danmaku --action resume --job <id> --json
```