#requires -Version 5.1
<#
    视频工具箱 TypeScript 版 —— 自研安装程序构建脚本

    约束：
      * 不使用 Inno Setup / NSIS / electron-builder / rcedit / 7-Zip 等任何第三方安装或打包工具；
      * 只使用 Windows 自带 .NET Framework 4.x 编译器（csc.exe）、robocopy 与项目自身的 npm 构建；
      * 安装器、卸载器、图标生成、PE 资源补丁、ZIP 载荷封装全部为本仓库自研代码。

    产物：
      dist\installer\视频工具箱TS_Setup_v<版本>.exe
      dist\installer\SHA256SUMS.txt
#>
param(
    [switch]$SkipAppBuild,
    [string]$OutputDir = "",
    [string]$EngineRoot = "D:\Agent Work\软件开发\视频工具箱"
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$root = Split-Path -Parent $PSScriptRoot
$installerDir = $PSScriptRoot
$buildDir = Join-Path $installerDir "build"
$genDir = Join-Path $buildDir "gen"
$stageDir = Join-Path $buildDir "stage"
$toolsDir = Join-Path $buildDir "tools"
$assetsDir = Join-Path $installerDir "assets"
$srcDir = Join-Path $installerDir "src"
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$robocopy = Join-Path $env:WINDIR "System32\robocopy.exe"

if (-not (Test-Path $csc)) { throw "找不到系统自带 C# 编译器：$csc" }
if ($OutputDir -eq "") { $OutputDir = Join-Path $root "dist\installer" }

$packageJson = Get-Content (Join-Path $root "package.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$productName = "视频工具箱"
$edition = "TypeScript 客户端"
$displayName = "视频工具箱（TypeScript 版）"
$version = [string]$packageJson.version
$description = "视频工具箱：字幕 · 媒体 · 编辑 · 直播工作台"
$publisher = "VideoToolbox"
$appId = "{9A5C3F2E-7B14-4D68-8C0A-5E2F91B7D364}"
$exeName = "视频工具箱.exe"
$uninstallerName = "卸载程序.exe"
$installDirName = "VideoToolbox TS"

$versionParts = [version]$version
$fileVersion = "{0}.{1}.{2}.{3}" -f $versionParts.Major, $versionParts.Minor,
    ([Math]::Max(0, $versionParts.Build)), ([Math]::Max(0, $versionParts.Revision))

function Step([string]$text) {
    Write-Host ""
    Write-Host ("== " + $text) -ForegroundColor Cyan
}

function Invoke-Csc([string[]]$arguments, [string]$what) {
    & $csc @arguments
    if ($LASTEXITCODE -ne 0) { throw "$what 编译失败（csc 退出码 $LASTEXITCODE）" }
}

function Invoke-Robocopy([string]$source, [string]$target) {
    & $robocopy $source $target /E /NFL /NDL /NJH /NJS /NP /R:2 /W:1 | Out-Null
    $code = $LASTEXITCODE
    if ($code -ge 8) { throw "robocopy 失败：$source -> $target（退出码 $code）" }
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

# ---------------------------------------------------------------- 目录准备
Step "准备构建目录"
foreach ($dir in @($buildDir, $genDir, $toolsDir, $assetsDir, $OutputDir)) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
}
if (Test-Path $stageDir) { Remove-Item $stageDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null

# ---------------------------------------------------------------- 生成 BuildInfo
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

$installerAssembly = Join-Path $genDir "AssemblyInfo.Installer.g.cs"
$uninstallerAssembly = Join-Path $genDir "AssemblyInfo.Uninstaller.g.cs"
Write-AssemblyInfo $installerAssembly "$productName 安装程序" "$productName $edition 安装程序"
Write-AssemblyInfo $uninstallerAssembly "$productName 卸载程序" "$productName $edition 卸载程序"

# ---------------------------------------------------------------- 编译自研工具
Step "编译自研构建工具"
Invoke-Csc @(
    "/target:exe",
    ("/out:" + (Join-Path $toolsDir "IconBuilder.exe")),
    "/r:System.dll",
    "/r:System.Core.dll",
    "/r:System.Drawing.dll",
    (Join-Path $installerDir "tools\IconBuilder.cs")
) "IconBuilder"

Invoke-Csc @(
    "/target:exe",
    ("/out:" + (Join-Path $toolsDir "ResourcePatcher.exe")),
    "/r:System.dll",
    "/r:System.Core.dll",
    "/r:System.Drawing.dll",
    (Join-Path $installerDir "tools\ResourcePatcher.cs")
) "ResourcePatcher"

Invoke-Csc @(
    "/target:exe",
    ("/out:" + (Join-Path $toolsDir "PayloadBuilder.exe")),
    "/r:System.dll",
    "/r:System.Core.dll",
    "/r:System.IO.Compression.dll",
    "/r:System.IO.Compression.FileSystem.dll",
    (Join-Path $installerDir "tools\PayloadBuilder.cs")
) "PayloadBuilder"

Step "生成品牌图标"
$icoPath = Join-Path $assetsDir "app_icon.ico"
$pngPath = Join-Path $assetsDir "app_icon.png"
$png1024Path = Join-Path $assetsDir "app_icon_1024.png"
& (Join-Path $toolsDir "IconBuilder.exe") $icoPath $pngPath $png1024Path
if ($LASTEXITCODE -ne 0) { throw "图标生成失败" }

# ---------------------------------------------------------------- 构建应用
if (-not $SkipAppBuild) {
    Step "构建 TypeScript / Electron 应用"
    Push-Location $root
    try {
        & npm run build
        if ($LASTEXITCODE -ne 0) { throw "npm run build 失败（退出码 $LASTEXITCODE）" }
    }
    finally {
        Pop-Location
    }
} else {
    Step "跳过应用构建（使用现有 apps\desktop\out\）"
    if (-not (Test-Path (Join-Path $root "apps\desktop\out\main\index.js"))) { throw "apps\desktop\out\main\index.js 不存在，无法打包" }
}

# ---------------------------------------------------------------- 编译安装器 / 卸载器
Step "编译安装器与卸载器"
$sourceFiles = Get-ChildItem (Join-Path $srcDir "*.cs") | ForEach-Object { $_.FullName }
$rawInstaller = Join-Path $buildDir "installer-raw.exe"
$uninstallerExe = Join-Path $buildDir "$uninstallerName"
$manifest = Join-Path $installerDir "app.manifest"

$installerArgs = $commonFlags + @(
    "/target:winexe",
    "/main:VideoToolbox.Setup.Program",
    "/out:$rawInstaller",
    "/win32icon:$icoPath",
    "/win32manifest:$manifest"
) + $commonRefs + $sourceFiles + @((Join-Path $genDir "BuildInfo.g.cs"), $installerAssembly)
Invoke-Csc $installerArgs "安装器"

$uninstallerArgs = $commonFlags + @(
    "/target:winexe",
    "/main:VideoToolbox.Setup.Program",
    "/define:UNINSTALLER",
    "/out:$uninstallerExe",
    "/win32icon:$icoPath",
    "/win32manifest:$manifest"
) + $commonRefs + $sourceFiles + @((Join-Path $genDir "BuildInfo.g.cs"), $uninstallerAssembly)
Invoke-Csc $uninstallerArgs "卸载器"

# ---------------------------------------------------------------- 组装运行时
Step "组装 Electron 运行时"
$runtimeDir = Join-Path $stageDir "runtime"
$electronDist = Join-Path $root "node_modules\electron\dist"
if (-not (Test-Path (Join-Path $electronDist "electron.exe"))) { throw "找不到 Electron 运行时：$electronDist" }

Invoke-Robocopy $electronDist $runtimeDir
$defaultApp = Join-Path $runtimeDir "resources\default_app.asar"
if (Test-Path $defaultApp) { Remove-Item $defaultApp -Force }
# Electron 发行目录里可能带有人工调试残留，不能进入安装包。
$debugLog = Join-Path $runtimeDir "debug.log"
if (Test-Path $debugLog) { Remove-Item $debugLog -Force }

# 仅保留中文与英文语言包，减少体积；Electron 缺失语言时回退 en-US。
$localeDir = Join-Path $runtimeDir "locales"
if (Test-Path $localeDir) {
    $keepLocales = @("zh-CN.pak", "zh-TW.pak", "en-US.pak", "en-GB.pak")
    Get-ChildItem $localeDir -Filter *.pak | Where-Object { $keepLocales -notcontains $_.Name } |
        Remove-Item -Force
}

$electronExe = Join-Path $runtimeDir "electron.exe"
$appExe = Join-Path $runtimeDir $exeName
Move-Item $electronExe $appExe -Force

$appTarget = Join-Path $runtimeDir "resources\app"
New-Item -ItemType Directory -Force -Path $appTarget | Out-Null
Invoke-Robocopy (Join-Path $root "apps\desktop\out") (Join-Path $appTarget "out")

# Agent Host：utilityProcess 需要真实文件路径，最终 unpack 到 app.asar.unpacked/agent-host。
$agentHostDist = Join-Path $root "apps\agent-host\dist"
if (-not (Test-Path (Join-Path $agentHostDist "agent-host.cjs"))) { throw "缺少 Agent Host 产物：apps\agent-host\dist\agent-host.cjs" }
Invoke-Robocopy $agentHostDist (Join-Path $appTarget "agent-host")

# Python MCP：embeddable 3.12 + 独立 server + 引擎核心快照，干净机无需系统 Python。
$pythonServer = Join-Path $root "python\calib_mcp_server.py"
if (-not (Test-Path $pythonServer)) { throw "缺少 Python MCP Server：$pythonServer" }
New-Item -ItemType Directory -Force -Path (Join-Path $appTarget "python") | Out-Null
Copy-Item $pythonServer (Join-Path $appTarget "python\calib_mcp_server.py") -Force

$pythonRuntime = Join-Path $root ".tools\python-3.12.10-embed-amd64"
if (-not (Test-Path (Join-Path $pythonRuntime "python.exe"))) { throw "缺少 Python embeddable：$pythonRuntime" }
Invoke-Robocopy $pythonRuntime (Join-Path $appTarget "python-runtime")

$engineCore = Join-Path $EngineRoot "src\calib_core"
$engineTarget = Join-Path $appTarget "python-engine\calib_core"
if (-not (Test-Path $engineCore)) { throw "缺少 Python 引擎快照：$engineCore" }
Invoke-Robocopy $engineCore $engineTarget /XD "__pycache__"
$snapshot = [ordered]@{
    version = $version
    generatedAt = (Get-Date -Format "yyyy-MM-ddTHH:mm:sszzz")
    source = $engineCore
    python = (& (Join-Path $pythonRuntime "python.exe") --version)
}
$snapshot | ConvertTo-Json -Depth 4 | Set-Content -Path (Join-Path $appTarget "python-engine\SNAPSHOT.json") -Encoding UTF8

$runtimeManifest = [ordered]@{
    version = $version
    generatedAt = (Get-Date -Format "yyyy-MM-ddTHH:mm:sszzz")
    files = [ordered]@{
        "agent-host/agent-host.cjs" = (Get-FileHash (Join-Path $appTarget "agent-host\agent-host.cjs") -Algorithm SHA256).Hash.ToLowerInvariant()
        "python/calib_mcp_server.py" = (Get-FileHash (Join-Path $appTarget "python\calib_mcp_server.py") -Algorithm SHA256).Hash.ToLowerInvariant()
        "python-runtime/python.exe" = (Get-FileHash (Join-Path $appTarget "python-runtime\python.exe") -Algorithm SHA256).Hash.ToLowerInvariant()
        "python-engine/SNAPSHOT.json" = (Get-FileHash (Join-Path $appTarget "python-engine\SNAPSHOT.json") -Algorithm SHA256).Hash.ToLowerInvariant()
    }
}
$runtimeManifest | ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $appTarget "runtime-manifest.json") -Encoding UTF8

# 应用运行期只依赖 iconv-lite（electron-vite externalizeDepsPlugin）
foreach ($dep in @("iconv-lite", "safer-buffer")) {
    $source = Join-Path $root "node_modules\$dep"
    if (-not (Test-Path $source)) { throw "缺少运行期依赖：$dep" }
    Invoke-Robocopy $source (Join-Path $appTarget "node_modules\$dep")
}

$appPackage = [ordered]@{
    name = "video-toolbox"
    productName = $productName
    version = $version
    description = $description
    main = "./out/main/index.js"
    author = $publisher
    license = "MIT"
}
$appPackageJson = $appPackage | ConvertTo-Json -Depth 4
[IO.File]::WriteAllText((Join-Path $appTarget "package.json"), $appPackageJson, (New-Object Text.UTF8Encoding($false)))

New-Item -ItemType Directory -Force -Path (Join-Path $appTarget "assets") | Out-Null
Copy-Item $pngPath (Join-Path $appTarget "assets\app_icon.png") -Force

# ---------------------------------------------------------------- ASAR 归档
Step "生成 ASAR 归档"
$asarCli = Join-Path $root "node_modules\@electron\asar\bin\asar.mjs"
if (-not (Test-Path $asarCli)) { throw "缺少 ASAR 工具：$asarCli（先 npm install）" }
$appAsar = Join-Path $runtimeDir "resources\app.asar"
$appUnpacked = "$appAsar.unpacked"
if (Test-Path $appAsar) { Remove-Item $appAsar -Force }
if (Test-Path $appUnpacked) { Remove-Item $appUnpacked -Recurse -Force }
& node $asarCli pack $appTarget $appAsar --unpack-dir "{agent-host,python,python-runtime,python-engine}" --unpack "runtime-manifest.json"
if ($LASTEXITCODE -ne 0) { throw "ASAR 归档失败" }
if (-not (Test-Path $appAsar)) { throw "ASAR 归档不存在：$appAsar" }
if (-not (Test-Path (Join-Path $appUnpacked "python-runtime\python.exe"))) { throw "ASAR unpacked 缺少 Python 运行时" }

# ASAR 本身也进清单；清单在 unpacked 根，可独立校验归档完整性。
$asarHash = (Get-FileHash $appAsar -Algorithm SHA256).Hash.ToLowerInvariant()
$runtimeManifest["asar"] = [ordered]@{
    path = "../app.asar"
    sha256 = $asarHash
}
$runtimeManifest | ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $appUnpacked "runtime-manifest.json") -Encoding UTF8
Remove-Item $appTarget -Recurse -Force

# 卸载器随程序安装
Copy-Item $uninstallerExe (Join-Path $runtimeDir $uninstallerName) -Force

Step "写入应用 exe 图标与版本信息"
& (Join-Path $toolsDir "ResourcePatcher.exe") patch $appExe $icoPath $version $productName $description $publisher $exeName
if ($LASTEXITCODE -ne 0) { throw "应用 exe 资源补丁失败" }

# ---------------------------------------------------------------- 生成载荷
Step "生成 ZIP 载荷"
$payloadZip = Join-Path $buildDir "payload.zip"
if (Test-Path $payloadZip) { Remove-Item $payloadZip -Force }
& (Join-Path $toolsDir "PayloadBuilder.exe") makezip $runtimeDir $payloadZip
if ($LASTEXITCODE -ne 0) { throw "载荷 ZIP 生成失败" }

Step "封装安装包"
$outputExe = Join-Path $OutputDir ("视频工具箱TS_Setup_v" + $version + ".exe")
& (Join-Path $toolsDir "PayloadBuilder.exe") append $rawInstaller $payloadZip $outputExe
if ($LASTEXITCODE -ne 0) { throw "安装包封装失败" }

# ---------------------------------------------------------------- 校验与报告
Step "校验产物"
$infoOutput = & (Join-Path $toolsDir "PayloadBuilder.exe") info $outputExe
$infoOutput | Write-Host
if ($LASTEXITCODE -ne 0) { throw "安装包自校验失败" }

$hash = (Get-FileHash $outputExe -Algorithm SHA256).Hash.ToLowerInvariant()
$sumFile = Join-Path $OutputDir "SHA256SUMS.txt"
"{0}  {1}" -f $hash, (Split-Path $outputExe -Leaf) | Set-Content -Path $sumFile -Encoding UTF8

$report = [ordered]@{
    product = $productName
    edition = $edition
    version = $version
    fileVersion = $fileVersion
    builtAt = (Get-Date -Format "yyyy-MM-ddTHH:mm:sszzz")
    installer = (Split-Path $outputExe -Leaf)
    installerBytes = (Get-Item $outputExe).Length
    payloadBytes = (Get-Item $payloadZip).Length
    runtimeFiles = (Get-ChildItem $runtimeDir -Recurse -File | Measure-Object).Count
    pythonRuntime = "Python 3.12.10 embeddable (win-x64)"
    engineSnapshot = (Join-Path $appUnpacked "python-engine\calib_core")
    runtimeManifest = (Join-Path $appUnpacked "runtime-manifest.json")
    sha256 = $hash
    toolchain = "Windows .NET Framework csc 14.8 + 自研 PayloadBuilder / ResourcePatcher / IconBuilder"
}
$report | ConvertTo-Json -Depth 4 | Set-Content -Path (Join-Path $OutputDir "build-report.json") -Encoding UTF8

$sizeMb = [Math]::Round((Get-Item $outputExe).Length / 1MB, 1)
Write-Host ""
Write-Host ("安装包：$outputExe") -ForegroundColor Green
Write-Host ("大小：$sizeMb MB")
Write-Host ("SHA256：$hash")
Write-Host ("校验文件：$sumFile")
