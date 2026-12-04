@echo off
chcp 936 >nul
setlocal EnableExtensions
cd /d "%~dp0"
rem ---------- 便携 Node / 构建缓存：优先用项目自带工具链，不写系统盘 ----------
if exist ".tools\node-v24.22.3-win-x64\node.exe" set "PATH=%CD%\.tools\node-v24.22.3-win-x64;%PATH%"
if not defined npm_config_cache set "npm_config_cache=%CD%\.cache\npm"
if not defined ELECTRON_CACHE set "ELECTRON_CACHE=%CD%\.cache\electron"
title 视频工具箱 启动器

rem ==========================================================
rem  视频工具箱 启动脚本（完整重写版）
rem  双击 / 启动.bat dev        开发模式（Vite HMR + Electron 热更新）
rem  启动.bat dev kill         先结束占用 5173 的旧实例进程树，再开发模式
rem  启动.bat dev clean        先清渲染层旧缓存（Cache/Code Cache），再开发模式
rem  启动.bat preview          预览构建产物（缺 out / agent-host 时自动补构建）
rem  启动.bat build            强制重新构建后预览
rem  启动.bat check            仅环境自检，不启动应用
rem  启动.bat clean            仅清渲染层旧缓存（需先退出应用），不启动
rem
rem  编码约定：本文件存为 GBK（无 BOM）+ CRLF；顶部 chcp 936 保证脚本中文正常；
rem  npm / Electron 日志为 UTF-8，调用前后经 :NPM 临时切换 65001 / 936。
rem
rem  已知现象说明：调试/自动化页若出现"未找到 Host 入口（agent-host.cjs）"红色横幅，
rem  那是旧渲染 bundle / 旧缓存或旧安装版窗口的文案；当前源码已无该 UI。
rem  处理：dev clean，或退出后删除 %CD%\userData\Cache 与 Code Cache，或改用本脚本启动。
rem ==========================================================

set "MODE=%~1"
set "SUB=%~2"
if "%MODE%"=="" set "MODE=dev"
set "RC=0"

echo ==================================================
echo    视频工具箱 - %CD%
echo ==================================================
echo.

rem ---------- 0. 按 .nvmrc 钉 Node（仅会话级 PATH，不改全局） ----------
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
echo [依赖] 首次运行，开始安装依赖，首次会下载 Electron 约百余 MB...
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
echo [启动] 开发模式：关闭应用窗口即退出，本窗口 Ctrl+C 可中断
echo [提示] 如仍有旧应用窗口请先手动关闭：旧窗口/旧安装版跑旧 bundle，其报错不代表当前代码
echo [提示] 若页面仍显示旧横幅，用 启动.bat dev clean 清渲染缓存后重启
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
echo [构建] 缺 Agent Host 入口，补构建...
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
echo [自检] 渲染缓存（旧缓存会导致旧横幅）
if exist "%CD%\userData\Cache" (echo    - 存在 Cache（可用 clean 清除）) else (echo    - 无 Cache)
echo [自检] Python 运行时
if defined VT_PYTHON_ROOT (echo    - VT_PYTHON_ROOT: %VT_PYTHON_ROOT%) else (echo    - VT_PYTHON_ROOT: 未设置，将按同级工程自动发现)
set "PY_VER=未加入 PATH"
where python >nul 2>nul
if not errorlevel 1 for /f "delims=" %%v in ('python --version 2^>^&1') do set "PY_VER=%%v"
echo    - python: %PY_VER%
echo.
echo [完成] 自检结束
pause
goto :EOF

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
) else (
  echo [提示] 请关闭占用 5173 的旧窗口后重试；或执行：启动.bat dev kill 自动结束旧实例。
  set "RC=1"
)
goto :EOF

rem ==========================================================
rem  子过程：清渲染层旧缓存（仅可再生的 Cache / Code Cache，不动设置与数据）。
rem  应用仍在运行则拒绝，避免删除占用中的文件。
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
echo [清理] 渲染缓存处理完成（设置/数据未触碰）。
goto :EOF

rem ==========================================================
rem  子过程：切到 UTF-8 执行 npm 命令，结束后切回 GBK
:NPM
chcp 65001 >nul
call %*
set "RC=%ERRORLEVEL%"
chcp 936 >nul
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
echo [错误] 构建失败，请查看上方 tsc / vite 的报错信息。
goto :FAIL

:FAIL_RUN
echo.
echo [错误] 应用异常退出，退出码 %RC%。
goto :FAIL

:FAIL
echo.
pause
exit /b 1

:END_OK
echo.
echo [完成] 应用已退出。
exit /b 0