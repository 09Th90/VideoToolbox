<!-- @version 3.4.0 -->
# 视频工具箱 v3.4.0 发布说明

- 发布日期：2026-12-01
- 基线版本：v3.3.1（2026-11-26），并合入 v3.3.2 的源码改动
- 说明：本版是 v3.3.2 之后首个**源码与安装包同步构建**的版本；界面行为不变，主要变化在「无 Qt 服务化」与实时字幕本地化。

## 一、无 Qt 服务化（Electron 迁移地基）

新增一层不依赖 PySide6 的服务壳，全部注册进统一入口 `agent_cli`，供外部宿主（Electron 主进程 / 测试）以 stdin/stdout JSON 调用：

- `settings get|patch|test`：AI/ASR/下载目录/数据根的读写与连通性测试，密钥只以 `secretConfigured` 布尔出现。
- `subtitle-service`：翻译、转录、机械校准、字幕合成，统一走 `_subtitle_service`。
- `media-service`：下载探测/下载、音视频合并、切片五类操作，复用 `core.download` 与 `features.split` 同源引擎。
- `editor-service`：字幕编辑 `load / save / transform / waveform`，走权威引擎 `subtitle_editor_core`，保存保持字节不变式。
- `library-service`：视频库 `scan / thumbs`，只查本地 ffmpeg/ffprobe，不联网。
- `pipeline-service`：流水线常驻 daemon（9 个 op，`quit` 落盘收口、崩溃标记交宿主重启）。
- `live-service`：实时字幕常驻 daemon（音源/后端/输出全链路）。

配套：

- `_service_kit.py` 统一「一次一进程」信封：stdout 只落一个响应 JSON，stderr 全为 NDJSON 日志/进度，30 秒心跳，错误码与 URL 脱敏，stdout 污染在导入前被接管。
- `_player_daemon.py` + `_mpv_loader.py`：libmpv 播放常驻子进程（Win32 子窗口 + 显式 UTF-8 行协议），Qt 与外部宿主共用同一套加载逻辑。
- `_waveform.py`：从字幕编辑器提取的波形峰值副本，无 Qt 依赖，供 editor-service 使用。
- 服务命令不新增 `FeatureSpec`，`status` 的功能计数保持 17 不变。

## 二、实时字幕：本地优先

- 新增 `backend.mode = local | cloud`（默认 `local`）：本地优先、云端增强；云端未配置时保持本地，不做假回探。
- 新增本地 faster-whisper 后端：复用批量转录的内置 `FasterWhisperASR`（模型在 `tools/asr_model`，完全离线），译文走既有 Edge 翻译；翻译失败时 cue 标 `degraded` 显示原文，不静默丢弃。
- CrispASR 运行库改为随仓库分发（`tools/_crispasr_runtime.zip`，9.7 MB，运行时 MIT / 模型 Apache-2.0）；引擎或模型未安装时 `configured=false`，不再假启动。
- 可选依赖补装链路：`soundcard`、CrispASR 0.8.55（标准 CPU / legacy 两版）、Index-Echo 2B q8_0 模型；GitHub 镜像 `ghfast.top` 优先、`gh-proxy.com` 备选，HuggingFace 走 `hf-mirror.com`，逐文件 SHA256 校验，补装互斥锁防并发写坏内嵌 Python。

## 三、翻译：DeepL 官方引擎

- 新增 `DeepLTranslator`：`api-free.deepl.com` / `api.deepl.com` 两端点，表单 `auth_key` + 多个 `text` 保序返回。
- CLI 新增 `--deepl-pro`（切 pro 端点）与 `--deeplx-endpoint`（自定义 DeepLx 端点，不静默改远程）。
- 官方密钥只由服务层从 stdin 读入内存，不进 argv / 环境变量 / 日志 / 响应。

## 四、校准

- 新增鸣潮 4.0 动画模式 `--wuwa40anim`（一键旗标，spec / argparse / MCP 三处同步，`check_schema_parity` 通过）。
- `calib_core` 词表与 `subtitle_learned_kb.json` 随近期校正同步；机械校准、学习库与不动点口径不变。

## 五、界面：去分层（v3.3.2 内容）

- `widgets.card()` 从卡片工厂改为扁平分区（分组标题 + 1px 分区线），新增 `surface_card()` 与 `FlatBody` 只给真正需要的场景；设置页与各功能页同步扁平化，输入框/表格/日志只保留一层边界。
- 修复发布素材页 `card(self)` 旧调用导致的实例化报错。

## 六、打包与发布链

- PyInstaller 瘦身名单修正：FFmpeg 五前缀移出 `_DROP_BINARIES`，改由 `_QT_FFMPEG_PREFIXES` 过滤并跳过 `av.libs`；构建期校验 `avcodec / avformat / avutil / swscale / swresample`，缺一即中止。
- `spec` / `iss` / IFW 配置 / 在线安装器 / 更新器 `SELF_VERSION` / 下载器 UA 全部同步至 3.4.0。
- 本次同时产出：离线安装包 `视频工具箱_Setup_v3.4.0.exe`、在线安装器 `视频工具箱_在线安装_v3.4.0.exe`，以及 `repo-latest` 平铺更新资产（manifest schema 2）。

## 七、验证

预检门禁（构建前）：

- `check_syntax.py`：508 个受跟踪 `.py` 全部通过。
- `check_names.py`：0 个未定义名。
- `check_secrets.py`：工作区 clean。
- `check_iss_sources.py`：51 项通过，缺失 0。
- `check_schema_parity.py`：spec ↔ argparse ↔ calib_core ↔ MCP 三方一致。
- `check_entry_isolation.py`：R1–R4 全部 PASS。

构建与安装包验收：

- 主程序 onedir：589 个文件 / 0.34 GB，`视频工具箱.exe` 37,956,157 字节；`_selftest_exe_dll.py` PASS（MSVC 无冲突、onnxruntime 1.29.0 可加载），`av.libs` 五个 FFmpeg 运行库齐全。
- 离线安装包：`视频工具箱_Setup_v3.4.0.exe` 1,573,391,317 字节（ISCC 编译 906s 成功），ASCII 副本 `VideoToolbox_Setup_v3.4.0.exe`。
- 在线安装器：`视频工具箱_在线安装_v3.4.0.exe` 12,579,880 字节。
- 在线更新资产（repo-latest）：`v3.4.0-app.zip` 282,997,757 字节 / 589 文件、`v3.4.0-code.zip` 3,706,514 / 365 文件、`v3.4.0-docs.zip` 29,178,043 / 137 文件、`v3.4.0-tools.zip` 66,200 / 4 文件；`manifest-3.4.0.json` 与 `index.json` 已更新（索引 10 个版本）。

> 静默安装实测会执行 `taskkill` 结束正在运行的主程序；本次在运行中的工作机上跳过了整包安装，改为核对构建产物、DLL 依赖与描述文件版本信息。
