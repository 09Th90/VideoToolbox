# 视频工具箱 TypeScript 版 · 安装与打包说明

本文档说明 **v4.28.0 起的轻量化在线安装器**。v4.27.0 及以前的离线安装包（随包 Python 运行时、`runtime-manifest.json`）已归档，见 [旧离线打包说明](../docs/release/packaging.md)。

## 现行：轻量化在线安装器（v4.28.0 起）

在线安装器只负责“拉源码 → 校验校准内核运行时 → 引导 Node.js → 安装依赖并构建 → 写入启动脚本/快捷方式/卸载项”。它**不内置** Electron 发行包、ASAR、引擎侧 `engine/tools` 的 Python/ffmpeg/ffprobe/yt-dlp/mpv、本地模型；内置 Hermes 校准内核的源码与独立运行时（`.runtime`）随源码仓库直接展开入库，是程序本体的一部分。Windows 安装包为单文件 `视频工具箱TS_Setup_v4.31.5.exe`（340,480 字节，约 332.5 KiB，SHA-256 `76dd214d839aff6e35a3ea6deec4001bd1578c2f1e765a386c002bf06075310c`）。

> **内置 Hermes 内核（程序本体）**：内核源码 `vendor/hermes-agent` 与内核运行时 `.runtime`（独立 Python 3.14 + `hermes-venv`）都以**展开目录直接跟踪在 git 仓库中**，没有任何压缩包、清单文件或第三方下载；安装器拉取源码后它们就随源码复制到 `<安装目录>`，**不联网下载任何第三方运行时附件，也不依赖任何外部目录或环境变量**。安装时只做程序根内结构校验，并把 `.runtime\hermes-venv\pyvenv.cfg` 的 `home` 重定位为 `<安装目录>\.runtime\python\cpython-3.14.7-windows-x86_64-none`；缺失或校验失败时应用本体照常安装，校准页明确提示「校准内核运行时校验失败，校准页暂不可用」。

### 文件与平台

