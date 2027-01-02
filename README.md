
# 视频工具箱

视频工具箱是一款面向视频二创与字幕制作的 Electron 桌面应用，基于 TypeScript + Node.js + Electron + React + Vite 构建；Windows 提供图形安装器，macOS / Linux 提供 `install.sh` / `install.command` 在线部署脚本。功能覆盖视频下载、音画合并、视频切片、视频库、语音转录、字幕翻译、字幕校准、字幕编辑、实时字幕，以及 8 阶段自动化流水线。

> 当前版本：**v4.31.6 开发版**。

## 版本与发布校验

- 发布版本以 git tag `vX.Y.Z` 为准，源码版本保留在根 `package.json` 与 `apps/desktop/package.json`。
- v4.28.0 起使用轻量化在线安装器：发布校验核对 tag/包版本、`dist/installer/vX.Y.Z/build-report.json`（`version` / `gitRef` / `sourceCommit` / 安装器字节数与 SHA-256）以及 `SHA256SUMS.txt`。
- v4.27.0 及以前的离线安装包才使用 `runtime-manifest.json` 与 `npm run release:verify` 校验 ASAR 和随包运行时哈希；现行在线安装产物不生成该清单。

## 程序说明书

- [用户版](<docs/程序说明书(用户版).md>)：安装、10 页功能、字幕工作流、设置、数据与排错。
- [开发版](<docs/程序说明书(开发版).md>)：进程/IPC、引擎接缝、数据契约、构建发布与门禁。
- [一页速查](<docs/使用说明.md>)：装好即用、最短任务链、常见问题。

## 当前说明

- 自动化页提供内置浏览器（导航/显隐/抓帧）、键鼠模拟控制台（演练/真跑、框选模板、宏序列）、视频拆镜、B 站投稿演练与本机假服务投稿；「真跑」只向内置浏览器发送键鼠事件，B 站投稿永远不会请求真实接口。AI 托管页提供 Agent Host 状态与 RPC 诊断。
- 设置页的 AI / ASR / 校准 / 目录由主进程原生 `settings-store` 持久化，写入统一走 canonical schema；下载、翻译、界面、外观、更新走 TS `config.json`。密钥只写不读。

## 技术栈

| 层 | 技术 |
| --- | --- |
| 桌面容器 | Electron 45.5（无边框窗口、自定义标题栏、contextIsolation + sandbox） |
| 主进程 | Node.js 24 + TypeScript 5.9，业务拆成类型化 service |
| Agent Host | `apps/agent-host`：utilityProcess / stdio 双传输，RPC 协议见 `@vt/shared` |
| 渲染层 | React 19（函数组件 + Hooks，无额外状态库） |
| 构建 | Vite 8 + electron-vite 6；npm workspaces |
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
npm run build        # shared → agent-core → calib → agent-host → desktop 全量构建
npm start            # 预览构建产物（electron-vite preview）
npm run typecheck
npm run test:unit
npm run test:ipc
npm run test:parity
npm run gate
npm run test:e2e -- --filter smoke   # 需要真实建窗的 Electron 冒烟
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
- 数据根指针 `<程序目录>/data_dir.txt` 可把数据迁到别的盘；优先级低于 `VT_DATA_ROOT`。
- 历史临时残留可用 `npm run clean:temp` 清理；先 `node tools/maintenance/clean-temp.mjs --dry-run` 看清单，`--age-hours 1` 可缩短保留期。

## 目录结构（v4 monorepo）

