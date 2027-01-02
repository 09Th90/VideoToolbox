#requires -Version 5.1

<#
    视频工具箱 TypeScript 版 —— 自研安装程序构建脚本

    约束：
      * 不使用 Inno Setup / NSIS / electron-builder / rcedit / 7-Zip 等任何第三方安装或打包工具；
      * 只使用 Windows 自带 .NET Framework 4.x 编译器（csc.exe）、robocopy 与项目自身的 npm 构建；
      * 安装器、卸载器、图标生成、PE 资源补丁、ZIP 载荷封装全部为本仓库自研代码。

    产物：
      dist\installer\视频工具箱TS_Setup_v<版本>.exe
      dist\installer\runtime-manifest.json
      dist\installer\SHA256SUMS.txt
#>
param(
    [switch]$SkipAppBuild,
    [string]$OutputDir = "",
    [string]$EngineRoot = "",
    [switch]$WithoutEngine
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$root = Split-Path -Parent $PSScriptRoot
# 引擎根：默认使用本仓 engine/；可用 -EngineRoot 显式指定（含 src\agent_cli.py）。
if ($EngineRoot -eq "") { $EngineRoot = Join-Path $root "engine" }
$EngineRoot = [IO.Path]::GetFullPath($EngineRoot)
$bundleEngine = -not $WithoutEngine
if ($bundleEngine -and -not (Test-Path (Join-Path $EngineRoot "src\agent_cli.py"))) {
    throw "找不到 Python 引擎根：$EngineRoot（需含 src\agent_cli.py；或加 -WithoutEngine 退回目录联接模式）"
}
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
$edition = "TypeScript 客户端 · 开发版"
$displayName = "视频工具箱（TypeScript 版）"
$version = [string]$packageJson.version

$sourceCommit = ""
$sourceTag = $null
$sourceDirty = $null
try {
    & git -C $root rev-parse --is-inside-work-tree 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) {
        $commitText = (& git -C $root rev-parse HEAD 2>$null)
        if ($LASTEXITCODE -eq 0 -and $commitText) { $sourceCommit = ([string]$commitText).Trim() }
        $tagText = (& git -C $root describe --tags --exact-match 2>$null)
        if ($LASTEXITCODE -eq 0 -and $tagText) { $sourceTag = ([string]$tagText).Trim() }
        $statusText = @(& git -C $root status --porcelain 2>$null)
        if ($LASTEXITCODE -eq 0) { $sourceDirty = [bool]($statusText | Where-Object { $_ -and $_.Trim() }) }
    }
} catch {
    Write-Host ("  [warn] 无法读取 git 来源信息：{0}" -f $_.Exception.Message)
}
$manifestSourceCommit = $null
if ($sourceCommit -ne "") { $manifestSourceCommit = $sourceCommit }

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