| 文件 | 说明 |
| --- | --- |
| `installer/online/OnlineProgram.cs` / `OnlineInstallEngine.cs` / `OnlineWizard.cs` | Windows 在线安装向导（欢迎 → 部署选项 → 拉取与部署 → 完成）：解析参数、拉取 GitHub 指定 ref 的源码、部署并构建、写回执/快捷方式/卸载注册表 |
| `installer/online/install.sh` / `install.command` | macOS / Linux 零环境部署脚本：拉取源码归档或 `git clone`，无 `rsync` 时回退 `cp`，缺少 Node 时引导便携 Node.js v24.22.3（x64 / arm64）并构建；macOS 可双击 `install.command` |
| `installer/build-online.ps1` | 在线安装器构建入口：只用 Windows 自带 .NET Framework `csc.exe` 编译，产物写入 `dist\installer\v<版本>\` |
| `installer/src/` | Windows 安装器/卸载器共用代码：向导外壳、参数解析、快捷方式、注册表、回执、进程守卫、卸载引擎 |
| `installer/online/OnlineInstallEngine.cs` 中内嵌的卸载器 | 由 `installer/src/Program.cs`（`UNINSTALLER` 分支）与 `UninstallEngine.cs` 等源码编译，安装时写到 `<安装目录>\卸载程序.exe` |

### 构建

要求：Windows 10/11 x64、系统自带 .NET Framework 4.x（`C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`）、PowerShell 5.1+。不需要 Node.js 即可编译安装器本身；安装阶段才由安装器/脚本引导 Node.js 并构建应用。

```powershell
pwsh -NoProfile -File .\installer\build-online.ps1
```

可选参数：

- `-RepoUrl "https://github.com/09Th90/VideoToolbox"`：覆盖默认源码仓库地址（默认取 `BuildInfo.DefaultRepoUrl`）。
- `-GitRef "v4.31.5"`：覆盖默认目标标签；默认取根 `package.json` 版本对应的 `v<version>`。
- `-OutputDir "D:\somewhere"`：覆盖输出目录；默认 `dist\installer\v<version>`。

产物位于 `dist\installer\v<version>\`：

| 文件 | 说明 |
| --- | --- |
| `视频工具箱TS_Setup_v<版本>.exe` | 单文件在线安装器，FileVersion = `<版本>.0` |
| `install.sh` / `install.command` | 与安装器同目录发布的 macOS / Linux 部署脚本 |
| `SHA256SUMS.txt` | 安装器与部署脚本的 SHA-256 清单（运行时 `.runtime` 直接随仓库源码跟踪，不在发布目录重复产出） |
| `build-report.json` | 构建元数据：版本、tag、`sourceCommit`、安装器大小/哈希、`includesLocalModels=false`、`includesHermesVendor=true`、`includesHermesRuntime=true`、`hermesRuntimeBundledInRepo=true`、`hermesRuntimeLayout`/`hermesRuntimePython`/`hermesRuntimeBytes`/`hermesRuntimeFileCount` 等 |

`v4.31.5` 安装器 SHA-256：`76dd214d839aff6e35a3ea6deec4001bd1578c2f1e765a386c002bf06075310c`；`install.sh`（7,620 字节）SHA-256：`76aaf31016f3798cf6f0200e11df9e8d478ab093cc4c674e0485779201bb26b9`。

### 部署内容与默认目录

- **源码与 ref**：Windows 默认从 `https://github.com/09Th90/VideoToolbox` 拉取 `v<版本>`；优先 `git clone --depth 1 --branch <ref>`，没有 Git 时回退下载 `https://github.com/09Th90/VideoToolbox/archive/refs/tags/<ref>.zip`（或对应 ref 的归档）。`/REF`（向导里的“版本/分支”）可覆盖目标 ref。
- **构建**：在安装目录执行 `npm install` 与 `npm run build`；`npm install` 后若 `node_modules\electron\path.txt` 缺失（Electron 45 改为惰性下载二进制），安装器与启动脚本都会自动执行 `node node_modules\electron\install.js` 准备 Electron 运行时，Windows 为 `node_modules\electron\install.js`；启动脚本保留同样的缺失兜底。Node.js 由安装器/脚本引导到 `<安装目录>\.tools\node-portable\`，不要求系统预装 Node.js。`/SKIPBUILD` 可跳过构建（仅在源码与依赖已齐备时使用）。
- **不随包分发**：`engine/tools/`（Python 解释器、ffmpeg、ffprobe、yt-dlp、mpv）、`asr_model`、`live_model`、`ms-playwright`、`mihomo` 及本地模型均不入库/不部署；Windows 复制源码时额外跳过 `asr_model`、`live_model`、`ms-playwright`、`mihomo`、`__pycache__` 和已有 `userData`；POSIX 脚本同步时跳过 `userData`、`asr_model`、`live_model`。在线安装完成后，需按设置页“运行环境”自检结果另行准备运行时，程序不会静默伪造依赖已就绪。
- **内置 Hermes 校准内核（程序本体，不依赖外部目录/环境变量/第三方下载）**：
  - 内核源码：`<安装目录>\vendor\hermes-agent` 随源码拉取自动就位（约 8371 个文件，逐字节快照，附 `vendor\hermes-agent.manifest.json`）；冻结快照升级用 `node tools\hermes\sync-hermes-source.mjs <hermes-agent 源仓目录>`，校验用 `node tools\hermes\verify-hermes-source.mjs`。
  - 内核运行时：`.runtime` 直接以**展开目录**跟踪在 git 仓库中（`.runtime\python\cpython-3.14.7-windows-x86_64-none` + `.runtime\hermes-venv`，排除 `__pycache__`/`.pyc`/`.pyo`，约 221.9 MB / 7948 文件），不是压缩包、不在 `.gitignore` 中、不需要任何清单或打包脚本。维护者更新运行时时直接替换仓库内 `.runtime` 目录并提交（禁止打包成 zip）；构建脚本 `installer/build-online.ps1` 会检查 `.runtime` 关键文件、无字节码缓存且已被 git 跟踪。
  - Windows 安装：安装器拉取源码时 `.runtime` 随源码整体复制到 `<安装目录>\.runtime`（不逐条写入回执）；阶段 1.5 只校验 `.runtime\hermes-venv\Scripts\python.exe`、`.runtime\python\<版本>\python.exe`、`pyvenv.cfg` 是否存在，并把 `pyvenv.cfg` 的 `home` 改写为本机 `<安装目录>\.runtime\python\cpython-3.14.7-windows-x86_64-none`。校验失败仅告警并记录回执 `runtimeState=failed: ...`，不阻塞应用本体安装；卸载器始终整体清理 `.runtime\`。
  - POSIX 脚本：不做任何归档解压，只检查 `<安装目录>/.runtime/hermes-venv/bin/python3`、基线 Python 与 `pyvenv.cfg`；当前仓库的 `.runtime` 仅包含 win-x64 运行时，其他平台缺失时明确提示「程序本体未包含本平台校准内核运行时」，不联网下载、不假装可用。
  - 离线/手动安装：程序本体的 `vendor\hermes-agent\` 与 `.runtime\` 已随目录就位；只需把 `.runtime\hermes-venv\pyvenv.cfg` 的 `home` 行改为 `<安装目录>\.runtime\python\cpython-3.14.7-windows-x86_64-none`（安装器与 `install.sh` 会自动完成这一步），无需解压任何归档。程序只认程序根下的这两处路径，不读取 `VT_HERMES_VENDOR_DIR` 等环境变量，也不再查找外部目录。
- **默认目录**：Windows 优先 `D:\VideoToolbox TS`（D 盘可写时），否则 `%LOCALAPPDATA%\Programs\VideoToolbox`；已安装时沿用注册表中的 `InstallLocation`。macOS / Linux 默认 `~/Applications/VideoToolbox`，可用 `VT_INSTALL_DIR` 覆盖。目录选择受保护或不可写时，向导会阻止继续。
- **权限**：用户级安装，写 `HKCU`，不要求管理员权限。
- **快捷方式**：Windows 创建桌面 `视频工具箱.lnk`、开始菜单 `视频工具箱\视频工具箱.lnk` 与 `卸载视频工具箱.lnk`（可在向导中关闭）；POSIX 写入 `start-video-toolbox.sh` 与 `~/.local/share/applications/video-toolbox.desktop`。
- **用户数据**：运行期收口到 `<安装目录>\userData`；覆盖安装保留，卸载默认保留，只有显式 `/DELETEDATA` 才删除。安装时另写 `HKCU\Software\VideoToolbox\VideoToolbox` 记录安装路径。
- **安装回执**：`<安装目录>\installer-receipt.txt` 记录部署文件、快捷方式、回执/卸载器与注册表项；再次安装或卸载按回执清理旧文件。
- **版本核对**：安装器文件属性 FileVersion = `4.31.5.0`；安装目录 `package.json` / `apps/desktop/package.json` 的版本与发布 tag 一致。`build-report.json` 与 `SHA256SUMS.txt` 位于安装器发布目录；安装后的应用目录不生成它们。

### 静默命令行

安装：

```powershell
.\视频工具箱TS_Setup_v4.31.5.exe /S /DIR="D:\VideoToolbox TS" /LOG="%TEMP%\vt-install.log"
```

| 参数 | 作用 |
| --- | --- |
| `/S`、`/SILENT`、`/VERYSILENT` | 静默安装，不显示向导 |
| `/DIR="..."` | 指定安装目录（需为可写的合法目录） |
| `/REF="..."`、`/BRANCH="..."` | 指定拉取的 git ref / 分支；默认安装器内置的 `v<版本>` |
| `/REPO="..."` | 覆盖源码仓库地址（自建镜像或测试仓库） |
| `/SKIPBUILD` | 跳过 `npm install` / `npm run build`（仅部署源码与启动脚本） |
| `/SKIPRUNTIME` | 跳过校准内核运行时（`.runtime`）的结构校验与 `pyvenv.cfg` 重定位（文件仍随程序本体复制）；校准页可能不可用 |
| `/NODESKTOP` | 不创建桌面快捷方式 |
| `/NOSTARTMENU` | 不创建开始菜单快捷方式 |
| `/LAUNCH` | 安装成功后启动客户端 |
| `/LOG="..."` | 指定安装日志路径；默认 `%TEMP%\VideoToolboxSetup-时间戳.log` |

卸载：

```powershell
& "<安装目录>\卸载程序.exe" /S /UNINSTALL /LOG="%TEMP%\vt-uninstall.log"
```

| 参数 | 作用 |
| --- | --- |
| `/S`、`/SILENT`、`/VERYSILENT` | 静默卸载 |
| `/UNINSTALL` | 卸载模式（开始菜单快捷方式带此参数） |
| `/DIR="..."` | 指定安装目录；默认取卸载器所在目录 |
| `/DELETEDATA` | 同时删除 `<安装目录>\userData` 与用户数据目录 |
| `/FORCE` | 回执缺失时允许直接删除整个安装目录 |
| `/LOG="..."` | 指定卸载日志路径 |

退出码：`0` 成功；`1` 失败；`2` 取消或需要先关闭正在运行的程序。静默安装会自动结束安装目录内占用文件的进程；向导模式会先请求确认。

### 安装后目录与故障排查

```text
<安装目录>\
  启动视频工具箱.cmd        Windows 启动入口（electron-vite preview）
  start-video-toolbox.sh     macOS / Linux 启动入口
  卸载程序.exe               Windows 内置卸载器
  installer-receipt.txt      安装回执
  package.json / apps / packages / engine / tools ...
  vendor\hermes-agent\       内置 Hermes 内核源码（随源码部署，不依赖外部目录）
  .runtime\                  校准内核运行时（随源码展开入库并复制：hermes-venv\Scripts\python.exe + python\cpython-3.14.7...）
  .tools\node-portable\      安装器引导的便携 Node.js 24.22.3
  node_modules\              npm 依赖
  apps\desktop\out\          应用构建产物
  userData\ / data\ / logs\ / .cache\   首次启动后生成
