<!-- @version 4.22.5 -->

# 视频工具箱（TypeScript / Electron / React / Vite）

> 当前版本：**v4.22.5 开发版**（TypeScript 客户端）。

## 版本与文件清单

- 全部已跟踪文件的归属版本、`@version` 标记与 git blob SHA-1 见 [`文件版本清单.md`](文件版本清单.md)。
- 打标：`npm run version:stamp`；生成清单：`npm run version:manifest`；校验：`npm run version:stamp:check`。

原 PyQt5（qfluentwidgets，Fluent 深色风格）版「视频工具箱」的桌面复刻程序，本轮已把底层从「单文件 JS + 静态 HTML」整体重写为 **TypeScript + Node.js + Electron + React + Vite** 架构。

> 界面与品牌保持 1:1；**「字幕处理」四个分段（任务创建 / 语音转录 / 字幕翻译 / 字幕校准）是真实可运行功能**。
> 设置页的 AI / ASR / 目录三组已接 Python 设置服务（读写均落在 Python 配置，settings 可整目录拔插）；翻译、校准等未迁分组仍走原 TS `config.json`。
> 视频下载、音画合并、视频库、字幕编辑、流水线目前仍为界面演示，按钮给出演示反馈。

## 技术栈

| 层 | 技术 |
| --- | --- |
| 桌面容器 | Electron 45.5（无边框窗口、自定义标题栏、contextIsolation + sandbox） |
| 主进程 | Node.js 24.22.3（Electron 内置）+ TypeScript 5.9，业务全部拆成类型化 service |
| Agent Host | `apps/agent-host`：utilityProcess / stdio 双传输，RPC 协议见 `@vt/shared`（已由 Main 的 `AgentHostSupervisor` 托管） |
| 渲染层 | React 19（函数组件 + Hooks，无额外状态库） |
| 构建 | Vite 8 + electron-vite 6，主进程 / preload / renderer 三端独立打包；npm workspaces |
| 编码 | `iconv-lite`（UTF-8/UTF-16/GB18030/Big5/Shift-JIS 字幕解码） |
| 测试 | `tsx` + node:test（单元/契约）+ Electron 真实建窗冒烟 |

## 运行

需要 **Node.js 24 LTS（>=24 <25）**。仓库内置便携构建机时，先把 PATH 前置：

```powershell
$env:PATH = "$PWD\.tools\node-v24.22.3-win-x64;$env:PATH"
node -v      # v24.22.3
```

```bash
npm install          # workspaces 安装 Electron / React / Vite / TypeScript
npm run dev          # 开发模式：Vite HMR + Electron 自动启动
npm run build        # shared → agent-host → desktop 全量构建
npm start            # 预览构建产物（electron-vite preview）
npm run test:p0      # P0 门禁：单元/契约/静态检查/冒烟，证据写 docs/baseline/
npm run golden:check # 黄金语料哈希校验
npm run test:calib   # 校准逐字节等价测试（12 种片源模式 + fix-en/endo/CRLF/BOM）
npm run test:smoke   # 构建后真实建窗，走 IPC 跑一次校准并与 Python 期望比对
```