```text
视频工具箱-TypeScript/
├── apps/
│   ├── desktop/                 # Electron Main / Preload / Renderer
│   │   ├── src/main/            # 主进程、IPC、services、daemon 客户端
│   │   ├── src/preload/         # contextBridge 白名单
│   │   └── src/renderer/src/    # React 壳层、features、ui
│   └── agent-host/              # utilityProcess / stdio 双传输
├── packages/
│   ├── shared/                  # 共享类型与 IPC 契约
│   ├── agent-core/              # LLM/Agent 基础能力
│   └── calib/                   # 校准域：memory/context/learning/registry/rounds/wiki/workflow 子目录
├── engine/                      # Python 引擎（src、tools、模型接口）
├── contracts/                   # JSON Schema 契约
├── installer/
│   ├── online/                   # 现行轻量化在线安装器（Windows C# + macOS/Linux bash）
│   ├── src/ build.ps1            # v4.27.0 及以前的离线安装器归档
│   └── build-online.ps1          # 现行在线安装器构建入口
├── tools/                       # 门禁/测试/发布/维护
└── docs/                        # 说明书、发布说明、审计/修复报告
```

## 架构要点

### 1. 进程与包边界

- **主进程**只做 Node 能做的事：窗口、文件对话框、配置落盘、下载/合并/切片、字幕任务编排、daemon 监督。代码在 `apps/desktop/src/main`。
- **Agent Host**（`apps/agent-host`）作为独立 utilityProcess 运行；`host.*` 负责 ping/capabilities/shutdown，`calib.*` 承载校准作业与谱系；不随应用自启。
- **preload** 用 `contextBridge` 暴露 12 个顶层冻结对象（`api` / `winControls` / `jobControls` / `pluginHost` / `playerControls` / `pipelineControls` / `liveControls` / `livePlane` / `agentHost` / `appearance` / `filePath` / `vt`），业务 invoke 以 `IpcContract` 为准（当前 50 个）；`job:command` 与 `plugin:command` 是独立 IPC 平面，不计入这 50 个。渲染层拿不到 `ipcRenderer`、`fs` 或 `child_process`。
- **统一 Job 平面**：`main/services/jobs/job-manager.ts` 管理可序列化 `JobSnapshot`、分池调度、暂停/恢复/取消/重试与节流事件；下载与切片已接入，转录/翻译/合并为契约预留种类。
- **插件平面**：`PluginManager` 从 `<userData>/plugins/<id>/` 发现插件，校验清单、监听变更并分发 `main/index.js` 的 op handler；渲染层只通过 `window.pluginHost` 调用，不直接获得 `ipcRenderer`。
- **渲染层**不直接发 IPC 字符串：通道参数/返回值按域定义在 `apps/desktop/src/shared/contracts/`，`ipcMain.handle` 与 `ipcRenderer.invoke` 两侧共用同一套 DTO；`shared/types.ts` 只作兼容转出 barrel。
- 主窗口 / Live 悬浮窗均保持 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；外部新窗口一律 deny，`http(s)` 交系统浏览器。
- **发布布局**：v4.28.0 起的在线安装把 GitHub 标签源码部署到安装目录，补齐便携 Node.js 24 后执行 `npm install` + `npm run build`，由 `启动视频工具箱.cmd` / `start-video-toolbox.sh` 调 `npm run start` 启动；不打包 ASAR、Python 运行时或模型。v4.27.0 及以前离线包才使用 `resources/app.asar`、`runtime-manifest.json` 与随包 `python-engine` 布局。

### 2. 常驻进程

- **pipeline-daemon**：stdio JSON 行协议，8 阶段队列；`pipeline:state` 差分、`pipeline:log` 逐条；单实例，失败按任务隔离。
- **live-daemon**：stdio JSON 行协议，三平面 `live:state/cues/log`；本地优先、云端百炼可选；模型按需下载。
- **player-daemon**：stdio JSON-RPC + Python/libmpv 子窗口；透明主窗承载，崩溃重启 ≤3 次。

### 3. Feature 注册表

- 发现源：`features/<id>/feature.json` + `ui.entry` 指向的 `page.tsx`；
- `order` 决定导航顺序；`panel{host,slot,order}` 可挂到宿主页；
- 页面首次访问后保持挂载，`active` 控制显示；加载失败显示“积木运行失败 + 重新加载”，不白屏。

