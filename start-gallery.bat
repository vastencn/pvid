@echo off
setlocal
pushd "%~dp0"
where npm.cmd >nul 2>&1
if errorlevel 1 (
  echo Node.js with npm is required to start the gallery.
  pause
  exit /b 1
)
if not exist "node_modules\.bin\vite.cmd" goto install
if not exist "node_modules\@ffmpeg-installer\ffmpeg\package.json" goto install
:start
call npm start
if errorlevel 1 goto failed
popd
exit /b 0

:install
call npm ci
if errorlevel 1 goto failed
goto start

:failed
echo.
echo The gallery could not start. See the error above.
pause
popd
exit /b 1
