@echo off
rem @version 4.26.1

chcp 936 >nul
setlocal EnableExtensions
cd /d "%~dp0"

rem ---------- 便携 Node / 构建缓存：只写项目目录，不污染系统盘 ----------
if exist ".tools\node-v24.22.3-win-x64\node.exe" set "PATH=%CD%\.tools\node-v24.22.3-win-x64;%PATH%"
if not defined npm_config_cache set "npm_config_cache=%CD%\.cache\npm"
if not defined ELECTRON_CACHE set "ELECTRON_CACHE=%CD%\.cache\electron"
title 视频工具箱 启动器

rem ==========================================================
rem  视频工具箱 启动脚本（本文件保存为 GBK / cp936，不是 UTF-8）
rem
rem  双击 / 运行 启动.bat dev        开发模式（Vite HMR + Electron 热更新）
rem  启动.bat dev kill              先结束占用 5173 的旧实例，再开发模式
rem  启动.bat dev clean             先清渲染层缓存（Cache/Code Cache），再开发
rem  启动.bat preview               预览构建产物（缺 out / agent-host 时自动补构建）
rem  启动.bat build                 强制重新构建后预览
rem  启动.bat check                 仅环境自检，不启动应用
rem  启动.bat clean                 仅清渲染层缓存（先退出应用），不启动
rem
rem  编码约定：本文件必须保存为 GBK（无 BOM）+ CRLF，并配合 chcp 936；
rem  npm / Electron 日志为 UTF-8，统一全部重定向到 logs\launcher.log。
rem  控制台不再承载应用输出，所以 :NPM 里不再切换代码页。
rem
rem  控制台冻结（2026-12-11）：Electron 主进程的 stdout/stderr 不再直接继承
rem  控制台；Windows 控制台 QuickEdit 选中状态时，同步写入会挂起进程，导致窗口
rem  假死（Responding=False）；现已把 npm / Electron 输出统一写入日志文件。
rem
rem  已知提示：页面报「未找到 Host 入口（agent-host.cjs）」红色横幅时，
rem  那是旧渲染 bundle / 旧安装包内的旧构建产物或当前源码没有该入口。
rem  处理：dev clean，或退出后删除 %CD%\userData\Cache 与 Code Cache。
rem ==========================================================

set "MODE=%~1"
set "SUB=%~2"
if "%MODE%"=="" set "MODE=dev"
set "RC=0"

rem ---------- 运行日志：避免 Electron 输出被选中的控制台阻塞 ----------
set "VT_LOG_DIR=%CD%\logs"
set "VT_LOG=%VT_LOG_DIR%\launcher.log"
if not exist "%VT_LOG_DIR%" mkdir "%VT_LOG_DIR%" >nul 2>nul
if not exist "%VT_LOG%" type nul >> "%VT_LOG%"
if exist "%VT_LOG%" for %%A in ("%VT_LOG%") do if %%~zA GTR 10485760 move /y "%VT_LOG%" "%VT_LOG%.1" >nul
echo [日志] 运行日志写入 %VT_LOG%

echo ==================================================
echo   视频工具箱 - %CD%
echo ==================================================
echo.

rem ---------- 0. 按 .nvmrc 钉 Node（只改本会话 PATH） ----------
set "VT_NODE_WANT="
if not exist ".tools\node-v24.22.3-win-x64\node.exe" if exist ".nvmrc" set /p VT_NODE_WANT=<.nvmrc
if not exist ".tools\node-v24.22.3-win-x64\node.exe" if defined VT_NODE_WANT if defined NVM_HOME if exist "%NVM_HOME%\v%VT_NODE_WANT%\node.exe" (
  set "PATH=%NVM_HOME%\v%VT_NODE_WANT%;%PATH%"
  echo [环境] 已按 .nvmrc 钉 Node: v%VT_NODE_WANT%（仅本会话，全局不变）
)

rem ---------- 1. Node.js ----------
where node >nul 2>nul
if errorlevel 1 goto :NO_NODE
set "NODE_V=未知"
set "NPM_V=未知"
for /f "delims=" %%v in ('node -v 2^>nul') do set "NODE_V=%%v"
for /f "delims=" %%v in ('npm -v 2^>nul') do set "NPM_V=%%v"
echo [环境] Node %NODE_V%   npm %NPM_V%
echo %NODE_V% | findstr /b /c:"v24." >nul || echo [警告] Node %NODE_V% 与 engines ^>=24 ^<25 不符，建议 nvm install %VT_NODE_WANT% 后重开

