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
Write-Host 'Verificando Whisper y preparando el modelo base (se descarga una sola vez)...'
& $vpy -c "from faster_whisper import WhisperModel; WhisperModel('base', device='cpu', compute_type='int8'); print('Voz local lista')"
if ($LASTEXITCODE -ne 0) { throw 'No se pudo preparar el modelo de Whisper.' }

Write-Host 'Instalando identificacion de voz local (huella de voz con ONNX Runtime)...'
& $vpy -m pip install --disable-pip-version-check --quiet onnxruntime
if ($LASTEXITCODE -ne 0) {
  Write-Host '[AVISO] No se pudo instalar onnxruntime; la huella de voz no estara disponible.'
} else {
  $speakerModel = Join-Path $appData 'Xarman\models\speaker\campplus_zh_en.onnx'
  $speakerUrl = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx'
  try {
    if (-not (Test-Path $speakerModel) -or (Get-Item $speakerModel).Length -lt 5000000) {
      New-Item -ItemType Directory -Force -Path (Split-Path $speakerModel) | Out-Null
      Write-Host 'Descargando modelo de identificacion de voz (27 MB)...'
      Invoke-WebRequest $speakerUrl -OutFile $speakerModel -UseBasicParsing -TimeoutSec 300
    }
    Write-Host 'Identificacion de voz lista (modelo CAM++ local).'
  } catch {
    Write-Host "[AVISO] No se pudo descargar el modelo de voz: $($_.Exception.Message). Se descargara al registrar tu voz en Ajustes."
  }
}

Write-Host 'Instalando voces neuronales (Microsoft Edge TTS + Piper)...'
& $vpy -m pip install --disable-pip-version-check --quiet edge-tts piper-tts
if ($LASTEXITCODE -eq 0) {
  $voiceDir = Join-Path $appData 'Xarman\voices\piper'
  New-Item -ItemType Directory -Force -Path $voiceDir | Out-Null
  $model = Join-Path $voiceDir 'es_MX-ald-medium.onnx'
  $config = Join-Path $voiceDir 'es_MX-ald-medium.onnx.json'
  $baseUrl = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/es/es_MX/ald/medium/es_MX-ald-medium'
  try {
    if (-not (Test-Path $model)) { Invoke-WebRequest "$baseUrl.onnx" -OutFile $model -UseBasicParsing -TimeoutSec 300 }
    if (-not (Test-Path $config)) { Invoke-WebRequest "$baseUrl.onnx.json" -OutFile $config -UseBasicParsing -TimeoutSec 60 }
    Write-Host 'Voz Piper instalada (es_MX-ald-medium, español latino masculino).'
  } catch {
    Write-Host "[AVISO] No se pudo descargar la voz Piper: $($_.Exception.Message). Se usara la voz de Windows."
  }
} else {
  Write-Host '[AVISO] No se pudo instalar Piper; se usara la voz de Windows.'
}

Write-Host "Dictado y voz local instalados en: $venvDir"
