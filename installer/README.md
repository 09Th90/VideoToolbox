
# 视频工具箱 TypeScript 版 · 自研安装程序

面向 `视频工具箱-TypeScript`（Electron + React + Vite + TypeScript）的 Windows 安装/卸载程序。

## 轻量化在线安装器（v4.28.0 起，推荐）

从 v4.28.0 起默认使用 `installer/online/` 下的在线安装器：只部署程序本体，不打包本地模型与 Python/ffmpeg 等媒体运行时，安装包约 328.5 KB。

| 文件 | 说明 |
| --- | --- |
| `installer/online/OnlineProgram.cs` / `OnlineInstallEngine.cs` / `OnlineWizard.cs` | Windows 在线安装向导：从 GitHub 拉取指定标签源码 → 自动引导便携版 Node.js → `npm install` + `npm run build` → 创建启动脚本/快捷方式/卸载项 |
| `installer/online/install.sh` / `install.command` | macOS / Linux 零环境部署脚本：无 `git` 走 HTTPS 源码归档、无 `rsync` 回退 `cp`、无 `node` 自动下载便携版 Node.js v24.22.3，支持 x64/arm64 |
| `installer/build-online.ps1` | 自研构建入口：仅用 Windows 自带 .NET Framework `csc.exe` 编译（PowerShell 7 执行），产出 `dist\installer\v<版本>\视频工具箱TS_Setup_v<版本>.exe`、`install.sh`、`install.command`、`SHA256SUMS.txt`、`build-report.json` |

```powershell
pwsh -NoProfile -File .\installer\build-online.ps1
```

- 版本与目标标签取自根 `package.json` 的 `version`（当前 4.28.0 → `v4.28.0`），构建报告写入 `sourceCommit`、`sha256`、`platforms`、`includesLocalModels=false` 等字段。
- 部署排除：`asr_model`、`live_model`、`ms-playwright`、`mihomo`、`engine/tools`、`.git`、`dist`、`userData`。
- 默认部署目录：Windows `D:\VideoToolbox TS`（不可写时 `%LOCALAPPDATA%\Programs\VideoToolbox`）；macOS / Linux `~/Applications/VideoToolbox`（可用 `VT_INSTALL_DIR` 覆盖）。

> 下文为 v4.27.0 及以前离线安装包（`build.ps1`，随包 Python 运行时）的归档说明。

**全栈自研约束**：不使用 Inno Setup、NSIS、electron-builder、rcedit、7-Zip 或任何第三方安装器/打包器。安装向导、ZIP 解包、快捷方式、注册表、卸载、进程处理、PE 图标与版本补丁、载荷封装均由本目录代码实现；编译仅使用 Windows 自带 .NET Framework `csc.exe`，文件复制使用系统 `robocopy`。

## 产物（旧离线安装包归档）

| 文件 | 说明 |
| --- | --- |
| `dist\installer\视频工具箱TS_Setup_v1.15.4.exe` | 单文件安装包，105,657,796 字节 |
| `dist\installer\SHA256SUMS.txt` | 安装包 SHA-256 |
| `dist\installer\build-report.json` | 构建元数据 |
| `installer\build\build.log` | 最近一次完整构建日志 |

当前安装包 SHA-256：

```text
01644a434af5823d4deb6b8ba6c1ec9792bf648384ed56d76406991aadb112ab
```

## 目录结构