function Invoke-Robocopy([string]$source, [string]$target, [Parameter(ValueFromRemainingArguments = $true)][string[]]$extra) {
    $arguments = @($source, $target, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NP", "/R:2", "/W:1") + ($extra | Where-Object { $_ })
    & $robocopy @arguments | Out-Null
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
if (Test-Path $stageDir) {
    # 直接 Remove-Item 会被 PySide6 QML obj 目录的超长路径挡住（>260 字符），
    # 先用 robocopy 空目录 /MIR 清空，再删空壳。
    $__empty = Join-Path $buildDir ".empty"
    New-Item -ItemType Directory -Force -Path $__empty | Out-Null
    & robocopy $__empty $stageDir /MIR /NFL /NDL /NJH /NJS /NC /NS /R:1 /W:1 | Out-Null
    Remove-Item $stageDir -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item $__empty -Recurse -Force -ErrorAction SilentlyContinue
}
if (Test-Path $stageDir) { throw "无法清空旧暂存目录（可能存在超长路径）：$stageDir" }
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

# Python MCP + 同步桥：embeddable 3.12 + 独立 server + 引擎核心快照，干净机无需系统 Python。
$pythonDir = Join-Path $root "python"
$pythonServer = Join-Path $pythonDir "calib_mcp_server.py"
if (-not (Test-Path $pythonServer)) { throw "缺少 Python MCP Server：$pythonServer" }
$syncBridge = Join-Path $pythonDir "sync_bridge.py"
if (-not (Test-Path $syncBridge)) { throw "缺少同步桥：$syncBridge" }
New-Item -ItemType Directory -Force -Path (Join-Path $appTarget "python") | Out-Null
# 整个 python/ 目录的 .py 一起入包（mcp server / engine adapter / sync bridge 缺一不可）。
Get-ChildItem $pythonDir -Filter *.py | Copy-Item -Destination (Join-Path $appTarget "python") -Force

$vpSyncBundled = $false
if ($bundleEngine) {
    # 全量随包：引擎根 = <安装>\resources\python-engine（src + 根级脚本 + tools 运行时）。
    # 引擎按 APP_DIR\tools\python 找解释器，所以 Python 必须留在引擎根的 tools 下，
    # 不能另放 python-runtime，否则同一份 2.45 GB 运行时会被复制两遍。
    $engineTarget = Join-Path $runtimeDir "resources\python-engine"
    Invoke-Robocopy (Join-Path $EngineRoot "src") (Join-Path $engineTarget "src") /XD "__pycache__"
    Get-ChildItem $EngineRoot -Filter *.py -File | Copy-Item -Destination $engineTarget -Force
    # 运行期二进制；模型权重（asr_model / live_model）不随包，首次启动引导下载；
    # playright / mihomo 属旧 GUI 残留，TS 版不用。
    Invoke-Robocopy (Join-Path $EngineRoot "tools") (Join-Path $engineTarget "tools") `
        /XD "asr_model" "live_model" "ms-playwright" "mihomo" "__pycache__"
    foreach ($required in @("tools\python\python.exe", "tools\ffmpeg.exe", "tools\ffprobe.exe", "tools\yt-dlp.exe", "tools\mpv\libmpv-2.dll", "tools\mpv\mpv.py", "src\features\_editor_cli.py", "src\features\_editor_service.py", "src\features\_player_daemon.py", "src\features\_mpv_loader.py")) {
        if (-not (Test-Path (Join-Path $engineTarget $required))) {
            throw "随包引擎缺少 $required：$engineTarget"
        }
    }

    # VC++ 2015-2022 运行库（app-local）：干净 Windows 的 System32 不含 msvcp140/vcruntime140/vcomp140，
    # 缺了会导致 ctranslate2.dll（faster-whisper 的推理后端）在目标机上 "Could not find module ... or one of its dependencies"。
    # 运行库必须紧挨 python.exe 放置，随包分发，不能依赖目标机预装 VC++ redist。
    $vcRuntimeDlls = @("msvcp140.dll", "msvcp140_1.dll", "msvcp140_2.dll",
                       "vcruntime140.dll", "vcruntime140_1.dll", "concrt140.dll", "vcomp140.dll")
    $vcTarget = Join-Path $engineTarget "tools\python"
    foreach ($dll in $vcRuntimeDlls) {
        $dest = Join-Path $vcTarget $dll
        if (-not (Test-Path $dest)) {
            $src = Join-Path $env:WINDIR "System32\$dll"
            if (-not (Test-Path $src)) { throw "构建机缺少 VC++ 运行库 $dll（$src），无法随包分发" }
            Copy-Item $src $dest -Force
        }
    }
    foreach ($dll in $vcRuntimeDlls) {
        if (-not (Test-Path (Join-Path $vcTarget $dll))) {
            throw "随包引擎缺少 VC++ 运行库 $dll：$vcTarget"
        }
    }
    Write-Host "  VC++ 2015-2022 运行库已随包（tools\python，7 个 DLL）"
    $engineSnapshot = Join-Path $engineTarget "src"
    $pythonVersionText = (& (Join-Path $engineTarget "tools\python\python.exe") --version)
    $vpSyncBundled = Test-Path (Join-Path $engineTarget "src\features\voiceprint\voiceprint_sync.py")
    $engineBundle = "bundled"
} else {
    # 旧模式：小型 embeddable + 只带 calib_core 快照，安装时靠目录联接指向外部引擎。
    $pythonRuntime = Join-Path $root ".tools\python-3.12.10-embed-amd64"
    if (-not (Test-Path (Join-Path $pythonRuntime "python.exe"))) { throw "缺少 Python embeddable：$pythonRuntime" }
    Invoke-Robocopy $pythonRuntime (Join-Path $appTarget "python-runtime")

    $engineCore = Join-Path $EngineRoot "src\calib_core"
    $engineTarget = Join-Path $appTarget "python-engine\calib_core"
    if (-not (Test-Path $engineCore)) { throw "缺少 Python 引擎快照：$engineCore" }
    Invoke-Robocopy $engineCore $engineTarget /XD "__pycache__"

    # 声纹同步模块：纯 stdlib，独立于 features 其它模块；引擎有才随包，缺失不阻断构建。
    $vpSyncSource = Join-Path $EngineRoot "src\features\voiceprint\voiceprint_sync.py"
    if (Test-Path $vpSyncSource) {
        New-Item -ItemType Directory -Force -Path (Join-Path $appTarget "python-engine\voiceprint") | Out-Null
        Copy-Item $vpSyncSource (Join-Path $appTarget "python-engine\voiceprint\voiceprint_sync.py") -Force
        $vpSyncBundled = $true
        Write-Host "  声纹同步模块已随包：python-engine\voiceprint\voiceprint_sync.py"
    } else {
        Write-Host "  [跳过] 引擎无 voiceprint_sync.py，安装版声纹同步如实报不可用：$vpSyncSource"
    }
    $engineSnapshot = Join-Path $appTarget "python-engine\calib_core"
    $pythonVersionText = (& (Join-Path $pythonRuntime "python.exe") --version)
    $engineBundle = "linked"
}

$snapshot = [ordered]@{
    version = $version
    generatedAt = (Get-Date -Format "yyyy-MM-ddTHH:mm:sszzz")
    source = $engineSnapshot
    python = $pythonVersionText
    bundle = $engineBundle
    voiceprintSync = $vpSyncBundled
}
$snapshotDir = if ($bundleEngine) { Join-Path $runtimeDir "resources\python-engine" } else { Join-Path $appTarget "python-engine" }
New-Item -ItemType Directory -Force -Path $snapshotDir | Out-Null
$snapshot | ConvertTo-Json -Depth 4 | Set-Content -Path (Join-Path $snapshotDir "SNAPSHOT.json") -Encoding UTF8

$manifestFiles = [ordered]@{
    "agent-host/agent-host.cjs" = (Get-FileHash (Join-Path $appTarget "agent-host\agent-host.cjs") -Algorithm SHA256).Hash.ToLowerInvariant()
    "python/calib_mcp_server.py" = (Get-FileHash (Join-Path $appTarget "python\calib_mcp_server.py") -Algorithm SHA256).Hash.ToLowerInvariant()
    "python/sync_bridge.py" = (Get-FileHash (Join-Path $appTarget "python\sync_bridge.py") -Algorithm SHA256).Hash.ToLowerInvariant()
}
if ($bundleEngine) {
    # 引擎在 asar 之外：清单用 ../ 相对 unpacked 目录定位，只钉两个启动关键文件。
    $manifestFiles["../python-engine/SNAPSHOT.json"] = (Get-FileHash (Join-Path $runtimeDir "resources\python-engine\SNAPSHOT.json") -Algorithm SHA256).Hash.ToLowerInvariant()
    $manifestFiles["../python-engine/src/agent_cli.py"] = (Get-FileHash (Join-Path $runtimeDir "resources\python-engine\src\agent_cli.py") -Algorithm SHA256).Hash.ToLowerInvariant()
    $manifestFiles["../python-engine/tools/python/python.exe"] = (Get-FileHash (Join-Path $runtimeDir "resources\python-engine\tools\python\python.exe") -Algorithm SHA256).Hash.ToLowerInvariant()
} else {
    $manifestFiles["python-runtime/python.exe"] = (Get-FileHash (Join-Path $appTarget "python-runtime\python.exe") -Algorithm SHA256).Hash.ToLowerInvariant()
    $manifestFiles["python-engine/SNAPSHOT.json"] = (Get-FileHash (Join-Path $appTarget "python-engine\SNAPSHOT.json") -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($vpSyncBundled) {
        $manifestFiles["python-engine/voiceprint/voiceprint_sync.py"] = (Get-FileHash (Join-Path $appTarget "python-engine\voiceprint\voiceprint_sync.py") -Algorithm SHA256).Hash.ToLowerInvariant()
    }
}

$runtimeManifest = [ordered]@{
    version = $version
    generatedAt = (Get-Date -Format "yyyy-MM-ddTHH:mm:sszzz")
    sourceCommit = $manifestSourceCommit
    sourceTag = $sourceTag
    sourceDirty = $sourceDirty
    files = $manifestFiles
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

# 首启数据模板：只放中性配置，不含任何本机路径；程序首次启动 seed 到数据根。
$templateSource = Join-Path $installerDir "data-templates"
if (-not (Test-Path $templateSource)) { throw "缺少数据模板目录：$templateSource" }
$templateTarget = Join-Path $runtimeDir "resources\data-templates"
New-Item -ItemType Directory -Force -Path $templateTarget | Out-Null
Copy-Item (Join-Path $templateSource "*.json") $templateTarget -Force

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
if ($bundleEngine) {
    if (-not (Test-Path (Join-Path $runtimeDir "resources\python-engine\tools\python\python.exe"))) {
        throw "随包引擎缺少解释器：resources\python-engine\tools\python\python.exe"
    }
} elseif (-not (Test-Path (Join-Path $appUnpacked "python-runtime\python.exe"))) {
    throw "ASAR unpacked 缺少 Python 运行时"
}

# ASAR 本身也进清单；清单在 unpacked 根，可独立校验归档完整性。
$asarHash = (Get-FileHash $appAsar -Algorithm SHA256).Hash.ToLowerInvariant()
$runtimeManifest["asar"] = [ordered]@{
    path = "../app.asar"
    sha256 = $asarHash
}
$runtimeManifest | ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $appUnpacked "runtime-manifest.json") -Encoding UTF8
$outputManifest = Join-Path $OutputDir "runtime-manifest.json"
Copy-Item (Join-Path $appUnpacked "runtime-manifest.json") $outputManifest -Force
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
    pythonRuntime = $pythonVersionText
    engineBundle = $engineBundle
    engineRoot = $EngineRoot
    engineSnapshot = $engineSnapshot
    sourceCommit = $manifestSourceCommit
    sourceTag = $sourceTag
    sourceDirty = $sourceDirty
    runtimeManifest = (Join-Path $appUnpacked "runtime-manifest.json")
    releaseManifest = $outputManifest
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
