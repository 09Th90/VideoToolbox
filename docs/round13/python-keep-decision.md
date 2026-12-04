# W3 决策：哪些链路继续用 Python，为什么（Round13）

> 结论先行：本轮只把「纯 ffmpeg / 文件系统编排、原生收益确定、口径可由 argv 与纯函数锁死」的三条链路切到 TS；
> 依赖 Python 生态（模型、库、调度语义）的四条继续用 Python，并给出可复核的理由与回退方式。
> 这份文档是「决策记录」，不是欠账清单——下列保留项不计入 W3 未交付。

## 1. 已切原生（本轮）

| 链路 | TS 入口 | 切走理由 |
| --- | --- | --- |
| merge-run（音画合并） | `main/services/merge-native.ts` | 全部动作是 scan/pair/ffmpeg argv 组装 + 文件命名；Python 无模型依赖，单次调用要付一次解释器冷启动 |
| split-run（视频切片） | `main/services/split-native.ts` | 同上：解析切点 + 逐段 ffmpeg + ffprobe 校验，纯编排 |
| library.scan / library.thumbs | `main/services/library-native.ts` | 目录遍历 + ffprobe 时长 + 单帧抽取；28 项扩展名表与命名规则是纯字符串逻辑 |

## 2. 保留 Python（不计欠账）

### 2.1 下载 download-probe / download-run / download-cancel

- 引擎本体是 `yt-dlp`——**它本身就是 Python 程序**，TS 侧无论怎么重写都要么内嵌解释器、要么再包一层子进程，等于把同一件事做两遍。
- 该链路的成本结构中，网络与磁盘 IO 占绝对主导（单次下载几十秒到几十分钟），解释器启动的 ~0.2–1s 完全被淹没；原生化的收益在误差范围内。
- 生态细节不可平替：cookie/浏览器导入、NPE（`npe.py`）、格式选优（`deps.py` 42KB 的探测与降级）、封面/信息/字幕整理、限速与续传状态机。
- 结论：保留，且**不在 W4 计划内重写**。

### 2.2 实时字幕 live

- ASR 模型推理（faster-whisper / 本地模型）、分段与时间轴校准、热词与标点策略都在 Python daemon 里；TS 只保留 supervisor + overlay。
- 模型口径不可分叉：一旦 TS 另起一套推理，置信度、分段与断句会与离线链路不一致，用户会看到「同一段音频，实时和离线字幕不同」。
- 结论：保留。TS 侧职责边界（进程守护、事件转发、overlay 渲染）不变。

### 2.3 流水线 pipeline daemon

- 它的价值在**调度语义**：任务 DAG、失败重试、断点续跑、并发上限、状态落盘（`pipeline_state.json`）。
- 它在编排的就是各 Python 特性 CLI；把调度搬到 TS 只会得到一个「用 TS 写、仍在调 Python」的中间层，语义重做一遍、收益为零。
- 结论：保留。

### 2.4 声纹：录入与向量的计算（`filter_srt` 的推理部分）

- 声纹编码器是 192 维 CAM++ 前向 + 自研 fbank/归一化，还带多片段一致性校验、素材体检、库内混淆检查。TS 重写等于重训一套口径，跨端得分不可比。
- 但**执行链**（何时触发、传什么参数、熔断后怎么处置、失败如何隔离）是纯编排——这部分本轮已由 `main/services/voiceprint-filter.ts` 在 TS 侧接管，Python 只负责一次 `filter_srt` 调用。
- 结论：推理保留 Python，编排归 TS。

### 2.5 字幕校准 / 翻译 / 编辑波形等既有链路

- 已在 W1–W2 定案：这些链路绑定学习库、术语表与波形缓存，不属于本轮范围，行为保持不变。

## 3. 可观测的回退方式（任何一条都能一键回旧路）

| 开关 | 值 | 效果 |
| --- | --- | --- |
| `VT_MEDIA_ENGINE` | `native`（默认）/ `python` | merge-run、split-run 走原生或走 `_media_service.py` |
| `VT_LIBRARY_ENGINE` | `native`（默认）/ `python` | library.scan / library.thumbs 走原生或走 `_library_cli.py` |
| `VT_VOICEPRINT_FILTER` | `on`（默认）/ `off` | 转录后声纹筛选执行链总开关 |

分派优先级：显式 `deps.engine` > 注入 `deps.runner`（既有单测语义，等价于 Python wire 路径）> 环境变量 > 默认 `native`。

## 4. 判定标准（以后要再切一条链路，用同一把尺）

同时满足才切：
1. 行为可由**纯函数 + argv** 完整表达，且能用 Python oracle 做逐字节/逐字段差分；
2. 单次调用耗时可被解释器冷启动显著拖慢（秒级以内的小任务）；
3. 不引入模型、学习库、外部账号或网络协议栈；
4. 失败路径可完整枚举（错误码与 partial 语义能一一映射）。

四条缺一，保留 Python。
