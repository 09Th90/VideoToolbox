#requires -Version 5.1

<#
    视频工具箱 TypeScript 版 —— 轻量化在线安装程序构建脚本

    说明：
      * 生成单文件轻量化安装包（仅约几百 KB），不内置 Electron、Python 运行时或任何本地模型；
      * 安装时直接从 GitHub 仓库拉取源码并完成程序部署（优先 git clone，无 git 时回退 HTTPS ZIP 归档）；
      * 全栈自研：仅使用 Windows 自带 .NET Framework 4.x 编译器（csc.exe）。

    产物：
      dist\installer\v<版本>\视频工具箱TS_Setup_v<版本>.exe
      dist\installer\v<版本>\hermes-runtime-win-x64.zip   （校准内核运行时归档：独立 Python + hermes-venv，需作为 Release 附件与 setup 同 tag 发布）
      dist\installer\v<版本>\SHA256SUMS.txt
      dist\installer\v<版本>\build-report.json
#>
param(
    [string]$RepoUrl = "https://github.com/09Th90/VideoToolbox",
    [string]$GitRef = "",
    [string]$OutputDir = ""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$installerDir = $PSScriptRoot
$root = Split-Path -Parent $installerDir
$buildDir = Join-Path $installerDir "build-online"
$genDir = Join-Path $buildDir "gen"
$toolsDir = Join-Path $buildDir "tools"
$assetsDir = Join-Path $installerDir "assets"
$srcDir = Join-Path $installerDir "src"
$onlineDir = Join-Path $installerDir "online"
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"

if (-not (Test-Path $csc)) { throw "找不到系统自带 C# 编译器：$csc" }

$packageJson = Get-Content (Join-Path $root "package.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$productName = "视频工具箱"
$edition = "TypeScript 客户端 · 轻量化在线安装版"
$displayName = "视频工具箱（TypeScript 版）"
$version = [string]$packageJson.version
if ($GitRef -eq "") { $GitRef = "v$version" }
if ($OutputDir -eq "") { $OutputDir = Join-Path $root ("dist\installer\v" + $version) }

$description = "视频工具箱：字幕 · 媒体 · 编辑 · 直播工作台"
$publisher = "VideoToolbox"
$appId = "{9A5C3F2E-7B14-4D68-8C0A-5E2F91B7D364}"
$exeName = "启动视频工具箱.cmd"
$uninstallerName = "卸载程序.exe"
$installDirName = "VideoToolbox TS"

$versionParts = [version]$version
$fileVersion = "{0}.{1}.{2}.{3}" -f $versionParts.Major, $versionParts.Minor,
    ([Math]::Max(0, $versionParts.Build)), ([Math]::Max(0, $versionParts.Revision))

$sourceCommit = ""
try {
    $c = (& git -C $root rev-parse HEAD 2>$null)
    if ($LASTEXITCODE -eq 0 -and $c) { $sourceCommit = ([string]$c).Trim() }
} catch { }

function Step([string]$text) {
    Write-Host ""
    Write-Host ("== " + $text) -ForegroundColor Cyan
}

function Invoke-Csc([string[]]$arguments, [string]$what) {
    & $csc @arguments
    if ($LASTEXITCODE -ne 0) { throw "$what 编译失败（csc 退出码 $LASTEXITCODE）" }
}

Step "准备轻量化在线构建目录"
foreach ($dir in @($buildDir, $genDir, $toolsDir, $assetsDir, $OutputDir)) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
}

Step "生成构建信息"
$escapedDescription = $description.Replace('"', '\"')
$buildInfo = @"
using System;

namespace VideoToolbox.Setup
{
    internal static class BuildInfo
    {
        public const string ProductName = "$productName";
        public const string DisplayName = "$displayName";
        public const string Edition = "$edition";
        public const string Version = "$version";
        public const string Publisher = "$publisher";
        public const string AppId = "$appId";
        public const string ExeName = "$exeName";
        public const string UninstallerName = "$uninstallerName";
        public const string InstallDirName = "$installDirName";
        public const string Description = "$escapedDescription";
        public const string DefaultRepoUrl = "$RepoUrl";
        public const string DefaultGitRef = "$GitRef";
        public const string BuildTime = "$(Get-Date -Format "yyyy-MM-ddTHH:mm:sszzz")";
    }
}
"@
[IO.File]::WriteAllText((Join-Path $genDir "BuildInfo.g.cs"), $buildInfo, (New-Object Text.UTF8Encoding($false)))

function Write-AssemblyInfo([string]$path, [string]$title, [string]$assemblyDescription) {
    $text = @"
using System.Reflection;
[assembly: AssemblyTitle("$title")]
[assembly: AssemblyDescription("$assemblyDescription")]
[assembly: AssemblyCompany("$publisher")]
[assembly: AssemblyProduct("$productName")]
[assembly: AssemblyCopyright("Copyright © 2026 $publisher")]
[assembly: AssemblyVersion("$fileVersion")]
[assembly: AssemblyFileVersion("$fileVersion")]
"@
    [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding($false)))
}

