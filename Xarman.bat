@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist "dist\index.html" (
  echo Compilando Xarman por primera vez...
  call npm run build
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

if not exist "server-dist\index.cjs" (
  call npm run build:server
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

echo Iniciando Xarman... (cierra esta ventana o pulsa Ctrl+C para detenerlo)
node server-dist\index.cjs