rem ---------- 2. 依赖 ----------
if exist "node_modules\electron-vite" goto :DEPS_OK
echo [依赖] 首次运行，开始安装依赖（首次会下载 Electron 约 100MB）...
call :NPM npm install
if not "%RC%"=="0" goto :FAIL_INSTALL
echo [依赖] 安装完成。
:DEPS_OK

rem ---------- 3. 分发 ----------
if /i "%MODE%"=="check"   goto :RUN_CHECK
if /i "%MODE%"=="dev"     goto :RUN_DEV
if /i "%MODE%"=="preview" goto :RUN_PREVIEW
if /i "%MODE%"=="build"   goto :RUN_BUILD
if /i "%MODE%"=="clean"   goto :RUN_CLEAN

echo [错误] 未知参数: %MODE%
echo        可用参数: dev [kill^|clean] / preview / build / check / clean
goto :FAIL

rem ==========================================================
:RUN_DEV
call :PORT_5173 %SUB%
if not "%RC%"=="0" goto :FAIL
if /i "%SUB%"=="clean" call :CLEAR_RENDERER_CACHE
echo.
echo [启动] 开发模式：关闭应用窗口即退出，本窗口 Ctrl+C 可强制中断。
echo [提示] 如有旧应用窗口未关闭，可能仍跑旧 bundle 导致页面显示异常。
echo [提示] 页面白屏请执行 启动.bat dev clean 清渲染层缓存后重试。
echo.
call :NPM npm run dev
if not "%RC%"=="0" goto :FAIL_RUN
goto :END_OK

:RUN_PREVIEW
if exist "apps\desktop\out\main\index.js" goto :PREVIEW_OUT_OK
echo [构建] 未找到构建产物，先执行构建...
call :NPM npm run build
if not "%RC%"=="0" goto :FAIL_BUILD
:PREVIEW_OUT_OK
if exist "apps\agent-host\dist\agent-host.cjs" goto :PREVIEW_GO
echo [构建] 缺 Agent Host 入口，开始补构建...
call :NPM npm run build -w @vt/agent-host
if not "%RC%"=="0" goto :FAIL_BUILD
:PREVIEW_GO
echo.
echo [启动] 预览构建产物
echo.
call :NPM npm start
if not "%RC%"=="0" goto :FAIL_RUN
goto :END_OK

:RUN_BUILD
echo.
echo [构建] 类型检查 + 三端生产构建
echo.
call :NPM npm run build
if not "%RC%"=="0" goto :FAIL_BUILD
echo.
echo [启动] 预览构建产物
echo.
call :NPM npm start
if not "%RC%"=="0" goto :FAIL_RUN
goto :END_OK

:RUN_CLEAN
call :CLEAR_RENDERER_CACHE
if not "%RC%"=="0" goto :FAIL
goto :END_OK

rem ==========================================================
:RUN_CHECK
echo.
echo [自检] 依赖
if exist "node_modules\electron-vite"              (echo    - electron-vite: OK) else (echo    - electron-vite: 缺失)
if exist "node_modules\electron\dist\electron.exe" (echo    - electron 运行时: OK) else (echo    - electron 运行时: 缺失)
echo [自检] 构建产物
if exist "apps\desktop\out\main\index.js"       (echo    - apps\desktop\out\main\index.js: OK) else (echo    - apps\desktop\out\main\index.js: 缺失)
if exist "apps\desktop\out\preload\index.js"    (echo    - apps\desktop\out\preload\index.js: OK) else (echo    - apps\desktop\out\preload\index.js: 缺失)
if exist "apps\desktop\out\renderer\index.html" (echo    - apps\desktop\out\renderer\index.html: OK) else (echo    - apps\desktop\out\renderer\index.html: 缺失)
if exist "apps\agent-host\dist\agent-host.cjs"  (echo    - agent-host 入口: OK) else (echo    - agent-host 入口: 缺失（npm run build -w @vt/agent-host）)
if exist "apps\agent-host\dist\agent-host.sha256" (echo    - agent-host 哈希: OK) else (echo    - agent-host 哈希: 缺失)
echo [自检] 开发端口
set "P5173=空闲"
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":5173 .*LISTENING"') do set "P5173=被占用 PID %%p"
echo    - 127.0.0.1:5173: %P5173%
echo [自检] 渲染缓存
if exist "%CD%\userData\Cache" echo    - 存在 Cache（页面异常请执行 clean 清理）
if not exist "%CD%\userData\Cache" echo    - 无 Cache
echo [自检] Python 运行时
if defined VT_PYTHON_ROOT echo    - VT_PYTHON_ROOT: %VT_PYTHON_ROOT%
if not defined VT_PYTHON_ROOT echo    - VT_PYTHON_ROOT: 未设置，将按便携目录自动发现
set "PY_VER=未在 PATH 中找到"
where python >nul 2>nul
if not errorlevel 1 for /f "delims=" %%v in ('python --version 2^>^&1') do set "PY_VER=%%v"
echo    - PATH 中的 python: %PY_VER%（仅供参考，实际运行时以程序自带为准）
echo.
echo [完成] 自检结束
echo [日志] %VT_LOG%
pause
exit /b 0