```text
installer/
  build.ps1                 构建入口：编译工具 → 构建应用 → 组装运行时 → 打载荷 → 封装
  app.manifest              安装器清单（asInvoker、PerMonitorV2 DPI、longPathAware）
  assets/                   自研图标生成器产出的品牌图标（ico / png）
  src/
    Program.cs              安装器/卸载器入口、静默模式、退出码
    InstallerWizard.cs      安装向导 5 页
    UninstallWizard.cs      卸载向导 3 页
    WizardForm.cs           无边框深色向导外壳、步骤条、自绘控件
    DarkDialog.cs           深色模态对话框
    Theme.cs                与客户端 tokens.css 对齐的配色
    CommandLine.cs          /S、/DIR=... 等参数解析
    Payload.cs              读取/校验/打开 exe 尾部载荷
    InstallEngine.cs        安装主流程
    UninstallEngine.cs      卸载主流程
    Shortcuts.cs            IShellLink 创建/删除 .lnk
    RegistryOps.cs          HKCU 卸载项与安装信息
    Receipt.cs              installer-receipt.txt 读写
    ProcessGuard.cs         关闭安装目录内运行中的程序
    EngineLink.cs           Python 引擎目录联接
    PathDefaults.cs         默认安装目录
    FileOps.cs              路径、复制、删除、空目录清理
    Native.cs               Shell 通知等 Win32 封装
    Log.cs                  %TEMP%\VideoToolboxSetup-*.log
  tools/
    IconBuilder.cs          纯代码绘制多尺寸 ICO/PNG
    ResourcePatcher.cs      自研 PE 资源补丁（RT_ICON / RT_GROUP_ICON / RT_VERSION）
    PayloadBuilder.cs       ZIP 载荷生成、追加、读取、校验
```

## 构建

环境要求：

- Windows 10/11 x64
- .NET Framework 4.8（系统自带 `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`）
- Node.js 20+ 与项目 npm 依赖（`npm install` 已执行）
- PowerShell 5.1+

