param([Parameter(Mandatory)][string]$Exe)
$ErrorActionPreference = 'Stop'
$file = Get-Item -LiteralPath $Exe
if ($file.PSIsContainer -or $file.Extension -ne '.exe') {
    throw 'Provide the path to plastictreed.exe.'
}
$path = $file.FullName
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute $path -Argument '--background' -WorkingDirectory $file.DirectoryName
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 10 -RestartInterval (New-TimeSpan -Minutes 1) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName PlasticTree -Action $action -Trigger $trigger `
    -Principal $principal -Settings $settings -Force
Start-ScheduledTask -TaskName PlasticTree
