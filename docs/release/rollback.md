# 回滚演练（P8-S8-7）

## 已演练：v2 卸载 / 重装

1. 安装 v2 到 `D:\VT-Clean`（`/S /DIR=D:\VT-Clean`）。
2. 在 PATH 仅保留 `System32` 的环境启动 `视频工具箱.exe`，进程存活。
3. 用 CDP 调 `window.vt.calibAgent.start`，`mode_pgr.srt` start→done，7/7 chunk 提交，截图落 `docs/gates/p8-evidence/cockpit-installed.png`。
4. 静默卸载 `卸载程序.exe /S /DIR=D:\VT-Clean`，安装目录移除；`%APPDATA%\视频工具箱` 保留。
5. 重装同一 v2 安装包，`installer-receipt.txt` 与 `runtime-manifest.json` 重建，历史数据仍可读。

脚本：`installer/rollback-v2.ps1`（可选 `-V1Installer`，卸载 v2 后调用 v1 安装包）。

## v2 → v1

- v1 基线提交：`31d771a chore(v1): Electron 33 基线快照（P0 迁移前）`。
- 本工作区没有保留 v1 安装包二进制；回滚时用该提交重建 v1 安装包，传入 `-V1Installer`。
- 只卸载程序、不删数据（默认 `KeepUserData=true`）；v1 启动后读取同一 `%APPDATA%\视频工具箱` 配置与会话。
- 关闭 `vt.cockpit.enabled` 是无需重装的软回滚，旧 `calib:run` 链路保持可用。

## 限制

- 未在干净 Windows Sandbox/VM 内执行卸载/重装；本轮用独立安装目录 + 剥离 PATH 模拟无 Node/Python 环境。
- v1 安装包未在本轮重建，v2→v1 的二进制回滚只保留脚本和基线提交。
