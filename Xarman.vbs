' Xarman - Lanzador de un solo clic (sin ventana de consola).
Option Explicit
Dim shell, fso, root, entry, cmd
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(WScript.ScriptFullName)
entry = root & "\server-dist\index.cjs"
If Not fso.FileExists(entry) Then
  MsgBox "Xarman no esta compilado todavia." & vbCrLf & vbCrLf & "Ejecuta primero Instalar.bat (solo hace falta una vez).", vbExclamation, "Xarman"
  WScript.Quit 1
End If
cmd = "node """ & entry & """"
shell.Run cmd, 0, False
