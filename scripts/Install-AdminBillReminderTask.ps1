# Installs a daily 6:30 PM Windows Scheduled Task for the Admin Bill Due Reminder email.
# Run in PowerShell from the project root: .\scripts\Install-AdminBillReminderTask.ps1

$ErrorActionPreference = 'Stop'
$ProjectDir = Split-Path -Parent $PSScriptRoot
$NodeExe = (Get-Command node -ErrorAction Stop).Source
$ScriptPath = Join-Path $ProjectDir 'scripts\send-admin-bill-reminder.mjs'
$TaskName = 'BudgetNotifications_Daily_630PM_BillReminder'

$Action = New-ScheduledTaskAction -Execute $NodeExe -Argument "`"$ScriptPath`"" -WorkingDirectory $ProjectDir
$Trigger = New-ScheduledTaskTrigger -Daily -At 6:30PM
$Settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -Description 'Daily 6:30 PM Admin bill due reminder email for unpaid bills with balance > $0' -Force | Out-Null

Write-Host "Registered Windows Scheduled Task '$TaskName' for 6:30 PM daily."
Write-Host "Make sure SMTP_USER and SMTP_PASS (Gmail App Password) are set in '$ProjectDir\.env.local'."
