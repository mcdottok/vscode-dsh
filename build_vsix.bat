@echo off
rem ===========================================================================
rem  Build the DSH Coding for Vscode extension and package a .vsix.
rem
rem  Usage: build_vsix.bat [--install] [--clean] [--dry-run] [--help]
rem
rem    (none)     build the webview, the extension bundle and the editor
rem               companion, then package artifacts\dsh-coding-for-vscode-*.vsix
rem    --install  run "pnpm install --frozen-lockfile" first (also runs
rem               automatically when node_modules is missing)
rem    --clean    remove apps\extension\dist and apps\extension\media first
rem    --dry-run  print the commands without running them
rem    --help     show this help
rem
rem  Requirements: Node.js 22.19+ and pnpm 11 (either on PATH or installed in
rem  %LOCALAPPDATA%\pnpm). The packaged .vsix is written to artifacts\.
rem ===========================================================================
setlocal EnableExtensions EnableDelayedExpansion
pushd "%~dp0" || exit /b 1

set "DO_INSTALL=0"
set "DO_CLEAN=0"
set "DRY_RUN=0"

:parse
if "%~1"=="" goto parsed
if /i "%~1"=="--help" goto usage
if /i "%~1"=="-h" goto usage
if /i "%~1"=="/?" goto usage
if /i "%~1"=="--install" (set "DO_INSTALL=1" & shift & goto parse)
if /i "%~1"=="--clean" (set "DO_CLEAN=1" & shift & goto parse)
if /i "%~1"=="--dry-run" (set "DRY_RUN=1" & shift & goto parse)
echo [build_vsix] unknown option: %~1
echo.
goto usage_fail

:parsed
rem --- Node.js ---------------------------------------------------------------
set "NODE_VERSION="
for /f "delims=" %%v in ('node -p "process.versions.node" 2^>nul') do set "NODE_VERSION=%%v"
if not defined NODE_VERSION (
  echo [build_vsix] Node.js was not found on PATH. Install Node.js 22.19 or newer.
  goto fail
)
for /f "tokens=1 delims=." %%m in ("!NODE_VERSION!") do set "NODE_MAJOR=%%m"
if !NODE_MAJOR! LSS 22 (
  echo [build_vsix] Node.js !NODE_VERSION! is too old; this workspace needs 22.19 or newer.
  goto fail
)
echo [build_vsix] Node.js !NODE_VERSION!

rem --- pnpm -----------------------------------------------------------------
rem The root and extension package.json scripts call a bare "pnpm" again, and cmd
rem resolves those by PATH, so the directory that holds pnpm must end up on PATH.
set "PNPM="
set "PNPM_DIR="
for /f "delims=" %%p in ('where pnpm.cmd 2^>nul') do if not defined PNPM set "PNPM=%%p"
if defined PNPM for %%p in ("!PNPM!") do set "PNPM_DIR=%%~dpp"
if not defined PNPM (
  if exist "%LOCALAPPDATA%\pnpm\bin\pnpm.cmd" (
    set "PNPM=%LOCALAPPDATA%\pnpm\bin\pnpm.cmd"
    set "PNPM_DIR=%LOCALAPPDATA%\pnpm\bin"
  ) else if exist "%LOCALAPPDATA%\pnpm\pnpm.cmd" (
    set "PNPM=%LOCALAPPDATA%\pnpm\pnpm.cmd"
    set "PNPM_DIR=%LOCALAPPDATA%\pnpm"
  ) else if exist "%APPDATA%\npm\pnpm.cmd" (
    set "PNPM=%APPDATA%\npm\pnpm.cmd"
    set "PNPM_DIR=%APPDATA%\npm"
  ) else (
    echo [build_vsix] pnpm was not found on PATH or in %LOCALAPPDATA%\pnpm.
    echo [build_vsix] Install it with: corepack enable ^&^& corepack prepare pnpm@11 --activate
    goto fail
  )
)
if defined PNPM_DIR set "PATH=!PNPM_DIR!;!PATH!"
if "!DRY_RUN!"=="0" (
  call "!PNPM!" --version >nul 2>nul
  if errorlevel 1 (
    echo [build_vsix] pnpm is not runnable: !PNPM!
    goto fail
  )
)
echo [build_vsix] pnpm: !PNPM!
if defined PNPM_DIR echo [build_vsix] added to PATH: !PNPM_DIR!

rem --- dependencies ---------------------------------------------------------
if not exist "node_modules" set "DO_INSTALL=1"
if "!DO_INSTALL!"=="1" (
  call :run "!PNPM!" install --frozen-lockfile
  if errorlevel 1 goto fail
)

rem --- stale output ---------------------------------------------------------
if "!DO_CLEAN!"=="1" (
  if exist "apps\extension\dist" (
    echo [build_vsix] removing apps\extension\dist
    if "!DRY_RUN!"=="0" rmdir /s /q "apps\extension\dist"
  )
  if exist "apps\extension\media" (
    echo [build_vsix] removing apps\extension\media
    if "!DRY_RUN!"=="0" rmdir /s /q "apps\extension\media"
  )
)

rem --- build and package ----------------------------------------------------
rem "package:vsix" runs "pnpm build" first: the editor companion bundle, the
rem webview bundle, the extension bundle, then vsce package into artifacts\.
call :run "!PNPM!" package:vsix
if errorlevel 1 goto fail

if "!DRY_RUN!"=="1" (
  echo.
  echo [build_vsix] dry run: nothing was built or packaged.
  popd
  exit /b 0
)
set "VSIX="
for /f "delims=" %%f in ('dir /b /o-d "artifacts\*.vsix" 2^>nul') do if not defined VSIX set "VSIX=%CD%\artifacts\%%~nxf"
if defined VSIX (
  echo.
  echo [build_vsix] packaged: !VSIX!
) else (
  echo.
  echo [build_vsix] package step reported success but no .vsix was found in artifacts\.
  goto fail
)
popd
if /i not "!cmdcmdline:/c=!"=="!cmdcmdline!" pause
exit /b 0

:run
echo ^> %*
if "!DRY_RUN!"=="1" exit /b 0
call %*
exit /b %errorlevel%

:usage
echo Build the DSH Coding for Vscode extension and package a .vsix.
echo.
echo   build_vsix.bat [--install] [--clean] [--dry-run] [--help]
echo.
echo   (none)     build everything and write artifacts\dsh-coding-for-vscode-*.vsix
echo   --install  run "pnpm install --frozen-lockfile" first
echo   --clean    remove apps\extension\dist and apps\extension\media first
echo   --dry-run  print the commands without running them
echo   --help     show this help
popd
exit /b 0

:usage_fail
call :usage
popd
exit /b 2

:fail
echo [build_vsix] build failed.
popd
if /i not "!cmdcmdline:/c=!"=="!cmdcmdline!" pause
exit /b 1
