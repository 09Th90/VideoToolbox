@echo off
rem VideoToolbox vt-calib MCP 启动器（便携插件入口，不写死盘符/用户目录）。
rem 运行时可用环境变量覆盖：VT_CALIB_PYTHON / VT_CALIB_PY_ARGS / VT_PYTHON_ROOT / VT_CALIB_DATA_DIR / VT_CALIB_KB
setlocal
set "VT_REPO=%~dp0..\.."
if "%PYTHONUTF8%"=="" set "PYTHONUTF8=1"
if "%PYTHONIOENCODING%"=="" set "PYTHONIOENCODING=utf-8"
if "%VT_PYTHON_ROOT%"=="" set "VT_PYTHON_ROOT=%VT_REPO%\..\视频工具箱"
if "%VT_CALIB_DATA_DIR%"=="" set "VT_CALIB_DATA_DIR=%VT_REPO%\userData"
if not "%VT_CALIB_PYTHON%"=="" (
  "%VT_CALIB_PYTHON%" %VT_CALIB_PY_ARGS% "%VT_REPO%\python\calib_mcp_server.py" %*
  exit /b %ERRORLEVEL%
)
if "%VT_CALIB_PY_ARGS%"=="" (
  py -3.12 "%VT_REPO%\python\calib_mcp_server.py" %*
) else (
  py %VT_CALIB_PY_ARGS% "%VT_REPO%\python\calib_mcp_server.py" %*
)
exit /b %ERRORLEVEL%