### 4. 状态与配置

- 全局配置：TS `config.json` 拥有 `downloads` / `translate` / `ui` / `appearance` / `update` / `subtitle.layout` 等；`config:set` 有 ownership 守卫。
- 设置服务：AI / ASR / 校准 / 目录 / 数据根由主进程原生 `settings-store` 持久化；入口只接受 canonical 值，旧磁盘别名只在读取迁移层归一；密钥只写不读。
- 字幕工作台：`useSubtitleWorkspace` 聚合转录/翻译/校准的文件、选项、日志、进度与动作；任务创建在首页，合成在字幕编辑页。
- 不伪造空态/成功态：所有页面以 `ok/status/error` 信封为准，失败显示真实原因。

## 功能现状（v4.31.6）

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 视频下载 | 真实 | 只列 ≥720p；并发 1–6；统一 JobManager 支持暂停/继续、速度与 ETA |
| 音画合并 | 真实 | 自动配对/手动；配对预览确认；ASS 烧录/MKV/忽略 |
| 视频切片 | 真实 | auto/points/durations；copy/auto/encode；支持运行中取消并保留已完成分段；默认同步切分同名 .srt 与弹幕 JSON/JSONL |
| 视频库 | 真实 | 扫描/缩略图/打开；原生实现 |
| 语音转录 | 真实 | 离线 ASR Agent 默认链路（切片/预筛/热词/双模型仲裁/声纹并行）；日语专用解码/VAD/提示词/缓存指纹调优；支持本地与云端；支持 SRT / VTT 导出 |
| 字幕翻译 | 真实 | 单文件/批量文件夹；支持 SRT / VTT / ASS / SSA / JSON；受控并发池、RPM 限速、分块重试与任务级退避 |
| 字幕校准 | 真实 | 内置 Hermes 内核（vendor 源码 + .runtime 随程序本体就绪）；片源模式按游戏·版本分组并锁定版式/侧车；AI 复校、前缀缓存、修订账本；只改文本；Wiki 原生 |
| 字幕编辑 | 真实 | mpv/波形/Cue/变换/导出/内嵌字幕；按轨撤销与样式持久化；弹幕零静默丢弃（ASS 统计）；软封装不兼容自动 .mkv；导出走原生另存为对话框 |
| 实时字幕 | 真实 | 系统内录/麦克风/WAV；本地优先，云端可选 |
| 流水线 | 真实 | 8 阶段；17 个 op；自动跳过/重试/取消 |
| 自动化 | 演练 | 内置浏览器/键鼠模拟/模板采集/拆镜/投稿演练/本机假服务；不真实投稿 |
| AI 托管 | 诊断 | Agent Host 状态/能力/ping/RPC；非自动剪辑 |
| 设置 | 真实 | 6 分区；主进程原生 settings-store 持久化；Cookie/同步/更新检查/外观 |
| 扩展 | 基础 | 插件协议、主进程插件管理与渲染层运行时桥接 |
| B 站真实投稿 | 未提供 | 只有假服务演练 |

## 验证

测试与门禁统一由 `tools/test-runner.mjs` 读取 `tools/test-suites.mjs` 注册表执行，根脚本只保留五个入口与少量运维命令：

- `npm run build`：shared → agent-core → calib → agent-host → desktop。
- `npm run test:unit`：纯 Node / TSX 单测（含契约边界、daemon、设置、字幕、流水线等）；`npm run test` 等价。
- `npm run test:ipc`：IPC 通道、preload、设置与契约测试。
- `npm run test:parity`：本地冻结夹具 parity，不依赖旧 Python 工程。
- `npm run gate`：核心仓库门禁（语法、workspace 图、积木、CSP/桌面构建、仓库卫生、技能镜像、校准单体）；`npm run gate -- --filter g1` 可选中单项门禁。
- `npm run test:e2e -- --filter <id>`：Electron 建窗 / Python / 实机链路，显式运行，不默认跑。
- `npm run test:unit -- --list` / `--dry-run`：查看或干跑条目；`--filter pipeline/daemon` 可按域选测。

