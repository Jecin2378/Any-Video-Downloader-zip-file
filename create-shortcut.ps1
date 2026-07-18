$WshShell = New-Object -ComObject WScript.Shell
$DesktopPath = [System.Environment]::GetFolderPath('Desktop')
$ShortcutPath = Join-Path $DesktopPath "Yoinks.lnk"

# Path to the downloaded electron binary
$AppPath = "c:\Users\91975\.yoinks"
$ElectronExe = Join-Path $AppPath "node_modules\electron\dist\electron.exe"

if (-Not (Test-Path $ElectronExe)) {
    Write-Error "Electron executable not found. Please run 'npm install' first."
    Exit 1
}

$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = $ElectronExe
$Shortcut.Arguments = $AppPath
$Shortcut.WorkingDirectory = $AppPath
$Shortcut.Description = "Yoinks - Desktop Video and Audio Downloader"
$Shortcut.Save()

Write-Host "Success: Desktop shortcut created at $ShortcutPath"
