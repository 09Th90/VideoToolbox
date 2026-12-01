# 视频工具箱（TypeScript / Electron / React / Vite）

原 PyQt5（qfluentwidgets，Fluent 深色风格）版「视频工具箱」的桌面复刻程序，本轮已把底层从「单文件 JS + 静态 HTML」整体重写为 **TypeScript + Node.js + Electron + React + Vite** 架构。

> 界面与品牌保持 1:1；**「字幕处理」四个分段（任务创建 / 语音转录 / 字幕翻译 / 字幕校准）是真实可运行功能**。
> 设置页的 AI / ASR / 目录三组已接 Python 设置服务（读写均落在 Python 配置，settings 可整目录拔插）；翻译、校准等未迁分组仍走原 TS `config.json`。
> 视频下载、音画合并、视频库、字幕编辑、流水线目前仍为界面演示，按钮给出演示反馈。

## 技术栈

| 层 | 技术 |
| --- | --- |
| 桌面容器 | Electron 33（无边框窗口、自定义标题栏、contextIsolation） |
| 主进程 | Node.js 22 + TypeScript 5.9，业务全部拆成类型化 service |
| 渲染层 | React 19（函数组件 + Hooks，无额外状态库） |
| 构建 | Vite 7 + electron-vite 5，主进程 / preload / renderer 三端独立打包 |
| 编码 | `iconv-lite`（UTF-8/UTF-16/GB18030/Big5/Shift-JIS 字幕解码） |
| 测试 | `tsx`（校准等价性）+ Electron 真实建窗冒烟 |

## 运行

需要 Node.js 18+（开发机已验证 Node 22）。

