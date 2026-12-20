@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js was not found in PATH.
  echo Please install Node.js 22.13 or later.
  pause
  exit /b 1
)

where npm >nul 2>&1
if errorlevel 1 (
  echo [ERROR] npm was not found in PATH.
  pause
  exit /b 1
)

if not exist ".env" copy /Y ".env.example" ".env" >nul

if not exist "node_modules\sharp" (
  echo Installing dependencies...
  call npm ci
  if errorlevel 1 (
    echo [ERROR] Dependency installation failed.
    pause
    exit /b 1
  )
)

set "PREFERRED_PORT=3070"
for /f "tokens=2 delims==" %%P in ('findstr /b /c:"PORT=" ".env"') do set "PREFERRED_PORT=%%P"
set "APP_PORT="
for /f %%P in ('powershell.exe -NoProfile -Command "$port=[int]$env:PREFERRED_PORT; while($port -le ([int]$env:PREFERRED_PORT + 39) -and (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)){ $port++ }; if($port -gt ([int]$env:PREFERRED_PORT + 39)){ exit 1 }; $port"') do set "APP_PORT=%%P"

if not defined APP_PORT (
  echo [ERROR] No free port was found in the configured range.
  pause
  exit /b 1
)

set "PORT=%APP_PORT%"
echo Starting Ink Companion at http://localhost:%APP_PORT% ...
echo Keep this window open while using the application.
echo.
start "" powershell.exe -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://localhost:%APP_PORT%'"
call npm start
set "APP_EXIT=%ERRORLEVEL%"

echo.
if not "%APP_EXIT%"=="0" echo [ERROR] The application exited with code %APP_EXIT%.
pause
exit /b %APP_EXIT%
