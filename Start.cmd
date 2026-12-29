@echo off
setlocal
cd /d "%~dp0"
if exist "dist\Release\Contrast Studio\Contrast Studio.exe" (
  start "" "dist\Release\Contrast Studio\Contrast Studio.exe"
  exit /b
)
if exist "dist\Labs\Contrast Studio\Contrast Studio.exe" (
  start "" "dist\Labs\Contrast Studio\Contrast Studio.exe"
  exit /b
)
if exist "dist\Contrast Studio\Contrast Studio.exe" (
  start "" "dist\Contrast Studio\Contrast Studio.exe"
  exit /b
)
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" -B application.py serve --open
) else (
  python -B application.py serve --open
)
if errorlevel 1 pause
