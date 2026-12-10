# @version 4.22.5

param(
    [string]$InstallDir = "D:\VT-Clean",
    [string]$V1Installer = ""
)
$ErrorActionPreference = "Stop"
$uninstaller = Join-Path $InstallDir "卸载程序.exe"
if (Test-Path $uninstaller) {
    Write-Host "卸载 v2：$InstallDir（保留用户数据）"
    $p = Start-Process -FilePath $uninstaller -ArgumentList "/S", "/DIR=$InstallDir" -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "v2 卸载失败，退出码 $($p.ExitCode)" }
} else {
    Write-Host "未找到 v2 卸载程序，跳过卸载：$uninstaller"
}
if ($V1Installer) {
    if (-not (Test-Path $V1Installer)) { throw "v1 安装包不存在：$V1Installer" }
    Write-Host "安装 v1：$V1Installer"
    $p = Start-Process -FilePath $V1Installer -ArgumentList "/S", "/DIR=$InstallDir" -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "v1 安装失败，退出码 $($p.ExitCode)" }
} else {
    Write-Host "未提供 -V1Installer，仅完成 v2 卸载；v1 可用提交 31d771a 重建。"
}
