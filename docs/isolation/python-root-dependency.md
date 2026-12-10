<!-- @version 4.22.5 -->

# 视频工具箱（TypeScript 版）对 Python 引擎根 `D:\Agent Work\软件开发\视频工具箱` 的依赖

审计对象：`D:\Agent Work\软件开发\视频工具箱-TypeScript`（Electron + TS）。
被审计的"程序以外"对象：Python 引擎根 `D:\Agent Work\软件开发\视频工具箱`（下称 **PY 根**）。

结论先说：**PY 根不是可选的调试依赖，而是这个程序的功能主干。** 9 个 Python 入口里有 7 个被生产代码直接 spawn；
剥掉 PY 根，字幕、媒体、编辑器、素材库、流水线、直播、播放器七条链路在 `spawn` 阶段就失败，不是"降级可用"。

---

## 1. 入口面：生产代码直接 spawn 的 9 个 Python 脚本

| # | 入口（相对 PY 根） | 谁在调 | 失败面 |
| --- | --- | --- | --- |
| 1 | `src\agent_cli.py` | `services\python-cli.ts:191`（默认入口）；`services\asr-engine-sync.ts` 走 `agent_cli.py settings patch` | CLI 主干、设置读写、模型/引擎自检 |
| 2 | `src\features\_settings_cli.py` | `services\settings.ts`（设置页 Python 侧） | 设置项的 Python 侧校验/落盘 |
| 3 | `src\features\_subtitle_cli.py` | `services\subtitle-python.ts` | 字幕生成、校准、导出 |
| 4 | `src\features\_media_cli.py` | `services\media-python.ts:78` | 切片、转码、抽帧 |
| 5 | `src\features\_editor_cli.py` | `services\editor-python.ts:56` | 时间轴装载/保存（字节级 round-trip 靠它） |
| 6 | `src\features\library\_library_cli.py` | `services\library-python.ts:64` | 素材库索引与检索 |
| 7 | `src\features\_pipeline_daemon.py` | `services\pipeline-daemon.ts:361` | 流水线常驻守护 |
| 8 | `src\features\_live_daemon.py` | `services\live-daemon.ts:342` | 直播链路守护 |
| 9 | `src\features\_player_daemon.py` | `services\player-daemon.ts:257` | 播放器守护（P4 在途，入口可被 `VT_PLAYER_SERVICE_ENTRY` 覆盖） |

