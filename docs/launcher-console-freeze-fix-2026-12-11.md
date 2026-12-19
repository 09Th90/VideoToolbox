<!-- @version 4.26.0 -->

# 启动控制台阻塞导致 Electron 卡死：修复说明

日期：2026-12-11
版本：4.22.5

## 问题现象

应用通过 `启动.bat` 启动后，主窗口仍可见，但窗口不响应，任务管理器显示 `Responding=False`、`IsHungAppWindow=True`；进程树中没有 `electron.exe --type=renderer`，开发服务器 `127.0.0.1:5173` 本身正常。

## 根因

`启动.bat` 通过 `npm run dev` 启动 Electron，Electron 主进程的 stdout/stderr 继承启动它的 CMD 控制台。Windows 控制台进入 QuickEdit“选择”状态后，控制台输出会被阻塞；主进程在写日志时被同步阻塞，事件循环停滞，窗口和 renderer 都无法继续工作。

当时启动控制台的标题是“选择”，同时有两个 `_media_cli.py` / `yt-dlp` 下载任务在持续产生输出，增加了触发概率。问题不是 ASR、实时字幕或 Vite 服务崩溃，Windows 事件日志中也没有 Electron 崩溃记录。

## 修复内容

`启动.bat` 增加日志重定向：

- 应用输出写入 `logs\launcher.log`；
- 启动时自动创建 `logs` 目录和日志文件；
- 日志超过约 10MB 时轮转为 `launcher.log.1`；
- `:NPM` 子过程中的 npm / electron-vite / Electron stdout 和 stderr 全部写入日志；
- 原有 `%ERRORLEVEL%` 捕获保留；
- 启动和失败分支显示日志路径。

这样 Electron 主进程不再直接向可被选中的控制台写日志；控制台被选中时不会再阻塞应用主进程。

## 当前实例说明

本次修复不结束当前 Electron PID，也不重启应用，避免中断正在运行的两个下载任务。当前已卡死实例可按 `Esc` 退出控制台“选择”模式；若仍不恢复，再手动关闭并重新启动应用。

## 文件与回滚

- 修改文件：`启动.bat`
- 备份文件：`启动.bat.bak-20261211`
- 回滚：用备份覆盖 `启动.bat`

## 编码说明

原 `启动.bat` 中部分中文提示已经存在乱码字节。本次采用字节级替换，只新增 ASCII 行，未重写原有非 ASCII 内容，避免进一步破坏脚本。