npm run test:settings          # 设置契约 / 密钥脱敏 / Python 根发现 / config 所有权
npm run test:settings:python   # 真实 Python + 临时数据根，验证 AI/ASR/dirs 落盘且不碰真实配置
npm run test:settings:electron # 假 CLI：设置页渲染 + get/patch/test 桥接
npm run test:settings:real     # 真实 Python：启动自动发现 + 真实 get/patch（临时数据根）
npm run test:settings:plug     # settings 整目录拔插（临时副本，finally 恢复）
```

首次 `npm install` 会下载 Electron 本体（约一百多 MB）。网络受限时可换镜像：

```bash
npm config set registry https://registry.npmmirror.com
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
npm install
```

npm 11 默认不执行依赖的 install scripts。若 `node_modules/electron/dist/electron.exe` 不存在，手动补一次：

```powershell
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
node node_modules/electron/install.js
```

## 数据与路径（不写系统盘）

运行期所有可写数据集中在 `<基目录>/userData`，打包态基目录是安装目录，开发态是仓库根；`VT_DATA_ROOT` 可覆盖基目录。

- `userData` 同时是 Electron 的 `userData` / `sessionData`：配置、校准作业、Chromium 缓存都在这里。
- 临时文件在 `userData/tmp`，并同步 `TEMP` / `TMP` / `TMPDIR` 给 ffmpeg、Python、SQLite 等子进程。
- 首次启动会把旧 `%APPDATA%\视频工具箱` 的 `config.json`、`settings.json`、`calib-jobs` 和小型 JSON 复制过来，已存在的文件不覆盖。
- 历史临时残留可用 `npm run clean:temp` 清理；先 `node tools/maintenance/clean-temp.mjs --dry-run` 看清单，`--age-hours 1` 可缩短保留期。

## 目录结构（v2 monorepo）

```
视频工具箱-TypeScript/
├── apps/
│   ├── desktop/                 # @vt/desktop：Electron Main / Preload / Renderer
│   │   ├── electron.vite.config.ts
│   │   ├── tsconfig.node.json / tsconfig.web.json
│   │   ├── out/                 # 构建产物（gitignore）
│   │   └── src/{shared,main,preload,renderer}
│   └── agent-host/              # @vt/agent-host：utilityProcess / stdio 双传输
│       ├── src/main.ts
│       ├── src/rpc/dispatcher.ts
│       ├── src/transport/{types,stdio,electron-parent-port}.ts
│       └── dist/agent-host.cjs  # esbuild CJS 产物（gitignore）
├── packages/
│   └── shared/                  # @vt/shared：RPC 契约与跨进程类型
├── python/
│   └── calib_mcp_server.py      # 零依赖 MCP stdio 骨架（calib_ping）
├── tools/                       # 契约 / 字幕 / 设置 / 门禁 / spike / 语料
├── docs/                        # 计划书、ADR、P0 报告、基线清单
├── installer/                   # 自研安装器（C# + PowerShell）
├── tsconfig.base.json           # 公共编译选项
└── tsconfig.json                # solution references
```

## 架构要点

### 1. 进程与包边界

- **主进程**只做 Node 能做的事：文件对话框、配置落盘、ffmpeg、HTTP 请求、字幕读写。代码在 `apps/desktop/src/main`。
- **Agent Host**（`apps/agent-host`）作为独立 utilityProcess 运行，具备 stdio 传输与 `host.ping/capabilities/status/shutdown`；Main 的 `AgentHostSupervisor` 负责 SHA256 校验、退避重启与 RPC。
- **preload** 用 `contextBridge` 暴露 9 个冻结对象（`api` / `winControls` / `playerControls` / `pipelineControls` / `liveControls` / `livePlane` / `agentHost` / `filePath` / `vt`），业务 invoke 共 38 个（含 `calibAgent:command`）；渲染层拿不到 `ipcRenderer`、`fs` 或 `child_process`。
- **渲染层**不直接发 IPC 字符串：所有通道参数/返回值在 `apps/desktop/src/shared/types.ts` 有类型，`ipcMain.handle` 与 `ipcRenderer.invoke` 两侧共用同一套 DTO。
- 两个窗口（主窗口 / Live 悬浮窗）均保持 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；外部新窗口一律 deny，`http(s)` 交系统浏览器。
- **发布布局**：应用代码打包进 `resources/app.asar`；Agent Host、Python MCP、Python embeddable 与引擎快照放在 `resources/app.asar.unpacked`，`runtime-manifest.json` 同时校验 ASAR 本体和外部文件哈希。


### 2. 事件流

主进程用 `subtitle:log` / `subtitle:progress` 广播带 `scope`（`transcribe` / `translate` / `calib`）的日志与进度；渲染层按 scope 分流到对应面板。preload 的 `onLog` / `onProgress` 返回取消函数，React effect 卸载时自动解绑，避免重复挂载泄漏。

### 3. 状态管理

- 全局配置：`ConfigProvider` 负责未迁分组（翻译 / 校准等）；AI / ASR / 目录在设置页改为 Python 设置快照，`config:set` 已拒绝这三个分区，避免第二写回路径。
- 设置服务：`apps/desktop/src/main/services/settings.ts` 经 stdin 调 Python `settings:get/patch/test`，密钥只写不读；启动时自动发现同级 Python 工程（也可用 `VT_PYTHON_ROOT` 显式指定）。
- 字幕工作台：`useSubtitleWorkspace` 聚合四个分段的文件、选项、日志、进度、忙碌态与动作，面板只负责渲染，保持行为一致。
- 演示板块：本地 `useState` + mock 数据，不产生真实副作用。

## 字幕处理板块（真实功能）

- **任务创建**：多选视频/音频，ffprobe 探测大小与时长，维护待处理列表；「开始任务」把列表带入语音转录并直接开跑。
- **语音转录**：视频先用 ffmpeg 抽取 16k 单声道 mp3，再按 **OpenAI Whisper 兼容**协议 `POST <base>/audio/transcriptions`（multipart，`verbose_json`）调用「设置 → ASR」配置的服务；有 `segments` 用其时间轴，纯文本响应则按句切分并按句长占比估算时间轴；结果写回视频同目录 `<原名>.srt`，可另存。
- **字幕翻译**：读取 .srt 后调用翻译服务，写 `<原名>.<语言>.srt` 并在界面对照。
  - **批量翻译**：可一次拖入多个 `.srt` 或整个文件夹，主进程递归扫描、自然排序并进入单例 FIFO 队列；默认并发 1（一个 Python 进程内再用线程池），已有目标译文默认跳过，输出与单文件同规则写回源目录。
  - **微软翻译**：Edge `translatetext` 免费端点，免密钥、批量请求；
  - **谷歌翻译**：dict-chrome-ex 免费端点，全局 ~8 QPS 限速 + 429 指数退避，启动有连通性预检；
  - **DeepLx**：自建端点（默认 `http://127.0.0.1:1188`，可改）；
  - **DeepL 官方**：需 Key，区分 free/pro 域名。