除入口脚本外，PY 根还提供 **运行期代码**：`src\`（17.8 MB，含 `calib_core`、`data` 等包）被 Python 侧 `import`；
删掉 `src` 只剩入口文件同样跑不起来。

## 2. 二进制面：PY 根 `tools\` 下被直接调用的可执行体

| 二进制 | 引用点 | 性质 |
| --- | --- | --- |
| `tools\python\python.exe`（3.12.10，`site-packages` 2.45 GB） | `python-runtime.ts` 解析结果 | **硬依赖**：唯一带 `soundcard` 等轮子的解释器 |
| `tools\python\pythonw.exe` | 同上（无控制台场景） | 硬依赖 |
| `tools\ffmpeg.exe` / `tools\ffprobe.exe` | `services\ffmpeg.ts:49-55,65-95` | 硬依赖（回退到 PATH 上的 ffmpeg 属于兜底，非等价） |
| `tools\mpv\libmpv-2.dll` | `services\player-daemon.ts:290` | 硬依赖（播放器渲染后端） |
| `tools\yt-dlp.exe` | 下载链路 | 硬依赖 |
| `tools\deno.exe` | 脚本运行时 | 软依赖（仅特定处理链） |
| `tools\_crispasr_runtime.zip` | ASR 运行时包 | 硬依赖（首次展开） |

`site-packages` 2.45 GB 是这个依赖最贵的一块：它不是"装个 python 就行"，而是**特定版本的整套轮子**。
用系统 `py -3.12` 替换会缺 `soundcard`，`test:voiceprint:filter` 一类用例直接红（详见 `docs/round9/env-harness-probe.md`）。

## 3. 数据面：PY 根同时是程序的**可写**数据目录

这一块比代码耦合更隐蔽——程序把 PY 根当自己的用户数据目录在用：

| 路径 | 读/写 | 证据 |
| --- | --- | --- |
| `<PY 根>\data\config.json`、`ai_config.json`、`credentials.json` | 读写 | `settings` 链路；`test:settings` 的单源路由断言就在防"第二配置源" |
| `<PY 根>\data\calib_sync_state.json`、`calib_sync_kb_base.json`、`calib_sync_base.py` | 读写 | 校准同步；本次冒烟中 `calib_sync_kb_base.json` 被外部读 145 次 |
| `<PY 根>\data\pipeline_state.json`、`live_config.json`、`subtitle_style.json` | 读写 | 守护进程状态 |
| `<PY 根>\subtitle_learned_kb.json` | 读写 | 学习词库；本次冒烟中被外部读 146 次（最高频） |
| `<PY 根>\data_dir.txt` | **写** | `settings-actions.ts:198`——TS 侧直接往 PY 根写一个指针文件 |
| `<PY 根>\data\*` 整目录 2.4 GB | 读写 | 缓存、模型、样本 |

也就是说：**"只读挂载 PY 根"这个假设不成立**。真要把 PY 根移出工作区，`data_dir.txt`、`data\*.json`、
`subtitle_learned_kb.json` 这三类写入必须先改到 `VT_DATA_ROOT` 之下，否则程序会在别人机器上写不进去而静默失败。

## 4. 发现逻辑：PY 根是怎么被找到的

`services\python-runtime.ts`：

1. `VT_PYTHON_ROOT`（显式指定，原样使用，不猜测）；
2. 应用内 `python\`、`resources\python\`（打包态）；
3. `path.resolve(appPath, '..', '..', '..', '视频工具箱')` —— v2 monorepo 开发布局，**硬编码目录名**；
4. `..\视频工具箱`、`..\..\视频工具箱` 两条兜底。

判定条件固定为 `existsSync(join(root, 'src', 'agent_cli.py'))`（`python-runtime.ts:25`）。
含义：**换机器、换目录名、换相对深度，四条候选全断**，只能靠 `VT_PYTHON_ROOT` 手动指路。

同类硬编码还有：

- `tools\parity\decision-parity.mjs:22`、`tools\parity\library-parity.mjs:25`：默认值直接写死 `D:\Agent Work\软件开发\视频工具箱`；
- 测试 harness 默认 `path.resolve(TS_ROOT, '..', '视频工具箱')`；
- `services\voiceprint-filter.ts:352-380`：用 `python -c` 且 `cwd=<PY 根>\src` 运行，等于要求 PY 根的 `src` 可作为工作目录被 `import`；
- `services\library-native.ts:70`：素材库数据根落在 PY 根；
- `services\calib-migration.ts:372`：读 `<PY 根>\data_dir.txt` 做迁移。

## 5. 依赖分级（静态判定）

| 级别 | 含义 | 项 |
| --- | --- | --- |
| **hard** | 缺了功能直接不可用，且无等价替代 | 9 个入口中的 7 个（CLI/字幕/媒体/编辑器/素材库/流水线/直播）、`python.exe` + `site-packages`、`ffmpeg/ffprobe`、`libmpv-2.dll`、`src\` 运行期包、`data\` 读写 |
| **soft** | 缺了降级或仅特定功能受影响 | `deno.exe`、`yt-dlp.exe`（下载链路可绕）、`_player_daemon.py`（入口可覆盖） |
| **test-only** | 只有测试/工具在依赖 | `tools\parity\*.mjs` 的硬编码默认值、harness 默认相对路径、`test:editor:electron` 依赖仓库根 `out\` 旧产物 |

## 6. 解耦建议（按性价比排序）

1. **把 `data_dir.txt` 与 `data\*.json` 的写入改为 `VT_DATA_ROOT` 优先**——这一条不改，PY 根永远无法只读挂载。
2. **给 `python-runtime.ts` 加一条"配置化 PY 根"持久项**（当前只有环境变量），避免每次换机器都要设 `VT_PYTHON_ROOT`。
3. **`tools\parity\*.mjs` 的默认值改成 `../视频工具箱` 相对解析**，去掉 `D:\` 绝对路径（这是唯一写死盘符的地方）。
4. `site-packages` 2.45 GB 属于发布体积问题：若走"随包分发"，需要确认 `soundcard` 等二进制轮子在各目标机的可加载性。
5. 把 `ffmpeg/ffprobe/mpv` 的解析顺序写成显式清单（当前 `ffmpeg.ts` 里是隐式回退），便于排障。

---

## 7. 隔离实测：谁是真的"非它不可"

同一组 11 个 Python 相关套件，在四种 PY 根内容下各跑一遍（沙箱、拒绝所有越界写）：

| 场景 | PY 根内容 | 通过 |
| --- | --- | --- |
| A | 完整 PY 根（只读挂载） | 8/11（3 个红项均为隔离台自身缺陷） |
| B | 空目录，连 `src\agent_cli.py` 都没有 | 2/11 |
| C | 只有 `src` 副本，用系统 Python 3.13 | 2/11 |
| D | `src` + `tools\python`（捆绑 3.12），无 `data`、无 `ffmpeg` | 2/11 |

三条硬结论：

1. **`src` 是"能启动"的最低门槛。** 只有 `+src` 时 `test:smoke` 从红转绿——但它也是唯一一条这样的链路。
2. **`tools\ffmpeg.exe` 是第二道门槛。** C、D 两轮里 `test:media:python` 的报错都直指
   `缺少 media 测试依赖：…\tools\ffmpeg.exe`；`test:subtitle:python` 也在这两轮由绿转红。
3. **`data\*.json`（KB）是第三道门槛，而且比解释器更"硬"。** D 给了完整 3.12 解释器，`status-info`
   能起 Python 进程、却拿不到 19/19 功能态；`host:calib`、`library:python`、`pipeline:python` 依旧红。
   也就是说：**换台机器只拷 `src` + `tools` 不够，`data` 目录里的知识库和配置同样是运行期必需**。

### 7.1 最值得注意的一条：Python 在 import 阶段就会写 PY 根

隔离台在 deny 模式下捕获到的越界写**全部指向 PY 根**，且都发生在 `test:voiceprint:filter` 启动 Python 后的
导入阶段（8 次 `mkdir`）：

```text
data\  data\downloads  data\thumb_cache  data\tmp  data\calib_sync  data\calib_sync_remote  logs\  .cache\
```

该套件**在写入被拒后仍然 PASS**——说明这些失败被 `except` 吞掉了。后果是：
把 PY 根改成只读挂载，程序不会报错，只会**静默不落盘**（缓存不建、日志不写、同步目录缺失）。
这比"直接崩溃"更难发现，也是解耦建议第 1 条必须优先做的原因。

### 7.2 读取侧的热点

| 文件 | 次数 | 说明 |
| --- | --- | --- |
| `data\calib_sync_kb_base.json` | 211 | 校准知识库底座 |
| `subtitle_learned_kb.json` | 211 | 学习词库（在 PY 根**根目录**，不在 `data\` 下） |
| `subtitle_calib_merged.py` | 68 | **PY 根根目录下的运行期脚本**，不属于 `src` 包；只拷 `src` 会漏 |

最后一行容易被忽略：PY 根根目录还散落着被 import/执行 `.py`，做"只搬 src"的迁移时会直接断。

