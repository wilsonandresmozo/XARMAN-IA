param(
  [switch]$AutoInicio
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$vbs = Join-Path $root 'Xarman.vbs'
$icon = Join-Path $root 'assets\xarman.ico'

if (-not (Test-Path $vbs)) {
  throw "No se encontro Xarman.vbs en $root"
}

$wsh = New-Object -ComObject WScript.Shell

function New-XarmanShortcut {
  param([string]$Folder, [string]$FileName)
  $shortcut = $wsh.CreateShortcut((Join-Path $Folder $FileName))
  $shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
  $shortcut.Arguments = "`"$vbs`""
  $shortcut.WorkingDirectory = $root
  $shortcut.Description = 'Xarman - Asistente personal con IA'
  if (Test-Path $icon) {
    $shortcut.IconLocation = "$icon,0"
  }
  $shortcut.Save()
}

$desktop = [Environment]::GetFolderPath('Desktop')
New-XarmanShortcut -Folder $desktop -FileName 'XARMAN.lnk'
Write-Host "Acceso directo creado en: $desktop\XARMAN.lnk"

if ($AutoInicio) {
  $startup = [Environment]::GetFolderPath('Startup')
  New-XarmanShortcut -Folder $startup -FileName 'XARMAN.lnk'
  Write-Host "Inicio automatico activado en: $startup\XARMAN.lnk"
} else {
  Write-Host "Consejo: ejecuta este script con -AutoInicio para que Xarman arranque con Windows."
}
