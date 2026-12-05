param([string]$Code = "", [string]$Name = "")
$ErrorActionPreference = "Stop"
$Hub = "__HUB__"
if (-not ($Hub.StartsWith("http://") -or $Hub.StartsWith("https://"))) { Write-Host "The brain's address is missing. Copy the whole command from the setup page again."; exit 2 }
if ($Code -and $Code -notmatch '^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}(-[A-Za-z0-9]{2})?$' -and -not $Name) { $Name = $Code; $Code = "" }
if (-not $Code) { Write-Host "Usage: join.ps1 <code> [name]   (the code is on the setup page)"; exit 2 }
$py = $null
function Rest($a) { if ($a.Count -gt 1) { $a[1..($a.Count - 1)] } else { @() } }
foreach ($c in @(@("py", "-3"), @("python"), @("python3"))) {
  try { & $c[0] @(Rest $c) --version *> $null; if ($LASTEXITCODE -eq 0) { $py = $c; break } } catch {}
}
if (-not $py) { Write-Host "Python 3 is missing. Install it from https://www.python.org/downloads/ (tick 'Add to PATH') and run the command again."; exit 1 }
$D = Join-Path $env:USERPROFILE ".cc-brain"; New-Item -ItemType Directory -Force -Path $D | Out-Null
Invoke-WebRequest -UseBasicParsing "$Hub/device/collector.py" -OutFile (Join-Path $D "collector.py")
Invoke-WebRequest -UseBasicParsing "$Hub/device/device_agent.py" -OutFile (Join-Path $D "device_agent.py")
$agent = Join-Path $D "device_agent.py"
$args2 = @("join", $Hub); if ($Code) { $args2 += @($Code) }; if ($Name) { $args2 += @("--name", $Name) }
$pyArgs = @(Rest $py)
& $py[0] @pyArgs $agent @args2
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if (-not $env:CC_DEVICE_NO_SCHEDULE) {
  $exe = (Get-Command $py[0]).Source
  $argline = (($pyArgs + @("`"$agent`"", "push")) -join " ").Trim()
  try {
    $real = (& $py[0] @pyArgs -c "import sys;print(sys.executable)").Trim()
    $w = Join-Path (Split-Path $real) "pythonw.exe"
    if (Test-Path $w) { $exe = $w; $argline = "`"$agent`" push" }
  } catch {}
  $action = New-ScheduledTaskAction -Execute $exe -Argument $argline
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
  Register-ScheduledTask -TaskName "ClaudePanelDeviceAgent" -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  Write-Host "Sessions are sent every 5 minutes (scheduled task ClaudePanelDeviceAgent)."
}
& $py[0] @pyArgs $agent push