```bash
cd 视频工具箱-TypeScript
npm install          # 安装 Electron / React / Vite / TypeScript
npm run dev          # 开发模式：Vite HMR + Electron 自动启动
npm run build        # 类型检查 + 三端生产构建（输出 out/）
npm start            # 预览构建产物（electron-vite preview）
npm run test:calib   # 校准逐字节等价测试（12 种片源模式 + fix-en/endo/CRLF/BOM）
npm run test:smoke   # 构建后真实建窗，走 IPC 跑一次校准并与 Python 期望比对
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

## 目录结构

```
视频工具箱-TypeScript/
├── electron.vite.config.ts      # 三端构建配置（不再复制 TS 术语表资产）
├── tsconfig.node.json           # 主进程 / preload / shared 类型检查
├── tsconfig.web.json            # 渲染层类型检查（React JSX）
├── src/
│   ├── shared/                  # 主进程 ↔ preload ↔ 渲染层共享契约
│   │   ├── types.ts             # 配置 / 字幕 / 任务结果 / window.api 接口
│   │   ├── ipc-contract.ts      # 20 个业务 invoke 通道 + 2 个事件通道
│   │   ├── window-contract.ts   # 独立窗口平面：3 send + 1 event
│   │   ├── calib-modes.ts       # 旧校准页 12 项模式展示目录（仅 UI 元数据）
│   │   └── defaults.ts          # 默认配置（前后端同源）
│   ├── main/
│   │   ├── index.ts             # 应用生命周期、无边框窗口、窗口控制 IPC
│   │   ├── ipc.ts               # 11 个功能装配与 20 通道完整性自检
│   │   └── services/
│   │       ├── subtitle-python.ts # Python subtitle-service 适配层（五类操作）
│   │       ├── python-cli.ts    # 进程 / stdin/stdout / NDJSON / 超时 / 进程树
│   │       ├── python-runtime.ts# Python 根目录与解释器发现
│   │       ├── settings.ts      # 设置服务（AI / ASR / 目录 / calib → Python）
│   │       ├── calib-migration.ts # 旧 config.calib 一次性迁移（不覆盖已有值）
│   │       ├── config.ts        # 旧 config.json 兼容层（settings 分区拒写）
│   │       ├── ffmpeg.ts        # 路径解析、时长探测、抽音频、自检
│   │       └── srt.ts           # 智能解码、SRT 解析 / 序列化
│   ├── preload/
│   │   └── index.ts             # contextBridge：window.api / window.winControls / window.filePath
│   └── renderer/
│       ├── index.html           # Vite 入口 + CSP
│       ├── styles/              # 原设计令牌（tokens/base/chrome/components/pages）
│       └── src/
│           ├── main.tsx         # React 根
│           ├── App.tsx          # 外壳：标题栏 / 导航 / 主题 / 路由状态
│           ├── app/             # 积木自动发现 / 注册表 / 宿主 / 事件与壳层上下文
│           ├── features/        # 积木：home / library / settings / subtitle 等
│           │   └── subtitle/    # 任务 / 转录 / 翻译 / 校准 / 合成 五段
│           ├── store/config.tsx # 配置 Provider（加载 + 保存 + 广播；仅未迁分组）
│           ├── ui/              # Icon / 通用组件 / Toast / 内嵌字幕对话框
│           ├── data/mock.ts     # 演示板块静态数据
│           ├── lib/format.ts    # 字节 / 时长 / 时间码格式化
│           └── pages/           # 尚未积木化的旧页：download / edit / pipeline
└── tools/                       # 契约 / 字幕服务 / 设置 / 拔插 / 门禁测试
```

## 架构要点

### 1. 三端边界

- **主进程**只做 Node 能做的事：文件对话框、配置落盘、ffmpeg、HTTP 请求、字幕读写。
- **preload** 用 `contextBridge` 暴露白名单 `window.api`（16 个 invoke 方法：旧 12 通道 + settings 4 通道 + 2 个事件订阅）、`window.winControls` 与 `window.filePath`（Electron 32+ 拖拽取真实路径）；渲染层拿不到 `ipcRenderer`、`fs` 或 `child_process`。
- **渲染层**不直接发 IPC 字符串：所有通道参数/返回值在 `src/shared/types.ts` 有类型，`ipcMain.handle` 与 `ipcRenderer.invoke` 两侧共用同一套 DTO。
- 窗口保持 `contextIsolation: true`、`nodeIntegration: false`，页面 CSP 只允许本地资源。

### 2. 事件流

主进程用 `subtitle:log` / `subtitle:progress` 广播带 `scope`（`transcribe` / `translate` / `calib`）的日志与进度；渲染层按 scope 分流到对应面板。preload 的 `onLog` / `onProgress` 返回取消函数，React effect 卸载时自动解绑，避免重复挂载泄漏。

### 3. 状态管理

- 全局配置：`ConfigProvider` 负责未迁分组（翻译 / 校准等）；AI / ASR / 目录在设置页改为 Python 设置快照，`config:set` 已拒绝这三个分区，避免第二写回路径。
- 设置服务：`src/main/services/settings.ts` 经 stdin 调 Python `settings:get/patch/test`，密钥只写不读；启动时自动发现同级 Python 工程（也可用 `VT_PYTHON_ROOT` 显式指定）。
- 字幕工作台：`useSubtitleWorkspace` 聚合四个分段的文件、选项、日志、进度、忙碌态与动作，面板只负责渲染，保持行为一致。
- 演示板块：本地 `useState` + mock 数据，不产生真实副作用。

## 字幕处理板块（真实功能）

- **任务创建**：多选视频/音频，ffprobe 探测大小与时长，维护待处理列表；「开始任务」把列表带入语音转录并直接开跑。
- **语音转录**：视频先用 ffmpeg 抽取 16k 单声道 mp3，再按 **OpenAI Whisper 兼容**协议 `POST <base>/audio/transcriptions`（multipart，`verbose_json`）调用「设置 → ASR」配置的服务；有 `segments` 用其时间轴，纯文本响应则按句切分并按句长占比估算时间轴；结果写回视频同目录 `<原名>.srt`，可另存。
- **字幕翻译**：读取 .srt 后调用翻译服务，写 `<原名>.<语言>.srt` 并在界面对照。
  - **微软翻译**：Edge `translatetext` 免费端点，免密钥、批量请求；
  - **谷歌翻译**：dict-chrome-ex 免费端点，全局 ~8 QPS 限速 + 429 指数退避，启动有连通性预检；
  - **DeepLx**：自建端点（默认 `http://127.0.0.1:1188`，可改）；
  - **DeepL 官方**：需 Key，区分 free/pro 域名。
- **字幕校准**：忠实移植 `subtitle_calib_merged.py` 的名词级校准，12 种片源模式（bi/ja/jpe/ko/ak/akko/endo/zho/pgr/pgren/wwoc/react）、`--fix-en`、对照报告、仅统计、AI 复校开关。铁律：只改首条中文行（endo 改全部文本行），**序号 / 时间轴 / 空行 / 换行 / BOM / CRLF 一字不动**，单文本行参考 cue 整块跳过。
  - 术语表由 `tools/extract_calib_terms.py` 从参考工程导出，可用 `py -3.12 tools/extract_calib_terms.py` 重新生成。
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
