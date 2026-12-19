# Instala el dictado local sin claves (faster-whisper) en %APPDATA%\Xarman\voice-venv.
# Lo usa XARMAN cuando no hay una clave de OpenAI configurada.
$ErrorActionPreference = 'Stop'

$appData = if ($env:APPDATA) { $env:APPDATA } else { Join-Path $env:USERPROFILE 'AppData\Roaming' }
$venvDir = Join-Path $appData 'Xarman\voice-venv'
$vpy = Join-Path $venvDir 'Scripts\python.exe'

function Find-Python {
  $candidates = @()
  $patterns = @(
    (Join-Path $env:LOCALAPPDATA 'Python\pythoncore-*-64\python.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python3*\python.exe'),
    (Join-Path $env:APPDATA 'uv\python\cpython-3*-windows-x86_64-none\python.exe')
  )
  foreach ($pattern in $patterns) {
    $candidates += Get-ChildItem $pattern -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }
  }
  $cmd = Get-Command python -ErrorAction SilentlyContinue
  if ($cmd) { $candidates += $cmd.Source }
  $cmdPy = Get-Command py -ErrorAction SilentlyContinue
  if ($cmdPy) { $candidates += $cmdPy.Source }

  foreach ($candidate in ($candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique)) {
    try {
      $major = & $candidate -c "import sys; print(sys.version_info[0])" 2>$null
      if ("$major".Trim() -eq '3') { return $candidate }
    } catch {
      # el candidato no es un Python valido (p. ej. alias de Microsoft Store)
    }
  }
  return $null
}

if (-not (Test-Path $vpy)) {
  $python = Find-Python
  if (-not $python) {
    Write-Host '[AVISO] No se encontro Python 3 en este equipo.'
    Write-Host '        El dictado local (Whisper) no estara disponible; el resto de XARMAN si funciona.'
    exit 0
  }
  Write-Host "Usando Python: $python"
  New-Item -ItemType Directory -Force -Path (Split-Path $venvDir) | Out-Null
  & $python -m venv $venvDir
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo crear el entorno virtual de voz.' }
}

Write-Host 'Instalando faster-whisper (puede tardar unos minutos la primera vez)...'
& $vpy -m pip install --disable-pip-version-check --quiet faster-whisper
if ($LASTEXITCODE -ne 0) { throw 'No se pudo instalar faster-whisper.' }

$env:HF_HUB_DISABLE_SYMLINKS_WARNING = '1'
$env:HF_HUB_DISABLE_TELEMETRY = '1'
Write-Host 'Verificando Whisper y preparando el modelo small (se descarga una sola vez)...'
& $vpy -c "from faster_whisper import WhisperModel; WhisperModel('small', device='cpu', compute_type='int8'); print('Voz local lista')"
if ($LASTEXITCODE -ne 0) { throw 'No se pudo preparar el modelo de Whisper.' }

Write-Host "Dictado local instalado en: $venvDir"
