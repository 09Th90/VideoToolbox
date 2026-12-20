<!-- @version 4.26.1 -->

# 视频工具箱

视频工具箱是一款面向视频二创与字幕制作的 Windows 桌面应用，基于 TypeScript + Node.js + Electron + React + Vite 构建。功能覆盖视频下载、音画合并、视频切片、视频库、语音转录、字幕翻译、字幕校准、字幕编辑、实时字幕，以及 8 阶段自动化流水线。

> 当前版本：**v4.26.1 开发版**。

## 版本与发布校验

- 发布版本以 git tag `vX.Y.Z` 为准，源码版本保留在根 `package.json` 与 `apps/desktop/package.json`。
- 发布目录随附 `runtime-manifest.json`，记录版本、`sourceCommit`、ASAR 与随包文件的 SHA-256。
- 发布前用 `npm run release:verify -- --tag vX.Y.Z --manifest <runtime-manifest.json> --runtime-root <resources> --build-report <build-report.json> --installer <安装包.exe>` 校验 tag、版本与哈希是否一致。

## 程序说明书

- [用户版](<docs/程序说明书(用户版).md>)：安装、10 页功能、字幕工作流、设置、数据与排错。
- [开发版](<docs/程序说明书(开发版).md>)：进程/IPC、引擎接缝、数据契约、构建发布与门禁。
- [一页速查](<docs/使用说明.md>)：装好即用、最短任务链、常见问题。

## 当前说明