## 功能边界与已知限制

- 自动化页仅做演练：视觉拆镜、键鼠模板采集/宏、本机假服务投稿；内置浏览器和键鼠“真跑”都不请求 B 站真实接口，也不提供真实投稿。AI 托管页提供 Agent Host 状态与 RPC 诊断，不是自动剪辑器。
- 本地 faster-whisper 由 `engine/` 下的 Python 引擎执行，首次使用按需下载模型；在线安装器不附带 Python 解释器或 `engine/tools` 媒体运行时，需要另行准备或按设置页环境自检结果配置。
- 下载与切片已接入主进程 JobManager，支持暂停/继续/取消；转录、翻译、合并仅预留 JobKind，仍走各自任务链。
- 编辑页导出走原生另存为对话框；字幕未保存时不能内嵌。
- v4.28.0 起使用自研轻量化在线安装器（当前 v4.31.6 Windows 版 340,480 字节、约 332.5 KiB，SHA-256 `e358c966212ef6611f1bf9e4f7d0a54ab445c2f9d82ecc07dcb3d7faa7d9d255`，详见 [v4.31.6 发布说明](docs/release/v4.31.6-dev.md)；macOS/Linux 为 `installer/online/install.sh` / `install.command`）：首次安装从 GitHub 拉取 `v4.31.6` 源码、自动引导便携 Node.js 24.22.3 并完成程序构建，仅部署程序本体，不附带 ASAR、本地模型或 `engine/tools` 媒体运行时；内置 Hermes 校准内核（`vendor/hermes-agent` 源码 + `.runtime` 独立运行时）随程序本体部署。v4.27.0 及以前的离线安装包才包含 Python 运行时。
- 首次安装需要可访问 GitHub 的网络；`npm install` 由便携 Node 自带的 npm 完成依赖下载。已安装目录内存在用户数据，升级请直接运行新版本安装器。
- 窗口背景采用深色纯色近似 Mica 材质。

## 相关文档

- [用户版](<docs/程序说明书(用户版).md>)
- [开发版](<docs/程序说明书(开发版).md>)
- [一页速查](<docs/使用说明.md>)
- [v4.31.6 发布说明](docs/release/v4.31.6-dev.md)
- [v4.31.5 发布说明](docs/release/v4.31.5-dev.md)
- [v4.30.5 发布说明](docs/release/v4.30.5-dev.md)
- [v4.30.0 发布说明](docs/release/v4.30.0-dev.md)
- [v4.29.0 发布说明](docs/release/v4.29.0-dev.md)
- [v4.28.1 发布说明](docs/release/v4.28.1-dev.md)
- [v4.27.0 发布说明](docs/release/v4.27.0-dev.md)
- [v4.26.1 发布说明](docs/release/v4.26.1-dev.md)
- [v4.26.0 发布说明](docs/release/v4.26.0-dev.md)
- [v4.25.0 发布说明](docs/release/v4.25.0-dev.md)
- [v4.24.0 发布说明](docs/release/v4.24.0-dev.md)
- [v4.22.5 发布说明](docs/release/v4.22.5-dev.md)
- [在线安装与打包说明（现行）](installer/README.md)
- [旧离线打包说明（v4.27.0 及以前归档）](docs/release/packaging.md)
- [引擎迁移状态](docs/engine-migration-status.md)
- [冷启动能力说明](冷启动能力说明.md)
- [Wiki 原生化](docs/wiki-crawl.md)
- [流水线下载修复](docs/pipeline-download-fix-2026-12-08/REPORT.md)

## 许可

本项目采用 [MIT License](LICENSE) 开源许可（Copyright (c) 2026 VideoToolbox contributors）。
