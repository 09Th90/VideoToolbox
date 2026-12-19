@echo off
rem @version 4.26.1

chcp 936 >nul
setlocal EnableExtensions
cd /d "%~dp0"

rem ---------- ��Я Node / �������棺ֻд��ĿĿ¼������Ⱦϵͳ�� ----------
if exist ".tools\node-v24.22.3-win-x64\node.exe" set "PATH=%CD%\.tools\node-v24.22.3-win-x64;%PATH%"
if not defined npm_config_cache set "npm_config_cache=%CD%\.cache\npm"
if not defined ELECTRON_CACHE set "ELECTRON_CACHE=%CD%\.cache\electron"
title ��Ƶ������ ������

rem ==========================================================
rem  ��Ƶ������ �����ű������ļ����� GBK / cp936������ UTF-8��
rem
rem  ˫�� / ���� ����.bat dev        ����ģʽ��Vite HMR + Electron �ȸ��£�
rem  ����.bat dev kill               �Ƚ���ռ�� 5173 �ľ�ʵ�����ٿ�����ģʽ
rem  ����.bat dev clean              �����Ⱦ�㻺�棨Cache/Code Cache���ٿ�
rem  ����.bat preview                Ԥ���������ȱ out / agent-host ʱ�Զ�������
rem  ����.bat build                  ǿ�����¹�����Ԥ��
rem  ����.bat check                  �����Լ죬������Ӧ��
rem  ����.bat clean                  ����Ⱦ�㻺�棨�����˳�Ӧ�ã���������
rem
rem  ����Լ�������ļ����뱣��Ϊ GBK���� BOM��+ CRLF����� chcp 936��
rem  npm / Electron ��־�� UTF-8������ȫ���ض��� logs\launcher.log��
rem  ����̨���ٳ���Ӧ���������˲���Ҫ�� :NPM ���л�����ҳ��
rem
rem  ����̨����������2026-12-11����Electron �����̵� stdout/stderr ��ֱ�Ӽ̳�
rem  ����̨��Windows ���� QuickEdit��ѡ��״̬ʱ��ͬ�����������̣����´���
rem  �ɼ��� Responding=False�������� npm / Electron ���һ��д��־�ļ���
rem
rem  ��֪��ʾ��ҳ�汨��δ�ҵ� Host ��ڣ�agent-host.cjs������ɫ���ʱ��
rem  ������Ⱦ bundle / ��ִ�а�װ���ڵľɹ�������ǰԴ�����޴����⡣
rem  ��dev clean������ɾ�� %CD%\userData\Cache ������κ����ݡ�
rem ==========================================================

set "MODE=%~1"
set "SUB=%~2"
if "%MODE%"=="" set "MODE=dev"
set "RC=0"

rem ---------- ������־���� Electron ������ڿ�ѡ�еĿ���̨֮�� ----------
set "VT_LOG_DIR=%CD%\logs"
set "VT_LOG=%VT_LOG_DIR%\launcher.log"
if not exist "%VT_LOG_DIR%" mkdir "%VT_LOG_DIR%" >nul 2>nul
if not exist "%VT_LOG%" type nul >> "%VT_LOG%"
if exist "%VT_LOG%" for %%A in ("%VT_LOG%") do if %%~zA GTR 10485760 move /y "%VT_LOG%" "%VT_LOG%.1" >nul
echo [��־] �������д�� %VT_LOG%

echo ==================================================
echo   ��Ƶ������ - %CD%
echo ==================================================
echo.

rem ---------- 0. �� .nvmrc �� Node��ֻ�ı��Ự PATH�� ----------
set "VT_NODE_WANT="
if not exist ".tools\node-v24.22.3-win-x64\node.exe" if exist ".nvmrc" set /p VT_NODE_WANT=<.nvmrc
if not exist ".tools\node-v24.22.3-win-x64\node.exe" if defined VT_NODE_WANT if defined NVM_HOME if exist "%NVM_HOME%\v%VT_NODE_WANT%\node.exe" (
  set "PATH=%NVM_HOME%\v%VT_NODE_WANT%;%PATH%"
  echo [����] �Ѱ� .nvmrc �л� Node: v%VT_NODE_WANT%�������Ự��
)

rem ---------- 1. Node.js ----------
where node >nul 2>nul
if errorlevel 1 goto :NO_NODE
set "NODE_V=δ֪"
set "NPM_V=δ֪"
for /f "delims=" %%v in ('node -v 2^>nul') do set "NODE_V=%%v"
for /f "delims=" %%v in ('npm -v 2^>nul') do set "NPM_V=%%v"
echo [����] Node %NODE_V%   npm %NPM_V%
echo %NODE_V% | findstr /b /c:"v24." >nul || echo [����] Node %NODE_V% ������ engines ^>=24 ^<25������ nvm install %VT_NODE_WANT% �л�

rem ---------- 2. ���� ----------
if exist "node_modules\electron-vite" goto :DEPS_OK
echo [����] �״����У���ʼ��װ�������״λ����� Electron Լ 100MB��...
call :NPM npm install
if not "%RC%"=="0" goto :FAIL_INSTALL
echo [����] ��װ��ɡ�
:DEPS_OK

rem ---------- 3. �ַ� ----------
if /i "%MODE%"=="check"   goto :RUN_CHECK
if /i "%MODE%"=="dev"     goto :RUN_DEV
if /i "%MODE%"=="preview" goto :RUN_PREVIEW
if /i "%MODE%"=="build"   goto :RUN_BUILD
if /i "%MODE%"=="clean"   goto :RUN_CLEAN

echo [����] δ֪����: %MODE%
echo        ���ò���: dev [kill^|clean] / preview / build / check / clean
goto :FAIL

rem ==========================================================
:RUN_DEV
call :PORT_5173 %SUB%
if not "%RC%"=="0" goto :FAIL
if /i "%SUB%"=="clean" call :CLEAR_RENDERER_CACHE
echo.
echo [����] ����ģʽ���ر�Ӧ�ô��ڼ��˳���������̨�� Ctrl+C ��ǿ���жϡ�
echo [��ʾ] �����о�Ӧ�ô���δ�أ����ܳ��־� bundle ���浼�µ�ҳ���쳣��
echo [��ʾ] ҳ��հ׿���ִ�� ����.bat dev clean ����Ⱦ�㻺������ԡ�
echo.
call :NPM npm run dev
if not "%RC%"=="0" goto :FAIL_RUN
goto :END_OK

:RUN_PREVIEW
if exist "apps\desktop\out\main\index.js" goto :PREVIEW_OUT_OK
echo [����] δ�ҵ����������ִ�й���...
call :NPM npm run build
if not "%RC%"=="0" goto :FAIL_BUILD
:PREVIEW_OUT_OK
if exist "apps\agent-host\dist\agent-host.cjs" goto :PREVIEW_GO
echo [����] ȱ�� Agent Host ��ڣ���ʼ����...
call :NPM npm run build -w @vt/agent-host
if not "%RC%"=="0" goto :FAIL_BUILD
:PREVIEW_GO
echo.
echo [����] Ԥ���������
echo.
call :NPM npm start
if not "%RC%"=="0" goto :FAIL_RUN
goto :END_OK

:RUN_BUILD
echo.
echo [����] ����ͼ�� + ����������Ⱦ��...
echo.
call :NPM npm run build
if not "%RC%"=="0" goto :FAIL_BUILD
echo.
echo [����] Ԥ���������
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
echo [�Լ�] ����
if exist "node_modules\electron-vite"              (echo    - electron-vite: OK) else (echo    - electron-vite: ȱʧ)
if exist "node_modules\electron\dist\electron.exe" (echo    - electron ����ʱ: OK) else (echo    - electron ����ʱ: ȱʧ)
echo [�Լ�] ��������
if exist "apps\desktop\out\main\index.js"       (echo    - apps\desktop\out\main\index.js: OK) else (echo    - apps\desktop\out\main\index.js: ȱʧ)
if exist "apps\desktop\out\preload\index.js"    (echo    - apps\desktop\out\preload\index.js: OK) else (echo    - apps\desktop\out\preload\index.js: ȱʧ)
if exist "apps\desktop\out\renderer\index.html" (echo    - apps\desktop\out\renderer\index.html: OK) else (echo    - apps\desktop\out\renderer\index.html: ȱʧ)
if exist "apps\agent-host\dist\agent-host.cjs"  (echo    - agent-host ���: OK) else (echo    - agent-host ���: ȱʧ����ִ�� npm run build -w @vt/agent-host)
if exist "apps\agent-host\dist\agent-host.sha256" (echo    - agent-host ��ϣ: OK) else (echo    - agent-host ��ϣ: ȱʧ)
echo [�Լ�] �����˿�
set "P5173=����"
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":5173 .*LISTENING"') do set "P5173=��ռ�� PID %%p"
echo    - 127.0.0.1:5173: %P5173%
echo [�Լ�] ��Ⱦ�㻺��
if exist "%CD%\userData\Cache" echo    - ���� Cache����ҳ���쳣��ִ�� clean ����
if not exist "%CD%\userData\Cache" echo    - �� Cache
echo [�Լ�] Python ����ʱ
if defined VT_PYTHON_ROOT echo    - VT_PYTHON_ROOT: %VT_PYTHON_ROOT%
if not defined VT_PYTHON_ROOT echo    - VT_PYTHON_ROOT: δ���ã��ɳ��򰴱�ЯĿ¼�Զ�����
set "PY_VER=δ�� PATH ���ҵ�"
where python >nul 2>nul
if not errorlevel 1 for /f "delims=" %%v in ('python --version 2^>^&1') do set "PY_VER=%%v"
echo    - PATH �е� python: %PY_VER%���������գ�ʵ������ʱ�Գ���������Ϊ׼��
echo.
echo [���] �Լ����
echo [��־] %VT_LOG%
pause
exit /b 0