$installerAssembly = Join-Path $genDir "AssemblyInfo.OnlineInstaller.g.cs"
$uninstallerAssembly = Join-Path $genDir "AssemblyInfo.Uninstaller.g.cs"
Write-AssemblyInfo $installerAssembly "$productName 在线安装程序" "$productName $edition"
Write-AssemblyInfo $uninstallerAssembly "$productName 卸载程序" "$productName 卸载程序"

Step "生成品牌图标"
$icoPath = Join-Path $assetsDir "app_icon.ico"
$pngPath = Join-Path $assetsDir "app_icon.png"
$png1024Path = Join-Path $assetsDir "app_icon_1024.png"
if (-not (Test-Path $icoPath)) {
    Invoke-Csc @(
        "/target:exe",
        ("/out:" + (Join-Path $toolsDir "IconBuilder.exe")),
        "/r:System.dll",
        "/r:System.Core.dll",
        "/r:System.Drawing.dll",
        (Join-Path $installerDir "tools\IconBuilder.cs")
    ) "IconBuilder"
    & (Join-Path $toolsDir "IconBuilder.exe") $icoPath $pngPath $png1024Path
    if ($LASTEXITCODE -ne 0) { throw "图标生成失败" }
}

$commonRefs = @(
    "/r:System.dll",
    "/r:System.Core.dll",
    "/r:System.Drawing.dll",
    "/r:System.Windows.Forms.dll",
    "/r:System.IO.Compression.dll",
    "/r:System.IO.Compression.FileSystem.dll"
)
$commonFlags = @("/nologo", "/codepage:65001", "/optimize+", "/platform:x64")
$manifest = Join-Path $installerDir "app.manifest"

Step "编译内置卸载器"
$uninstallerExe = Join-Path $buildDir $uninstallerName
$uninstallerSources = Get-ChildItem (Join-Path $srcDir "*.cs") | ForEach-Object { $_.FullName }
Invoke-Csc ($commonFlags + @(
    "/target:winexe",
    "/main:VideoToolbox.Setup.Program",
    "/define:UNINSTALLER",
    "/out:$uninstallerExe",
    "/win32icon:$icoPath",
    "/win32manifest:$manifest"
) + $commonRefs + $uninstallerSources + @((Join-Path $genDir "BuildInfo.g.cs"), $uninstallerAssembly)) "卸载器"

Step "编译轻量化在线安装器"
$outputExe = Join-Path $OutputDir ("视频工具箱TS_Setup_v" + $version + ".exe")
$sharedNames = @(
    "CommandLine.cs",
    "DarkDialog.cs",
    "FileOps.cs",
    "Log.cs",
    "Native.cs",
    "PathDefaults.cs",
    "ProcessGuard.cs",
    "Receipt.cs",
    "RegistryOps.cs",
    "Shortcuts.cs",
    "Theme.cs",
    "WizardForm.cs"
)
$sharedSources = $sharedNames | ForEach-Object { Join-Path $srcDir $_ }
$onlineSources = Get-ChildItem (Join-Path $onlineDir "*.cs") | ForEach-Object { $_.FullName }

Invoke-Csc ($commonFlags + @(
    "/target:winexe",
    "/main:VideoToolbox.Setup.Program",
    "/out:$outputExe",
    "/win32icon:$icoPath",
    "/win32manifest:$manifest",
    "/resource:$uninstallerExe,VideoToolbox.Uninstaller.exe"
) + $commonRefs + $sharedSources + $onlineSources + @((Join-Path $genDir "BuildInfo.g.cs"), $installerAssembly)) "轻量化在线安装器"

Step "复制跨平台在线部署脚本（macOS / Linux）"
$installShSrc = Join-Path $onlineDir "install.sh"
if (Test-Path $installShSrc) {
    Copy-Item $installShSrc (Join-Path $OutputDir "install.sh") -Force
    Copy-Item $installShSrc (Join-Path $OutputDir "install.command") -Force
}

