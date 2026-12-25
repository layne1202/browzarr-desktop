Option Explicit
Dim shell, cmd, i, arg
Set shell = CreateObject("WScript.Shell")
cmd = """E:\Software\NodeJS\node.exe"" ""E:\Software\Browzarr\open-local.mjs"""
For i = 0 To WScript.Arguments.Count - 1
  arg = Replace(WScript.Arguments(i), """", """""")
  cmd = cmd & " """ & arg & """"
Next
shell.Run cmd, 0, False