rem ==========================================================
rem  �ӹ��̣�dev �˿� 5173 ��ͻ����
rem  %1=kill ʱ�Զ�����ռ�ý��̣�������ʾ����ֹ������ strictPort ʧ��ֻʣ�մ��ڡ�
:PORT_5173
set "RC=0"
set "VT_PID="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":5173 .*LISTENING"') do set "VT_PID=%%p"
if not defined VT_PID goto :EOF
echo [�˿�] �����˿� 5173 �� PID %VT_PID% ռ�ã�ͨ����δ�رյľ�ʵ����
tasklist /fi "PID eq %VT_PID%" /fo table /nh
if /i "%~1"=="kill" (
  echo [�˿�] �� dev kill ������ʵ��...
  taskkill /PID %VT_PID% /T /F >nul 2>nul
  timeout /t 2 /nobreak >nul
  set "VT_PID="
  for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":5173 .*LISTENING"') do set "VT_PID=%%p"
  if defined VT_PID (
    echo [�˿�] 5173 �Ա�ռ�ã����ֶ����������ԡ�
    set "RC=1"
  )
)
if /i not "%~1"=="kill" (
  echo [��ʾ] ��ر�ռ�� 5173 �ľɴ��ں����ԣ���ִ�� ����.bat dev kill �Զ�������ʵ����
  set "RC=1"
)
goto :EOF

rem ==========================================================
rem  �ӹ��̣�����Ⱦ�㻺�棨ֻɾ Cache / Code Cache������ҵ�����ݣ�
rem  Ӧ�������оܾ�ɾ��������ռ���е��ļ�ɾ������
:CLEAR_RENDERER_CACHE
set "RC=0"
tasklist /fi "IMAGENAME eq electron.exe" /fo csv /nh | findstr /i "electron.exe" >nul
if not errorlevel 1 (
  echo [����] ��⵽Ӧ���������У�����ȫ�˳���ִ�� clean��
  set "RC=1"
  goto :EOF
)
set "UD=%CD%\userData"
if exist "%UD%\tmp" rmdir /s /q "%UD%\tmp"
if exist "%UD%\Cache" (
  rmdir /s /q "%UD%\Cache"
  echo [����] ��ɾ�� %UD%\Cache
)
if exist "%UD%\Code Cache" (
  rmdir /s /q "%UD%\Code Cache"
  echo [����] ��ɾ�� %UD%\Code Cache
)
echo [����] ��Ⱦ�㻺�洦����ɣ�����/��Ļ����δ�Ķ�����
goto :EOF

rem ==========================================================
rem  �ӹ��̣�ִ�� npm ��������д����־
rem  �ض��򱣳��ֽ�ԭ����npm �� UTF-8 ������������ҳת�����𻵡�
:NPM
echo.>>"%VT_LOG%"
echo [%DATE% %TIME%] ==== >>"%VT_LOG%"
call %* >>"%VT_LOG%" 2>&1
set "RC=%ERRORLEVEL%"
goto :EOF

rem ==========================================================
:NO_NODE
echo [����] δ��⵽ Node.js������Ŀ engines Ҫ�� Node 24���� .nvmrc�����Ƽ� nvm install 24.22.3��
echo        ���ص�ַ: https://nodejs.org/
goto :FAIL

:FAIL_INSTALL
echo.
echo [����] ������װʧ�ܡ��ɳ����л���������ԣ�
echo        npm config set registry https://registry.npmmirror.com
echo        set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
goto :FAIL

:FAIL_BUILD
echo.
echo [����] ����ʧ�ܣ���鿴�Ϸ� tsc / vite �ı�����Ϣ��
goto :FAIL

:FAIL_RUN
echo.
echo [����] Ӧ���쳣�˳����˳��� %RC%��
goto :FAIL

:FAIL
echo.
echo [��־] %VT_LOG%
pause
exit /b 1

:END_OK
echo.
echo [���] Ӧ���������˳���
exit /b 0
