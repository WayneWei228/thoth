param(
  [Parameter(Mandatory)] [string] $Root,
  [Parameter(Mandatory)] [string] $Bundle,
  [Parameter(Mandatory)] [string] $Status,
  [Parameter(Mandatory)] [string] $Id,
  [Parameter(Mandatory)] [string] $Commit,
  [Parameter(Mandatory)] [string] $Time,
  [Parameter(Mandatory)] [string] $Task,
  [Parameter(Mandatory)] [string] $Node,
  [Parameter(Mandatory)] [string] $ServerPid,
  [switch] $Outside
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($Task -eq 'none') { $Task = '' }
$New = "$Root.thoth-new"
$Old = "$Root.thoth-old"
$Lock = "$Root.thoth-lock"
$StateDir = Split-Path -Parent $Status
$Log = Join-Path $StateDir 'update.log'
$Sys32 = Join-Path $env:SystemRoot 'System32'
$Tar = Join-Path $Sys32 'tar.exe'
$Robocopy = Join-Path $Sys32 'robocopy.exe'
$Schtasks = Join-Path $Sys32 'schtasks.exe'
$Utf8 = New-Object System.Text.UTF8Encoding $false

function Log([string] $text) {
  $line = '{0} self-update {1}: {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Id, $text
  $bytes = $Utf8.GetBytes("$line`r`n")
  $f = [IO.File]::Open($Log, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::ReadWrite)
  try { $f.Write($bytes, 0, $bytes.Length) } finally { $f.Close() }
}
function Set-Status([string] $state, [string] $err = '') {
  $e = ($err -replace '["\\]', '' -replace '[\r\n\t]', ' ')
  if ($e.Length -gt 300) { $e = $e.Substring(0, 300) }
  $json = '{"id":"' + $Id + '","state":"' + $state + '","error":"' + $e + '","commit":"' + $Commit + '"}'
  [IO.File]::WriteAllText("$Status.tmp", "$json`n", $Utf8)
  Move-Item -LiteralPath "$Status.tmp" -Destination $Status -Force
}
function Remove-Dir([string] $dir) {
  if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue }
}
function Fail([string] $why) {
  Log "failed: $why"
  Set-Status 'failed' $why
  Remove-Dir $New
  Remove-Item -LiteralPath $Bundle -Force -ErrorAction SilentlyContinue
  if ($script:haveLock) { Remove-Dir $Lock }
  exit 1
}
function Stop-Server {
  $p = Get-CimInstance Win32_Process -Filter "ProcessId = $([int]$ServerPid)" -ErrorAction SilentlyContinue
  if (-not ($p -and $p.CommandLine -match 'server\.ts')) { return }
  Stop-Process -Id ([int]$ServerPid) -Force -ErrorAction SilentlyContinue
  for ($i = 0; $i -lt 50 -and (Get-Process -Id ([int]$ServerPid) -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 100 }
}
function Invoke-Native([string] $exe, [string[]] $argv) {
  $ErrorActionPreference = 'Continue'
  $text = & $exe @argv 2>&1 | Out-String
  return @{ code = $LASTEXITCODE; out = $text.Trim() }
}
function Mirror([string] $from, [string] $to, [string[]] $more = @()) {
  return (Invoke-Native $Robocopy (@($from, $to, '/MIR', '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP') + $more)).code -lt 8
}

if (-not $Outside) {
  $me = (Get-Process -Id $PID).Path
  $quote = { param($a) '"' + ($a -replace '"', '\"') + '"' }
  $argv = @('-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath,
    $Root, $Bundle, $Status, $Id, $Commit, $Time, $(if ($Task) { $Task } else { 'none' }), $Node, $ServerPid, '-Outside')
  $argLine = ($argv | ForEach-Object { if ($_ -match '^-[A-Za-z]+$') { $_ } else { & $quote $_ } }) -join ' '
  try {
    if ($Task -ne '') {
      $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
      $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
        CommandLine = "$(& $quote $me) $argLine"; CurrentDirectory = (Split-Path -Parent $Root); ProcessStartupInformation = $startup
      }
      if ($r.ReturnValue -ne 0) { throw "WMI answered $($r.ReturnValue)" }
      Log "continues outside the task $Task (pid $($r.ProcessId))"
    } else {
      $p = Start-Process -FilePath $me -ArgumentList $argLine -WorkingDirectory (Split-Path -Parent $Root) -WindowStyle Hidden -PassThru
      Log "continues in its own process (pid $($p.Id))"
    }
  } catch { Fail "the update script could not start its own process: $($_.Exception.Message)" }
  exit 0
}

