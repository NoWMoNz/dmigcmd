@echo off
powershell -NoProfile -STA -ExecutionPolicy Bypass -Command "iex (((Get-Content -LiteralPath '%~f0' -Raw) -split ':PSSTART\r?\n')[-1])"
pause
exit /b
:PSSTART
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Namespace Ig -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h);
'@
$shell = New-Object -ComObject WScript.Shell
$me = [Ig.Win]::GetForegroundWindow()

Write-Host 'Open the IG chat and click the message box once before you start.'
while ($true) {
    $m = Read-Host 'Message (empty = exit)'
    if (-not $m) { break }

    $ig = Get-Process | Where-Object { $_.MainWindowTitle -like '*Instagram*' } | Select-Object -First 1
    if (-not $ig) { Write-Host 'Instagram window not found. Make the IG tab the active tab.'; continue }

    if (-not $shell.AppActivate($ig.MainWindowTitle)) { Write-Host 'Could not switch to Instagram. Not sent.'; continue }
    Start-Sleep -Milliseconds 500
    if ([Ig.Win]::GetForegroundWindow() -ne $ig.MainWindowHandle) { [void][Ig.Win]::SetForegroundWindow($me); Write-Host 'Could not switch to Instagram. Not sent.'; continue }

    Set-Clipboard -Value $m
    [System.Windows.Forms.SendKeys]::SendWait('^v')
    Start-Sleep -Milliseconds 300
    [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
    Start-Sleep -Milliseconds 300
    [void][Ig.Win]::SetForegroundWindow($me)
}