在项目根目录执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\installer\build.ps1
```

可选参数：

- `-SkipAppBuild`：跳过 `npm run build`，复用已有 `out\`
- `-OutputDir "D:\somewhere"`：指定安装包输出目录
- `-EngineRoot "<path>"`：Python 引擎根（含 `src\agent_cli.py`）；默认取与本仓库同级的 `视频工具箱`
- `-WithoutEngine`：退回旧行为（只带 calib_core 快照 + 安装时建目录联接），安装包约 105 MB

默认 `-WithEngine`：把引擎的 `src\`、根级 `*.py` 与 `tools\`（含 Python 3.12 全量运行时；**不含** `asr_model` / `live_model` 模型权重）整体打进 `<安装目录>\resources\python-engine`，安装后无需本机 Python，也不依赖旧工程目录。模型权重在首次使用时由程序引导下载。

构建会生成 `installer\build\gen\BuildInfo.g.cs`（版本、产品名、AppId 等常量），再编译安装器与卸载器。每次构建都会重新生成载荷、补丁应用 exe、封装安装包并输出 SHA-256。

## 安装行为

- **默认目录**：`D:\VideoToolbox TS`（D 盘存在且可写时）；否则 `%LOCALAPPDATA%\Programs\VideoToolbox`。已安装时沿用注册表中的 `InstallLocation`。
- **权限**：用户级安装，写 `HKCU`，不需要管理员权限。
- **快捷方式**：桌面 `视频工具箱.lnk`；开始菜单 `视频工具箱\视频工具箱.lnk` 与 `卸载视频工具箱.lnk`。
- **Python 引擎**：默认把引擎实体目录随包装到 `<安装目录>\resources\python-engine`（`src\`、根级脚本、`tools\` 含 Python 3.12 运行时、ffmpeg/ffprobe/yt-dlp/mpv），不写系统环境变量，也不需要本机装 Python。只有显式给 `/PYTHONROOT`（或 `-WithoutEngine` 构建出的包）才会在 `<安装目录>\resources\python` 建目录联接指向外部引擎；已有实体目录时安装器不会改动它。卸载只删随包目录与联接，不触碰用户自选的引擎。
- **原 Python 版目录保护**：若目标目录同时存在 `src\agent_cli.py` 与 `tools\python\python.exe`，安装向导会阻止覆盖，要求换目录。
- **安装回执**：`<安装目录>\installer-receipt.txt` 记录文件、快捷方式、引擎联接；卸载按回执精确清理。
- **用户数据**：运行期统一收口到 `<安装目录>\userData`（配置、Chromium 缓存、校准作业、临时文件都在这里）；卸载默认保留，只有显式 `/DELETEDATA` 才删除。首次启动会把旧版 `%APPDATA%\视频工具箱` 的配置迁移过来（旧目录仅作历史遗留，不再写入）。

## 静默命令行

安装：

```powershell
.\视频工具箱TS_Setup_v1.15.4.exe /S /DIR="D:\VideoToolbox TS" /LOG="%TEMP%\vt-install.log"
```

| 参数 | 作用 |
| --- | --- |
| `/S`、`/SILENT`、`/VERYSILENT` | 静默安装，不显示向导 |
| `/DIR="..."` | 指定安装目录 |
| `/NODESKTOP` | 不创建桌面快捷方式 |
| `/NOSTARTMENU` | 不创建开始菜单快捷方式 |
| `/NOPYTHON` | 不关联外置 Python 引擎（随包引擎不受影响） |
| `/PYTHONROOT="..."` | 显式改用该引擎根目录（在 `resources\python` 建联接覆盖随包引擎） |
| `/LAUNCH` | 安装成功后启动客户端 |
| `/LOG="..."` | 指定日志路径；默认 `%TEMP%\VideoToolboxSetup-时间戳.log` |

卸载：

```powershell
& "<安装目录>\卸载程序.exe" /S /UNINSTALL /LOG="%TEMP%\vt-uninstall.log"
```

| 参数 | 作用 |
| --- | --- |
| `/S` | 静默卸载 |
| `/UNINSTALL` | 卸载模式（开始菜单快捷方式也带此参数） |
| `/DIR="..."` | 指定安装目录；默认取卸载器所在目录 |
| `/DELETEDATA` | 同时删除 `<安装目录>\userData` 与旧 `%APPDATA%` 下的用户数据 |
| `/FORCE` | 回执缺失时允许直接删除整个安装目录 |

退出码：`0` 成功；`1` 失败；`2` 取消或需要先关闭程序。

## 载荷格式

安装包 = 安装器 exe + ZIP 载荷 + 64 字节尾部索引：

```text
[0..15]    16 字节魔数 "VTBOXPAYLOAD1\0\0\0"
[16..23]   ZIP 在文件中的偏移（小端 int64）
[24..31]   ZIP 长度（小端 int64）
[32..63]   ZIP 的 SHA-256
```

安装时先校验魔数、偏移、长度与 SHA-256，再打开 ZIP；解包拒绝绝对路径与 `..` 路径穿越。

## 验收记录（2026-11-30）

| 项目 | 结果 |
| --- | --- |
| 完整构建 | 通过，版本 1.15.4，安装包 105,657,796 字节 |
| 载荷 | 90 个文件，解包后 242,979,466 字节，自校验 `verified=true` |
| 静默安装（含中文/空格路径） | 退出码 0，安装 91 个文件（含回执） |
| 原 Python 目录保护 | 指向含 `src\agent_cli.py` 与 `tools\python\python.exe` 的目录，退出码 1，未写入程序文件 |
| 快捷方式 | 桌面、开始菜单程序与卸载快捷方式均创建成功 |
| 注册表 | HKCU 卸载项、安装信息写入成功 |
| Python 引擎联接 | `resources\python` → `D:\VideoToolbox`，类型 Junction |
| Electron 结构冒烟 | `ELECTRON_RUN_AS_NODE` 下 Electron 33.4.11，主进程/预加载入口存在 |
| 静默卸载 | 退出码 0，安装目录、快捷方式、注册表项全部清除 |
| 引擎与用户数据 | 引擎目录完好，`<安装目录>\userData` 保留 |

## 说明

- 安装包未做代码签名；Windows SmartScreen 可能提示“未知发布者”。如需消除提示，应使用受信任的代码签名证书，不在本自研范围内。
- 不含自动更新模块；升级通过再次运行新版本安装包完成，安装器会沿用原安装目录并按回执清理旧版本文件。
- 安装向导使用同一套 `InstallEngine`；本次自动化验收重点覆盖静默安装/卸载链路和安装包结构。