$placed = $false
$haveLock = $false
try {
  $from = ''
  try { $from = (Get-Content -LiteralPath (Join-Path $Root 'BUILD') -Raw -ErrorAction Stop).Trim() } catch { $from = '' }
  if ($from.Length -gt 12) { $from = $from.Substring(0, 12) }
  Log ("from {0} to {1} in {2} (task: {3})" -f $from, $Commit.Substring(0, 12), $Root, $(if ($Task) { $Task } else { 'none' }))
  Set-Status 'installing'
  if (Test-Path -LiteralPath (Join-Path $Root '.git')) { Fail 'this copy is a git checkout' }
  try { New-Item -ItemType Directory -Path $Lock -ErrorAction Stop | Out-Null }
  catch {
    $holder = ''
    try { $holder = (Get-Content -LiteralPath (Join-Path $Lock 'pid') -Raw).Trim() } catch { }
    if ($holder -match '^\d+$' -and (Get-Process -Id ([int]$holder) -ErrorAction SilentlyContinue)) {
      Log "another update runs (pid $holder)"; Set-Status 'failed' 'another update runs'
      Remove-Item -LiteralPath $Bundle -Force -ErrorAction SilentlyContinue; exit 1
    }
    Log "an old lock (pid $(if ($holder) { $holder } else { 'none' }) is gone): taken over"
    Remove-Dir $Lock
    New-Item -ItemType Directory -Path $Lock | Out-Null
  }
  $script:haveLock = $true
  [IO.File]::WriteAllText((Join-Path $Lock 'pid'), "$PID", $Utf8)

  Remove-Dir $New
  New-Item -ItemType Directory -Path $New | Out-Null
  if ((Invoke-Native $Tar @('-xzf', $Bundle, '-C', $New, '--strip-components', '1')).code -ne 0) { Fail 'the bundle did not unpack' }
  Remove-Item -LiteralPath $Bundle -Force
  foreach ($f in 'server.ts', 'scripts\self-update.ps1') {
    if (-not (Test-Path -LiteralPath (Join-Path $New $f))) { Fail 'the bundle is not a Thoth copy' }
  }
  [IO.File]::WriteAllText((Join-Path $New 'BUILD'), "$Commit $Time`n", $Utf8)

  if (Test-Path -LiteralPath (Join-Path $Root 'node_modules')) {
    $r = Invoke-Native $Robocopy @((Join-Path $Root 'node_modules'), (Join-Path $New 'node_modules'), '/E', '/MT:16', '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP')
    if ($r.code -ge 8) { Fail 'cannot copy node_modules' }
  }
  $nodeDir = Split-Path -Parent $Node
  $env:Path = "$nodeDir;$env:Path"
  $same = (Test-Path -LiteralPath (Join-Path $New 'node_modules')) -and
    ((Invoke-Native $Node @((Join-Path $New 'scripts\prod-lock.ts'), (Join-Path $Root 'package-lock.json'), (Join-Path $New 'package-lock.json'))).code -eq 0)
  if ($same) {
    Log 'new copy unpacked; the production packages did not change: no npm install'
  } else {
    Log 'new copy unpacked; npm install'
    $npm = Join-Path $nodeDir 'npm.cmd'
    if (-not (Test-Path -LiteralPath $npm)) { $npm = 'npm.cmd' }
    Push-Location -LiteralPath $New
    $r = Invoke-Native $npm @('install', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error')
    Pop-Location
    if ($r.code -ne 0) {
      Log $r.out
      Fail 'npm install failed: nothing was changed'
    }
    Invoke-Native $Node @((Join-Path $New 'scripts\prune-modules.ts'), $New) | Out-Null
  }

  Remove-Dir $Old
  if (Test-Path -LiteralPath $Old) { Fail "cannot remove the old $Old" }
  New-Item -ItemType Directory -Path $Old | Out-Null
  if (-not (Mirror $Root $Old @('/MT:16'))) { Fail "cannot save the old copy in $Old" }

  if (-not (Mirror $New $Root)) {
    $back = Mirror $Old $Root
    Fail $(if ($back) { 'cannot copy the new files into place (a file is in use?): the old copy is back' } else { "cannot copy the new files into place, and the old copy did not go back: it is in $Old" })
  }
  Remove-Dir $New
  $placed = $true
  Log 'new copy in place'

  Set-Status 'restarting'
  if ($Task -ne '') {
    $brain = $Task -replace '^ThothServer', 'ThothBrain'
    if ((Invoke-Native $Schtasks @('/query', '/tn', $brain)).code -eq 0) {
      Log "restarting the task $brain"
      Invoke-Native $Schtasks @('/end', '/tn', $brain) | Out-Null
      if ((Invoke-Native $Schtasks @('/run', '/tn', $brain)).code -ne 0) { Log 'the brain task did not start' }
    }
    Log "restarting the task $Task"
    Invoke-Native $Schtasks @('/end', '/tn', $Task) | Out-Null
    Stop-Server
    $r = Invoke-Native $Schtasks @('/run', '/tn', $Task)
    if ($r.code -ne 0) { Fail "schtasks could not start $Task ($($r.out)): the new copy is installed and starts at the next logon" }
  } else {
    Log "restarting the server (pid $ServerPid)"
    Stop-Server
    $serverLog = Join-Path $StateDir 'server.log'
    $cmd = Join-Path $Sys32 'cmd.exe'
    Start-Process -FilePath $cmd -ArgumentList '/d', '/c', ('""{0}" "{1}" >>"{2}" 2>&1"' -f $Node, (Join-Path $Root 'server.ts'), $serverLog) `
      -WorkingDirectory $Root -WindowStyle Hidden
  }
  Log 'done; the new server confirms the commit'
  Remove-Dir $Lock
} catch {
  $why = $_.Exception.Message
  Fail $(if ($placed) { "the new copy is installed, but the restart failed: $why" } else { "the update stopped: $why (nothing was changed)" })
}
