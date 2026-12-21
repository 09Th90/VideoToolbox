
# 旧离线安装包说明（v4.27.0 及以前归档）

> **历史归档**：本文只说明 v4.27.0 及以前「随包 Python 运行时」的离线安装包布局、构建与验收记录（含若干当年实测版本号），**不是 v4.28.0 的安装指南**。
> 现行 v4.28.0 起使用轻量化在线安装器，请看 [安装与打包说明（现行）](../../installer/README.md) 与 [v4.28.0 发布说明](v4.28.0-dev.md)。

v4.27.0 及以前的离线包把运行时依赖打进安装目录：干净机器上装完即可用，不需要本机装 Python、不依赖旧的「视频工具箱」Python 工程目录。以下内容均为该历史方案的记录。

## 安装后布局

```
<安装目录>\
  视频工具箱.exe
  卸载程序.exe
  resources\
    app.asar                       Electron 主程序（agent-host / MCP 脚本 unpack 到 app.asar.unpacked）
    python-engine\                 Python 引擎根（= 旧工程根，客户端按 VT_PYTHON_ROOT 使用）
      src\                         全部引擎源码（含 src\agent_cli.py）
      subtitle_calib_merged.py     运行期脚本（引擎根级 *.py）
      tools\
        python\                    CPython 3.12 全量运行时（约 2.45 GB）
        ffmpeg.exe / ffprobe.exe / yt-dlp.exe / deno.exe
        mpv\                       libmpv-2.dll（编辑预览）
        _crispasr_runtime.zip      实时字幕运行时
    data-templates\                首启配置模板（config.json / subtitle_style.json）
  userData\                        配置、Chromium 缓存、临时文件（运行期数据根）
```

**不随包**：`tools\asr_model`（约 3.4 GB）、`tools\live_model`（约 2.6 GB）——模型权重在首次使用对应功能时由程序引导下载，落到 `<数据根>\.cache`。

## 依赖解析顺序（客户端）

`apps/desktop/src/main/services/dependency-resolver.ts` 是唯一事实来源：

- 引擎根：显式配置（`config.json`）> `VT_PYTHON_ROOT` > 打包态 `resources\python` / `resources\python-engine` / `app.asar.unpacked\python[-engine]` > 开发态逐级扫描含 `src\agent_cli.py` 的目录（不写死目录名）。
- 解释器：`<引擎根>\tools\python\python.exe`，可用 `VT_PYTHON_EXE` 覆盖。
- 工具根：显式 > `VT_TOOLS_ROOT` > `<引擎根>\tools` > `resources\tools` > `<cwd>\tools`。
- 数据根：`VT_DATA_ROOT` > 程序目录 `data_dir.txt` 指针 > 打包态 exe 目录 / 开发态仓库根。

设置页「运行环境 → 检测运行环境」调用 `probeDependencies`，逐项检查引擎、`python --version`、关键轮子（`soundcard` / `faster_whisper` / `ctranslate2` / `numpy` / `PIL`）、`ffmpeg` / `ffprobe` / `yt-dlp`、`mpv\libmpv-2.dll` 与数据根可写。

## 数据根收口

- 启动时 `applyPortablePaths` 读程序目录的 `data_dir.txt`（存在则改道），把结果写入 `VT_DATA_ROOT`，所有子进程（Python / ffmpeg / sqlite）继承同一数据根。
- 设置页「更改数据目录」只写**程序目录**的 `data_dir.txt`，不再往 Python 引擎根写任何东西。
- 首启 `ensureDataSkeleton` 预建 `data\`、`logs\`、`.cache\`、`data\media_jobs`、`data\tmp`，并从 `resources\data-templates` seed 中性配置（存在即跳过）。

## 构建

```powershell
# 默认：随包全量引擎（与本仓库同级的 视频工具箱 目录）
powershell -ExecutionPolicy Bypass -File .\installer\build.ps1

# 指定引擎根 / 输出目录
powershell -ExecutionPolicy Bypass -File .\installer\build.ps1 -EngineRoot "E:\视频工具箱" -OutputDir "E:\dist"

# 回退：旧的小载荷 + 安装时目录联接
powershell -ExecutionPolicy Bypass -File .\installer\build.ps1 -WithoutEngine
```

构建要点：

- 载荷用自研 `PayloadBuilder`：逐条目写入、`NoCompression`（DLL/EXE 已压缩，再压收益低且耗时），流式复制 exe + zip 并增量算 SHA-256，不再把数 GB 载荷读进内存。
- 载荷解压后超过 3.8 GB 时构建直接报错（.NET Framework 的 `ZipArchive` 不支持 > 4 GB 写入），需改分卷，而不是产出损坏包。
- 安装器把 `resources\python-engine\src\agent_cli.py` 的存在写进 `PayloadInfo.HasBundledEngine`：载荷自带引擎时，向导默认不勾选「改用本机已有引擎」，静默安装也不再自动探测外部引擎。

预期体积（实测 3.4.0）：安装包 3.38 GB（3,543,466,292 字节），安装后 3.37 GB / 26,918 个文件（不含后续下载的模型）。

## 验收（历史记录：2026-12-04，最终离线包 3.4.0）

```powershell
npm run test:unit -- --filter deps         # 依赖解析 / 体检 / 数据根指针单测
npm run test:ipc                          # IPC / 设置契约（含 envProbe、dataRootApply）
npm run test:unit -- --filter subtitle:python
npm run test:unit -- --filter media:python
node tools\p8\verify-install.mjs "D:\VideoToolbox TS"
```

`verify-install` 检查：随包引擎（`src\agent_cli.py`）、解释器、ffmpeg / ffprobe、数据模板、`SNAPSHOT.json`、运行时清单与 asar 哈希，并在清空 PATH 的环境里执行 `python --version`。

### 卸载冒烟（2026-12-04，最终包 3.4.0）

对 `视频工具箱TS_Setup_v3.4.0.exe` 做了一次「装到空目录 → 完整卸载」的实测：

```powershell
Start-Process .\视频工具箱TS_Setup_v3.4.0.exe -ArgumentList '/S','/DIR=D:\VT-Uninstall-Test','/LOG=...' -Wait
Start-Process 'D:\VT-Uninstall-Test\卸载程序.exe' -ArgumentList '/S','/UNINSTALL','/DIR=D:\VT-Uninstall-Test','/LOG=...' -Wait
```

| 项目 | 实测 |
| --- | --- |
| 安装耗时 | 70.8 s（26,918 个文件 / 3,374 MB） |
| 安装后抽查 | `src\agent_cli.py`、`tools\python\python.exe`、`tools\ffmpeg.exe`、`data-templates\config.json` 全部存在 |
| 引擎关联 | 日志走到「关联 Python 引擎」但未建联接（载荷自带引擎，符合预期） |
| 卸载耗时 | 124.3 s，日志出现「卸载成功 / 100%」 |
| 安装目录 | 已删除，`site-packages` 等长路径无残留 |
| 注册表 | `HKCU\...\Uninstall\{9A5C3F2E-…}` 已移除 |
| 快捷方式 | 桌面与开始菜单中本包创建的 `.lnk` 均已删除 |

> 注：开始菜单 `视频工具箱\` 目录仍有一个 `卸载 视频工具箱.lnk`，指向 `D:\VT_verify_331\unins000.exe`，创建于 2026-11-26，来自更早的非本包安装，不属于本次卸载的清理范围；安装器只处理回执里记录的快捷方式。