- **字幕校准**：忠实移植 `subtitle_calib_merged.py` 的名词级校准，片源模式目录按引擎 `calib_core` 的 `MODE_REGISTRY` 对齐（36 项：bi/wuwa-ja/wuwa-ko/wuwa-40ko/wuwa-40ign/wuwa-40pv/wuwa-40reveal/wuwa-40anim/wuwa-40vs/wuwa-showcase/endo/endo-bi/endo-moredev/endo-ja/endo-ko/ak/ak-ja/ak-ko/ak-arcaea/pgr/pgr-en/pgr-ja/hsr/gfl2/limbus/ff14/ffrs/pbz/ssv/tga26/pkm/wwm/zel/wwoc/zho/react）、`--fix-en`、对照报告、仅统计、AI 复校开关。铁律：只改首条中文行（endo 改全部文本行），**序号 / 时间轴 / 空行 / 换行 / BOM / CRLF 一字不动**，单文本行参考 cue 整块跳过。
  - 校准引擎在独立的 Python 工程（`D:\Agent Work\软件开发\视频工具箱`），本仓库通过 `VT_PYTHON_ROOT` 或相邻目录发现；TS 侧只保留适配层与契约测试，不再维护第二套术语表。
  - **Wiki 查证已原生化**：`packages/calib-wiki` 复刻四站 wiki 检索/抓取（`web_search` / `web_fetch` 原生优先，异常或 0 命中回落 Python），并保留名单链 `npm run wiki:roster`；`VT_WIKI_NATIVE=0` 可整体回退。详见 [`docs/wiki-crawl.md`](docs/wiki-crawl.md) 与 `.agents/skills/wiki-crawl/SKILL.md`。
  - **AI 校准**默认关闭，依赖「设置 → 全局 AI」的 OpenAI 兼容密钥；先跑确定性机械校准，再让模型逐块只复校首中文行，破坏时间轴/格式或无法解析的提议一律拒绝并写入报告，任何异常都回退到机械校准结果。

前置条件与边界：

- 需要本机可用的 **ffmpeg / ffprobe**（PATH、随包、参考工程 `tools/` 或 `FFMPEG_PATH` 均可，启动时转录日志会报告自检结果）。
- 转录需要你自己的 ASR 服务地址与密钥；AI 校准需要你自己的 AI 密钥。这些网络/密钥相关功能在无密钥环境下会给出明确提示，不会崩溃。
- 原程序的「本地独立模型 faster-whisper」是 Python 原生推理库，Node 无法直接运行；选该项会明确提示改用 Whisper 兼容服务。
- 配置保存分两条：AI / ASR / 目录写入 Python 设置服务（默认数据根 `data/`）；翻译 / 校准等未迁分组仍写入 Electron `userData/config.json`（Electron 外运行测试时回退到 `config.local.json`）。
- **已知边界**：字幕转录、AI 校准等主进程引擎当前仍从 `AppConfig` 读 AI/ASR 配置；设置页新保存的值不会即时热更新这些旧引擎，待 I3 字幕服务化再统一切到 Python 真源。本轮不把这条旧读取路径伪装成已完成迁移。

## 验证

- `npm run test:calib`：与 Python 参考脚本生成的期望文件比对，覆盖 bi、endo、fix-en、CRLF/BOM 以及 ja、jpe、ko、ak、akko、zho、pgren、wwoc、react、zel 等场景，结果**逐字节一致**（`Buffer.equals`）；pgr 暂无夹具，未纳入自动比对。
- `npm run test:smoke`：真实建窗加载 React 产物与 preload，断言 `window.api` 注入、无渲染层 `console.error`、配置/自检/12 模式正常，并经 IPC 跑通一次真实校准且与 Python 期望逐字节一致。
- `npm run test:ui`：真实点击导航 / 分段 / AI 开关 / 片源模式下拉 / 翻译服务下拉 / 主题切换，验证 React 状态联动与 UI 无报错。
- `npm run test:settings` / `test:ipc` / `test:blocks:self`：设置契约、16 通道（旧 12 逐项 + 新增 4）、门禁自测。
- `npm run test:settings:python` / `test:settings:real` / `test:settings:plug`：真实 Python 临时数据根写入、Electron 真实设置链路、settings 整目录拔插。
- `tsx tools/smoke_translate.ts bing|google`：翻译端点联网冒烟。
- `npx electron tools/electron_shot.js`：把各页面截图到 `tools/shots/` 供目检。

## 与原程序的差异（复刻边界）

- **字幕处理**四分段为真实 Node 实现；校准为参考 Python 逻辑的忠实移植（非子进程调用 Python），翻译/转录走与原内嵌引擎相同的 HTTP 协议。
- 视频下载、音画合并、视频库、字幕编辑、流水线、内嵌字幕等板块仍为静态界面，不加载真实媒体、不执行真实任务。
- 内嵌第三方字幕引擎（VideoCaptioner）约 30 张设置卡片未逐张复刻，转录/翻译只保留主流程所需的关键参数。
- 视频画面、缩略图、波形均为占位/绘制。
- 云母（Mica）窗口材质用深色纯色近似，未调用系统材质接口，保证各机器显示一致。