Step "打包内置 Hermes 内核运行时归档（.runtime）"
$runtimeDir = Join-Path $root ".runtime"
$runtimeArchiveName = "hermes-runtime-win-x64.zip"
$runtimeArchivePath = Join-Path $OutputDir $runtimeArchiveName
$runtimeSha = ""
$runtimeBytes = 0
$runtimeFileCount = 0
if (Test-Path -LiteralPath $runtimeDir) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $tmpZip = Join-Path $env:TEMP ("vt-runtime-" + [guid]::NewGuid().ToString("N") + ".zip")
    if (Test-Path -LiteralPath $runtimeArchivePath) { Remove-Item -LiteralPath $runtimeArchivePath -Force }
    $zip = [System.IO.Compression.ZipFile]::Open($tmpZip, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($sub in @("python", "hermes-venv")) {
            $subDir = Join-Path $runtimeDir $sub
            if (-not (Test-Path -LiteralPath $subDir)) { continue }
            $files = Get-ChildItem -LiteralPath $subDir -Recurse -Force -File | Where-Object {
                $_.FullName -notmatch '\\__pycache__\\' -and $_.Extension -ne '.pyc' -and $_.Extension -ne '.pyo'
            }
            foreach ($f in $files) {
                $rel = $f.FullName.Substring($runtimeDir.Length).TrimStart('\').Replace('\', '/')
                if ($rel -eq "hermes-venv/pyvenv.cfg") {
                    # 归档里不写构建机绝对路径：home 使用占位相对值，安装器解压到 <安装目录>\.runtime 后会改写为本机基线 Python 路径
                    $cfgText = (Get-Content -LiteralPath $f.FullName -Raw -Encoding UTF8) -replace '(?m)^home\s*=.*$', 'home = python\cpython-3.14.7-windows-x86_64-none'
                    $entry = $zip.CreateEntry($rel, [System.IO.Compression.CompressionLevel]::Optimal)
                    $writer = New-Object System.IO.StreamWriter($entry.Open(), (New-Object System.Text.UTF8Encoding($false)))
                    try { $writer.Write($cfgText) } finally { $writer.Dispose() }
                } else {
                    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
                }
                $runtimeFileCount++
            }
        }
    } finally {
        $zip.Dispose()
    }
    Move-Item -LiteralPath $tmpZip -Destination $runtimeArchivePath -Force
    $runtimeBytes = (Get-Item -LiteralPath $runtimeArchivePath).Length
    $runtimeSha = (Get-FileHash -LiteralPath $runtimeArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    Write-Host ("运行时归档：$runtimeArchivePath（$runtimeFileCount 个文件，{0:N1} MB）" -f ($runtimeBytes / 1MB))
} else {
    Write-Host "[提示] 未找到 .runtime，跳过运行时归档打包（安装版校准页将提示缺少内置运行时）" -ForegroundColor Yellow
}

Step "生成校验与报告"
$sizeBytes = (Get-Item $outputExe).Length
$sizeKb = [Math]::Round($sizeBytes / 1KB, 1)
$hash = (Get-FileHash $outputExe -Algorithm SHA256).Hash.ToLowerInvariant()
$sumFile = Join-Path $OutputDir "SHA256SUMS.txt"
$sumLines = @("{0}  {1}" -f $hash, (Split-Path $outputExe -Leaf))
if (Test-Path (Join-Path $OutputDir "install.sh")) {
    $shHash = (Get-FileHash (Join-Path $OutputDir "install.sh") -Algorithm SHA256).Hash.ToLowerInvariant()
    $sumLines += ("{0}  install.sh" -f $shHash)
}
if ($runtimeSha -ne "") {
    $sumLines += ("{0}  {1}" -f $runtimeSha, $runtimeArchiveName)
}
$sumLines | Set-Content -Path $sumFile -Encoding UTF8

$report = [ordered]@{
    product = $productName
    edition = $edition
    mode = "online-github-zero-env"
    platforms = @("windows-x64", "macos-arm64", "macos-x64", "linux-x64", "linux-arm64")
    version = $version
    fileVersion = $fileVersion
    builtAt = (Get-Date -Format "yyyy-MM-ddTHH:mm:sszzz")
    installer = (Split-Path $outputExe -Leaf)
    installerBytes = $sizeBytes
    repoUrl = $RepoUrl
    gitRef = $GitRef
    includesLocalModels = $false
    includesHermesVendor = (Test-Path (Join-Path $root "vendor\hermes-agent\run_agent.py"))
    hermesRuntimeArchive = $runtimeArchiveName
    hermesRuntimeSha256 = $runtimeSha
    hermesRuntimeBytes = $runtimeBytes
    hermesRuntimeFileCount = $runtimeFileCount
    zeroEnvBootstrap = $true
    sourceCommit = $sourceCommit
    sha256 = $hash
    toolchain = "Windows .NET Framework csc.exe + POSIX bash（零第三方打包器）"
}
$report | ConvertTo-Json -Depth 4 | Set-Content -Path (Join-Path $OutputDir "build-report.json") -Encoding UTF8

Write-Host ""
Write-Host ("轻量化在线安装包：$outputExe") -ForegroundColor Green
Write-Host ("大小：$sizeKb KB ($sizeBytes 字节)") -ForegroundColor Green
Write-Host ("源仓库：$RepoUrl @ $GitRef（不含本地模型）")
Write-Host ("SHA256：$hash")
Write-Host ("校验文件：$sumFile")
