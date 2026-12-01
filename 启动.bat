@echo off
chcp 936 >nul
setlocal
cd /d "%~dp0"
title 视频工具箱 启动器

rem ==========================================================
rem  视频工具箱 启动脚本
rem  双击              开发模式（Vite HMR + Electron 热更新）
rem  启动.bat preview  预览构建产物（缺 out 时自动构建）
rem  启动.bat build    强制重新构建后预览
rem  启动.bat check    仅做环境自检，不启动应用
rem
rem  编码约定：本文件存为 GBK，顶部 chcp 936 保证脚本自身中文正常；
rem  npm / Electron 的日志是 UTF-8，调用前后临时切换 65001 / 936。
rem ==========================================================

set "MODE=%~1"
if "%MODE%"=="" set "MODE=dev"
set "RC=0"

echo ==================================================
echo    视频工具箱 - %CD%
echo ==================================================
echo.

rem ---------- 1. Node.js ----------
where node >nul 2>nul
if errorlevel 1 goto :NO_NODE
set "NODE_V=未知"
set "NPM_V=未知"
for /f "delims=" %%v in ('node -v 2^>nul') do set "NODE_V=%%v"
for /f "delims=" %%v in ('npm -v 2^>nul') do set "NPM_V=%%v"
echo [环境] Node %NODE_V%   npm %NPM_V%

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

echo [错误] 未知参数: %MODE%
echo        可用参数: dev / preview / build / check
goto :FAIL

rem ==========================================================
:RUN_DEV
echo.
echo [启动] 开发模式：关闭应用窗口即退出，本窗口 Ctrl+C 可中断
echo.
call :NPM npm run dev
if not "%RC%"=="0" goto :FAIL_RUN
goto :END_OK

:RUN_PREVIEW
if exist "out\main\index.js" goto :PREVIEW_GO
echo [构建] 未找到构建产物，先执行构建...
call :NPM npm run build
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

rem ==========================================================
:RUN_CHECK
echo.
echo [自检] 依赖
if exist "node_modules\electron-vite"              (echo    - electron-vite: OK) else (echo    - electron-vite: 缺失)
if exist "node_modules\electron\dist\electron.exe" (echo    - electron 运行时: OK) else (echo    - electron 运行时: 缺失)
echo [自检] 构建产物
if exist "out\main\index.js"       (echo    - out\main\index.js: OK) else (echo    - out\main\index.js: 缺失)
if exist "out\preload\index.js"    (echo    - out\preload\index.js: OK) else (echo    - out\preload\index.js: 缺失)
if exist "out\renderer\index.html" (echo    - out\renderer\index.html: OK) else (echo    - out\renderer\index.html: 缺失)
echo [自检] 开发端口
set "P5173=空闲"
for /f "delims=" %%l in ('netstat -ano ^| findstr /c:":5173"') do set "P5173=被占用"
echo    - 127.0.0.1:5173: %P5173%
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
rem  子过程：切到 UTF-8 执行 npm 命令，结束后切回 GBK
rem  用法：call :NPM npm run dev
:NPM
chcp 65001 >nul
call %*
set "RC=%ERRORLEVEL%"
chcp 936 >nul
goto :EOF

rem ==========================================================
:NO_NODE
echo [错误] 未检测到 Node.js，请安装 Node.js 18 或更高版本后重试。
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