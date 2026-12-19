@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ============================================
echo   XARMAN - Instalacion inicial (una sola vez)
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js no esta instalado o no esta en el PATH.
  echo Instala Node.js 20 o superior desde https://nodejs.org y vuelve a ejecutar este archivo.
  pause
  exit /b 1
)

for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set NODE_MAJOR=%%v
if %NODE_MAJOR% LSS 20 (
  echo [ERROR] Se necesita Node.js 20 o superior. Version actual: %NODE_MAJOR%.
  pause
  exit /b 1
)

echo [1/4] Instalando dependencias...
call npm install --no-fund --no-audit
if errorlevel 1 (
  echo [ERROR] Fallo npm install.
  pause
  exit /b 1
)

echo [2/4] Compilando interfaz y servidor...
call npm run build
if errorlevel 1 (
  echo [ERROR] Fallo la compilacion.
  pause
  exit /b 1
)

echo [3/4] Creando acceso directo XARMAN en el escritorio...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\crear-acceso-directo.ps1"
if errorlevel 1 (
  echo [AVISO] No se pudo crear el acceso directo automaticamente.
  pause
  exit /b 1
)

echo [4/4] Instalando dictado local (Whisper, sin claves)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\instalar-voz-local.ps1"

echo.
echo Listo. Haz doble clic en el icono XARMAN de tu escritorio.
echo La primera vez que uses la voz, acepta el permiso de microfono de Edge/Windows.
echo.
pause