```

- `启动视频工具箱.cmd` 会先检查 `node_modules` 与 `apps\desktop\out\main\index.js`，缺失时补跑依赖安装/构建，再执行 `npm run start`；启动失败不自动回滚。
- 黑窗白屏/启动失败：先看 `<安装目录>\logs\` 与启动终端输出，确认 `apps\desktop\out\main\index.js` 存在；构建失败多为网络无法访问 GitHub/npm。
- 缺 Python / ffmpeg / yt-dlp / mpv：看「设置 → 下载与存储 → 运行环境 → 检测运行环境」；把运行时放到 `engine\tools\`，或用 `VT_PYTHON_ROOT` / `VT_PYTHON_EXE` / `VT_TOOLS_ROOT` 指定。
- 字幕校准页提示「未找到内置 Hermes 内核」或「未找到内置内核 Python 环境」：确认 `<安装目录>\vendor\hermes-agent\run_agent.py`、`<安装目录>\.runtime\hermes-venv\Scripts\python.exe` 与 `<安装目录>\.runtime\python\cpython-3.14.7-windows-x86_64-none\python.exe` 存在；缺失时重新运行安装器（勿加 `/SKIPRUNTIME`，安装器会从程序本体（源码仓库）复制并校验 `.runtime`、重定位 `pyvenv.cfg`）。`installer-receipt.txt` 的 `runtimeState` 记录最近一次运行时校验结果。若校验源码或运行时完整性，用 `node tools\hermes\verify-hermes-source.mjs` 与 `node --import tsx --test tools/hermes/hermes-vendor.test.ts`。
- 安装器与卸载器均未做代码签名，Windows SmartScreen 可能提示“未知发布者”；项目不包含自动更新，升级请运行新版本安装器到同一目录。

## 历史归档：离线安装包（v4.27.0 及以前）

v4.27.0 及以前使用 `installer/build.ps1` + `installer/src/` 构建单文件离线安装包（自研 ZIP 载荷、尾部索引、PE 图标/版本补丁、`/PYTHONROOT` 等）。离线包把 `resources/python-engine`（Python 3.12 运行时、ffmpeg/ffprobe/yt-dlp/mpv 与引擎源码）打进安装目录，并在发布目录生成 `runtime-manifest.json` 供 `npm run release:verify` 核对 ASAR 与运行时哈希。该流程与文件布局自 v4.28.0 起不再用于默认发布，仅保留脚本与历史说明；完整流程、旧产物参数与验收记录见 [旧离线打包说明](../docs/release/packaging.md)。