- 自动化页提供视觉拆镜、投稿演练与本机假服务投稿；AI 托管页提供 Agent Host 状态与 RPC 诊断。
- 设置页的 AI / ASR / 校准 / 目录走 Python 设置服务；下载、翻译、界面、外观、更新走 TS `config.json`。密钥只写不读。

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
npm run build        # shared → calib-* → agent-host → desktop 全量构建
npm start            # 预览构建产物（electron-vite preview）
npm run typecheck
npm run test:syntax
npm run test:workspace:graph
npm run test:p0
npm run test:smoke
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
│   └── calib-*/                 # 校准记忆/上下文/学习/注册表/Wiki/工作流/轮次
├── engine/                      # Python 引擎（src、tools、模型接口）
├── contracts/                   # JSON Schema 契约
├── installer/                   # C# 安装器 + PowerShell 构建
├── tools/                       # 门禁/测试/发布/维护
└── docs/                        # 说明书、发布说明、审计/修复报告
```

## 架构要点

### 1. 进程与包边界

- **主进程**只做 Node 能做的事：窗口、文件对话框、配置落盘、下载/合并/切片、字幕任务编排、daemon 监督。代码在 `apps/desktop/src/main`。
- **Agent Host**（`apps/agent-host`）作为独立 utilityProcess 运行；`host.*` 负责 ping/capabilities/shutdown，`calib.*` 承载校准作业与谱系；不随应用自启。
- **preload** 用 `contextBridge` 暴露 9 个顶层冻结对象（`api` / `winControls` / `playerControls` / `pipelineControls` / `liveControls` / `livePlane` / `agentHost` / `filePath` / `vt`），业务 invoke 以 `IpcContract` 为准（当前 35 个）；渲染层拿不到 `ipcRenderer`、`fs` 或 `child_process`。
- **渲染层**不直接发 IPC 字符串：通道参数/返回值在 `apps/desktop/src/shared/types.ts` 有类型，`ipcMain.handle` 与 `ipcRenderer.invoke` 两侧共用同一套 DTO。
- 主窗口 / Live 悬浮窗均保持 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；外部新窗口一律 deny，`http(s)` 交系统浏览器。
- **发布布局**：应用代码打包进 `resources/app.asar`；Agent Host、Python 引擎与 `runtime-manifest.json` 放在 `resources/app.asar.unpacked`，`runtime-manifest.json` 同时校验 ASAR 本体和外部文件哈希。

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
- 设置服务：AI / ASR / 校准 / 目录 / 数据根经 stdin 调 Python `settings:get/patch/test`；密钥只写不读。
- 字幕工作台：`useSubtitleWorkspace` 聚合转录/翻译/校准的文件、选项、日志、进度与动作；任务创建在首页，合成在字幕编辑页。
- 不伪造空态/成功态：所有页面以 `ok/status/error` 信封为准，失败显示真实原因。

## 功能现状（v4.26.1）

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 视频下载 | 真实 | 只列 ≥720p；并发 1–6；无暂停；速度/ETA 无字段 |
| 音画合并 | 真实 | 自动配对/手动；ASS 烧录/MKV/忽略；无配对预览 |
| 视频切片 | 真实 | auto/points/durations；copy/auto/encode；无取消 |
| 视频库 | 真实 | 扫描/缩略图/打开；依赖 Python library-service |
| 语音转录 | 真实 | 离线 ASR Agent 默认链路（切片/预筛/热词/双模型仲裁/声纹并行）；支持本地与云端；实际只落 SRT，VTT 未实现 |
| 字幕翻译 | 真实 | 单文件/批量文件夹；只收 SRT；单例 FIFO |
| 字幕校准 | 真实 | 脚本基线 + AI 复校；只改文本；Wiki 原生 |
| 字幕编辑 | 真实 | mpv/波形/Cue/变换/导出/内嵌字幕 |
| 实时字幕 | 真实 | 系统内录/麦克风/WAV；本地优先，云端可选 |
| 流水线 | 真实 | 8 阶段；17 个 op；自动跳过/重试/取消 |
| 自动化 | 演练 | 视觉拆镜/投稿演练/本机假服务；不真实投稿 |
| AI 托管 | 诊断 | Agent Host 状态/能力/ping/RPC；非自动剪辑 |
| 设置 | 真实 | 6 分区；Cookie/同步/更新检查/外观 |
| B 站真实投稿 | 未提供 | 只有假服务演练 |

## 验证

- `npm run build`：shared → calib-* → agent-host → desktop。
- `npm run test:syntax`：全脚本语法检查。
- `npm run test:workspace:graph`：workspace/import 边界。
- `npm run test:csp` / `test:blocks:scan`：CSP 与积木边界。
- `npm run test:subtitle:batch` / `test:wiki:unit` / `test:calib:workflow`：字幕批量、Wiki、校准工作流。
- `npm run test:pipeline:daemon` / `test:live:daemon`：常驻 daemon 协议/恢复。
- `npm run test:smoke`：真实建窗加载 React/preload，跑 IPC 冒烟。
- `npm run test:p0`：P0 门禁，证据写 `docs/baseline/`。

## 功能边界与已知限制

- 自动化仅提供视觉拆镜、投稿演练与本机假服务投稿，不请求 B 站真实接口；AI 托管页提供 Agent Host 状态与 RPC 诊断。
- 本地 faster-whisper 由随包 Python 引擎执行，首次使用按需下载模型。
- 下载不支持暂停，切片不支持取消，合并无配对预览，暂不支持 VTT 导出。
- 编辑页另存/导出需填写绝对路径；字幕未保存时不能内嵌。
- 安装包包含 Python 3.12.10、ffmpeg/yt-dlp/mpv 运行时，模型不随包；升级需运行新版本安装包。
- 窗口背景采用深色纯色近似 Mica 材质。

## 相关文档

- [用户版](<docs/程序说明书(用户版).md>)
- [开发版](<docs/程序说明书(开发版).md>)
- [一页速查](<docs/使用说明.md>)
- [v4.26.1 发布说明](docs/release/v4.26.1-dev.md)
- [v4.26.0 发布说明](docs/release/v4.26.0-dev.md)
- [v4.25.0 发布说明](docs/release/v4.25.0-dev.md)
- [v4.24.0 发布说明](docs/release/v4.24.0-dev.md)
- [v4.22.5 发布说明](docs/release/v4.22.5-dev.md)
- [安装与打包](docs/release/packaging.md)
- [Wiki 原生化](docs/wiki-crawl.md)
- [流水线下载修复](docs/pipeline-download-fix-2026-12-08/REPORT.md)

## 许可

本项目采用 [MIT License](LICENSE) 开源许可（Copyright (c) 2026 VideoToolbox contributors）。