rem ==========================================================
rem  子过程：dev 端口 5173 冲突处理（非交互，行为确定）。
rem  %1=kill 时自动结束占用进程树；否则提示后中止，避免新实例 strictPort 失败只剩旧窗口。
:PORT_5173
set "RC=0"
set "VT_PID="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":5173 .*LISTENING"') do set "VT_PID=%%p"
if not defined VT_PID goto :EOF
echo [警告] 开发端口 5173 被 PID %VT_PID% 占用（通常是未关闭的旧实例）。
tasklist /fi "PID eq %VT_PID%" /fo table /nh
if /i "%~1"=="kill" (
  echo [环境] 按 dev kill 指令结束旧实例进程树...
  taskkill /PID %VT_PID% /T /F >nul 2>nul
  timeout /t 2 /nobreak >nul
  set "VT_PID="
  for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":5173 .*LISTENING"') do set "VT_PID=%%p"
  if defined VT_PID (
    echo [错误] 端口 5173 仍被占用，请手动关闭后重试。
    set "RC=1"
  )
)
if /i not "%~1"=="kill" (
  echo [提示] 请关闭占用 5173 的旧窗口后重试；或执行：启动.bat dev kill 自动结束旧实例。
  set "RC=1"
)
goto :EOF

rem ==========================================================
rem  子过程：清渲染层旧缓存（只删 Cache / Code Cache，不动设置与数据）。
rem  应用若在运行则拒绝，避免删除占用中的文件。
:CLEAR_RENDERER_CACHE
set "RC=0"
tasklist /fi "IMAGENAME eq electron.exe" /fo csv /nh | findstr /i "electron.exe" >nul
if not errorlevel 1 (
  echo [错误] 检测到应用仍在运行，请先完全退出再执行 clean。
  set "RC=1"
  goto :EOF
)
set "UD=%CD%\userData"
if exist "%UD%\tmp" rmdir /s /q "%UD%\tmp"
if exist "%UD%\Cache" (
  rmdir /s /q "%UD%\Cache"
  echo [清理] 已删除 %UD%\Cache
)
if exist "%UD%\Code Cache" (
  rmdir /s /q "%UD%\Code Cache"
  echo [清理] 已删除 %UD%\Code Cache
)
echo [清理] 渲染缓存处理完成（设置/数据未改动）。
goto :EOF

rem ==========================================================
rem  子过程：执行 npm 命令并完整写入运行日志
rem  重定向保持字节原样：npm 是 UTF-8 输出，避免控制台转码损坏。
:NPM
echo.>>"%VT_LOG%"
echo [%DATE% %TIME%] ==== >>"%VT_LOG%"
call %* >>"%VT_LOG%" 2>&1
set "RC=%ERRORLEVEL%"
goto :EOF

rem ==========================================================
:NO_NODE
echo [错误] 未检测到 Node.js。本工程 engines 要求 Node 24（见 .nvmrc），推荐 nvm install 24.22.3。
echo        下载地址: https://nodejs.org/
goto :FAIL

:FAIL_INSTALL
echo.
echo [错误] 依赖安装失败。网络受限时可切换镜像后重试：
echo        npm config set registry https://registry.npmmirror.com
echo        set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
goto :FAIL

:FAIL_BUILD
echo.
echo [错误] 构建失败，请查看上方 tsc / vite 的编译信息。
goto :FAIL

:FAIL_RUN
echo.
echo [错误] 应用异常退出，退出码 %RC%。
goto :FAIL

:FAIL
echo.
echo [日志] %VT_LOG%
pause
exit /b 1

:END_OK
echo.
echo [完成] 应用已退出。
exit /b 0