param([switch]$Uninstall, [string]$Join = "", [string]$Hub = "", [string]$Name = "")

$BundleBase = "@BUNDLE_BASE@"
if ($env:THOTH_BUNDLE_BASE) { $BundleBase = $env:THOTH_BUNDLE_BASE }
$BundleFile = 'thoth-win32-x64.tar.gz'
$Share = Join-Path $env:USERPROFILE ".local\share\claude-panel"
$App = Join-Path $Share "app"
$NodeDir = Join-Path $Share "node"
$PythonDir = Join-Path $Share "python"
$BundleJson = Join-Path $Share "bundle.json"
$BinDir = Join-Path $env:USERPROFILE ".local\bin"
$Port = if ($env:CC_PANEL_PORT) { $env:CC_PANEL_PORT } else { "7878" }
$BrainPort = if ($env:CC_BRAIN_PORT) { $env:CC_BRAIN_PORT } else { "7879" }
$Url = "http://127.0.0.1:$Port"
$StartMenu = Join-Path ([Environment]::GetFolderPath("Programs")) "Thoth.lnk"
$StartMenuUrl = Join-Path ([Environment]::GetFolderPath("Programs")) "Thoth.url"
$MinBuild = 17763

function Step($t) { Write-Host ""; Write-Host "== $t" }
function Say($t) { Write-Host $t }
function Stop-Install($t) { Write-Host ""; Write-Host "Install stopped: $t"; throw "thoth-install-stopped" }

function Invoke-Quiet($exe, [string[]]$a) {
  $old = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { & $exe @a 2>&1 | Out-Null } catch {} finally { $ErrorActionPreference = $old }
}

function Test-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  return (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-Node($exe) {
  if (-not $exe -or -not (Test-Path $exe)) { return $false }
  $old = $ErrorActionPreference; $ErrorActionPreference = "Continue"
  try { $v = & $exe -p "process.versions.node" 2>$null } catch { $v = $null } finally { $ErrorActionPreference = $old }
  if ($LASTEXITCODE -ne 0 -or -not $v) { return $false }
  $p = $v.Trim().Split(".")
  return ([int]$p[0] -gt 22) -or ([int]$p[0] -eq 22 -and [int]$p[1] -ge 18)
}

function Update-PathHere {
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "User") + ";" + [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + $env:Path
}

function Get-File($from, $to) {
  $ProgressPreference = "SilentlyContinue"
  Invoke-WebRequest -UseBasicParsing -Uri $from -OutFile $to
}

function Find-GitBash {
  $c = @()
  if ($env:CLAUDE_CODE_GIT_BASH_PATH) { $c += $env:CLAUDE_CODE_GIT_BASH_PATH }
  foreach ($r in @($env:ProgramFiles, $env:ProgramW6432, ${env:ProgramFiles(x86)})) { if ($r) { $c += (Join-Path $r "Git\bin\bash.exe") } }
  if ($env:LOCALAPPDATA) { $c += (Join-Path $env:LOCALAPPDATA "Programs\Git\bin\bash.exe") }
  $git = Get-Command git.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($git) { $c += (Join-Path (Split-Path (Split-Path $git.Source)) "bin\bash.exe") }
  foreach ($f in $c) { if (Test-Path $f) { return $f } }
  return $null
}

function Test-Signed($file) {
  return (Get-AuthenticodeSignature $file).Status -eq "Valid"
}

function Install-GitDirect {
  Say "Downloading the Git for Windows installer (github.com/git-for-windows)..."
  $rel = Invoke-RestMethod -UseBasicParsing "https://api.github.com/repos/git-for-windows/git/releases/latest"
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "64-bit" }
  $asset = $rel.assets | Where-Object { $_.name -match "^Git-[0-9.]+-$arch\.exe$" } | Select-Object -First 1
  if (-not $asset) { Stop-Install "no Git for Windows installer found. Install it from https://git-scm.com/download/win, then run this again." }
  $exe = Join-Path $env:TEMP $asset.name
  Get-File $asset.browser_download_url $exe
  $sum = [regex]::Match([string]$rel.body, [regex]::Escape($asset.name) + "\s*\|\s*([0-9a-fA-F]{64})").Groups[1].Value
  if ($sum -and ((Get-FileHash -Algorithm SHA256 $exe).Hash -ne $sum.ToUpper())) { Remove-Item $exe; Stop-Install "the Git download does not match its checksum. Try again." }
  if (-not (Test-Signed $exe)) { Remove-Item $exe; Stop-Install "the Git installer has no valid signature. Install Git from https://git-scm.com/download/win, then run this again." }
  $a = @("/VERYSILENT", "/NORESTART", "/SUPPRESSMSGBOXES", "/NOCANCEL", "/SP-")
  if (-not (Test-Admin)) { $a += "/CURRENTUSER"; Say "(no administrator rights: Git is installed for this user only)" }
  Start-Process -FilePath $exe -ArgumentList $a -Wait
  Remove-Item $exe -ErrorAction SilentlyContinue
  Update-PathHere
}

function Install-Git {
  Step "3/5 Git for Windows (Git Bash runs the sessions; Claude Code needs it too)"
  $b = Find-GitBash
  if ($b) { Say "Git Bash found: $b"; return }
  if (Get-Command winget.exe -ErrorAction SilentlyContinue) {
    Say "Installing Git for Windows with winget..."
    $old = $ErrorActionPreference; $ErrorActionPreference = "Continue"
    try { winget install --id Git.Git -e --source winget --silent --accept-package-agreements --accept-source-agreements 2>&1 | Out-Host } catch {} finally { $ErrorActionPreference = $old }
    Update-PathHere
    $b = Find-GitBash
    if (-not $b) { Say "winget did not install Git; trying the official installer."; Install-GitDirect }
  } else {
    Install-GitDirect
  }
  $b = Find-GitBash
  if (-not $b) { Stop-Install "Git for Windows did not install. Install it from https://git-scm.com/download/win (an administrator may need to), then run this again." }
  Say "Git Bash: $b"
}

function Move-Held($from, $to) {
  if (-not (Test-Path $to)) { return }
  Get-ChildItem -Path $to -Recurse -File -Include *.exe, *.dll, *.node, *.pyd -ErrorAction SilentlyContinue | ForEach-Object {
    Rename-Item -LiteralPath $_.FullName -NewName "$($_.Name).thoth-old-$PID-$(Get-Random)" -ErrorAction SilentlyContinue
  }
}

function Stop-OwnListener($port, $script) {
  Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)" -ErrorAction SilentlyContinue
    if ($p -and $p.CommandLine -and $p.CommandLine.Contains($script)) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
  }
}

function Restore-Held($to) {
  Get-ChildItem -Path $to -Recurse -File -Filter "*.thoth-old-$PID-*" -ErrorAction SilentlyContinue | ForEach-Object {
    $orig = Join-Path $_.DirectoryName ($_.Name -replace "\.thoth-old-$PID-\d+$", "")
    if (-not (Test-Path -LiteralPath $orig)) { Rename-Item -LiteralPath $_.FullName -NewName (Split-Path $orig -Leaf) -ErrorAction SilentlyContinue }
  }
}

function Remove-OldHeld {
  foreach ($d in @($App, $NodeDir, $PythonDir)) {
    if (Test-Path $d) { Get-ChildItem -Path $d -Recurse -File -Filter "*.thoth-old-*" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue }
  }
}

function Get-Thoth {
  Step "2/5 Thoth"
  $here = if ($PSScriptRoot) { Split-Path $PSScriptRoot } else { "" }
  if ($here -and (Test-Path (Join-Path $here ".git")) -and ($BundleBase -like "@*@")) {
    $node = (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    if (-not (Test-Node $node)) { Stop-Install "a development install needs Node.js 22.18 or newer on the PATH (https://nodejs.org)." }
    Say "A development copy: $here (every package, npm ci)"
    Push-Location $here
    try {
      $verb = if (Test-Path "node_modules") { "install" } else { "ci" }
      & (Join-Path (Split-Path $node) "npm.cmd") $verb --no-audit --no-fund --loglevel=error | Out-Host
      if ($LASTEXITCODE -ne 0) { Stop-Install "npm $verb failed (see the lines above)." }
    } finally { Pop-Location }
    return @{ Root = $here; Node = $node }
  }
  if ($BundleBase -like "@*@") { Stop-Install "this copy of the installer has no download address. Get install.ps1 from the project's Releases page, or set THOTH_BUNDLE_BASE to the address of the bundles." }
  $base = $BundleBase.TrimEnd("/")
  if ($base -match "@" -or ($base -notmatch "^https://" -and $base -notmatch "^http://(127\.0\.0\.1|localhost)(:[0-9]+)?(/|$)")) { Stop-Install "the download address must start with https:// ($base)." }
  if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { Say "(an ARM64 PC: the x64 bundle runs under Windows' x64 emulation)" }
  $tmp = Join-Path $env:TEMP "thoth-bundle-$PID"
  New-Item -ItemType Directory -Force $tmp | Out-Null
  try {
    Say "Downloading Thoth ($BundleFile)..."
    try { Get-File "$base/$BundleFile" "$tmp\bundle.tgz" } catch { Stop-Install "the download failed: $base/$BundleFile. Check the internet connection and try again." }
    try { Get-File "$base/$BundleFile.sha256" "$tmp\bundle.sha256" } catch { Stop-Install "the checksum file is missing: $base/$BundleFile.sha256" }
    $want = ((Get-Content "$tmp\bundle.sha256" -TotalCount 1) -split "\s+")[0]
    if ((Get-FileHash -Algorithm SHA256 "$tmp\bundle.tgz").Hash -ne $want.ToUpper()) { Stop-Install "the download does not match its checksum. Nothing was installed. Try again." }
    $new = Join-Path $tmp "new"
    New-Item -ItemType Directory -Force $new | Out-Null
    & "$env:SystemRoot\System32\tar.exe" -xzf "$tmp\bundle.tgz" -C $new --strip-components 1
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path "$new\app\scripts\install.ps1") -or -not (Test-Path "$new\bundle.json")) { Stop-Install "the download is not a Thoth bundle." }
    if (Test-Path "$App\bin\thoth.ts") {
      Say "Updating the copy in $Share"
      foreach ($t in @("ThothServer", "ThothBrain")) { Invoke-Quiet "$env:SystemRoot\System32\schtasks.exe" @("/end", "/tn", $t) }
      $stopper = Join-Path $NodeDir "node.exe"
      if (-not (Test-Node $stopper)) { $stopper = (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source }
      if (Test-Node $stopper) { Invoke-Quiet $stopper @("$App\bin\thoth.ts", "stop") }
      Stop-OwnListener $Port "$App\server.ts"
      Stop-OwnListener $BrainPort "$App\brain\brain.py"
    }
    Remove-OldHeld
    foreach ($part in @("node", "python", "app")) {
      $to = Join-Path $Share $part
      New-Item -ItemType Directory -Force $to | Out-Null
      Move-Held (Join-Path $new $part) $to
      & "$env:SystemRoot\System32\robocopy.exe" (Join-Path $new $part) $to /MIR /XF *.thoth-old-* /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
      if ($LASTEXITCODE -ge 8) {
        $code = $LASTEXITCODE
        Restore-Held $to
        Stop-Install "the files could not be copied to $to (robocopy exit $code). Close programs that use them, then run this again."
      }
    }
    Copy-Item -Force "$new\bundle.json" $BundleJson
  } finally { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
  $node = Join-Path $NodeDir "node.exe"
  if (-not (Test-Node $node)) { Stop-Install "the bundle's Node.js does not run ($node). Run the install command again." }
  Say "Thoth with its packages, Node.js $(& $node --version) and Python 3 (in $Share)."
  return @{ Root = $App; Node = $node }
}

function Add-UserPath($dir) {
  $p = [Environment]::GetEnvironmentVariable("Path", "User")
  $parts = @(); if ($p) { $parts = @($p.Split(";") | Where-Object { $_ }) }
  $glued = @($parts | Where-Object { $_.Length -gt $dir.Length -and $_.EndsWith($dir, [StringComparison]::OrdinalIgnoreCase) }).Count -gt 0
  if ($glued) {
    $parts = @($parts | ForEach-Object {
      $e = $_
      while ($e.Length -gt $dir.Length -and $e.EndsWith($dir, [StringComparison]::OrdinalIgnoreCase)) { $e = $e.Substring(0, $e.Length - $dir.Length) }
      $e
    } | Where-Object { $_ })
  }
  $added = $parts -notcontains $dir
  if ($added) { $parts += $dir }
  if ($added -or $glued) { [Environment]::SetEnvironmentVariable("Path", ($parts -join ";"), "User") }
  if ($added) { Say "Added $dir to your PATH (new terminals see it)." }
  if (($env:Path.Split(";")) -notcontains $dir) { $env:Path = "$dir;$env:Path" }
}

function Install-Command($root) {
  New-Item -ItemType Directory -Force $BinDir | Out-Null
  Set-Content -Encoding ascii -Path (Join-Path $BinDir "thoth.cmd") -Value "@`"$root\bin\thoth.cmd`" %*"
  $unix = "/" + $root.Substring(0, 1).ToLower() + ($root.Substring(2) -replace "\\", "/")
  [IO.File]::WriteAllText((Join-Path $BinDir "thoth"), "#!/bin/sh`nexec `"$unix/bin/thoth`" `"`$@`"`n")
  Add-UserPath $BinDir
  $cmds = Join-Path $env:USERPROFILE ".claude\commands"
  New-Item -ItemType Directory -Force $cmds | Out-Null
  Copy-Item -Force (Join-Path $root "claude-commands\panel.md") (Join-Path $cmds "panel.md")
}

function Find-Claude {
  if (Get-Command claude.exe -ErrorAction SilentlyContinue) { return $true }
  return (Test-Path (Join-Path $BinDir "claude.exe"))
}

function Find-Edge {
  foreach ($r in @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA)) {
    if ($r) { $f = Join-Path $r "Microsoft\Edge\Application\msedge.exe"; if (Test-Path $f) { return $f } }
  }
  return $null
}

function Install-Shortcut($root) {
  $edge = Find-Edge
  if ($edge) {
    $s = (New-Object -ComObject WScript.Shell).CreateShortcut($StartMenu)
    $s.TargetPath = $edge
    $s.Arguments = "--app=$Url --window-size=1400,880"
    $s.WorkingDirectory = $root
    $s.Description = "Thoth: your Claude Code and Codex sessions"
    $s.Save()
    Remove-Item $StartMenuUrl -ErrorAction SilentlyContinue
    Say "Start menu: Thoth (opens the panel as an app window of Edge)"
  } else {
    Set-Content -Encoding ascii -Path $StartMenuUrl -Value "[InternetShortcut]`r`nURL=$Url/`r`n"
    Remove-Item $StartMenu -ErrorAction SilentlyContinue
    Say "Start menu: Thoth (opens the panel in your default browser)"
  }
}

function Install-Thoth {
  Step "1/5 Checking this computer"
  $build = [Environment]::OSVersion.Version.Build
  if ($build -lt $MinBuild) { Stop-Install "Windows 10 version 1809 (build $MinBuild) or newer is needed; this is build $build. Run Windows Update, then run this again." }
  Say "Windows build $build, $($env:PROCESSOR_ARCHITECTURE)."
  $t = Get-Thoth
  $root = $t.Root; $node = $t.Node
  Install-Git
  Step "4/5 Start at logon, Start menu, the thoth command"
  Install-Command $root
  Install-Shortcut $root
  & $node (Join-Path $root "bin\thoth.ts") services install
  if ($LASTEXITCODE -ne 0) {
    Say "The tasks ThothServer and ThothBrain are not set up, so Thoth does not start at logon (the lines above say why)."
    Say "Fix that, then run: thoth services install   (or: thoth doctor)"
  }
  Step "5/5 Claude Code"
  if (Find-Claude) { Say "Claude Code found." } else {
    Say "Claude Code is not installed. Installing it with its official installer (claude.ai/install.ps1)..."
    $ps = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
    $old = $ErrorActionPreference; $ErrorActionPreference = "Continue"
    try { & $ps -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072; irm -TimeoutSec 120 https://claude.ai/install.ps1 | iex" 2>&1 | Out-Host } catch {} finally { $ErrorActionPreference = $old }
    Update-PathHere
    if (Find-Claude) { Say "Claude Code installed." } else { Say "Claude Code did not install. Thoth's setup page shows how to install it." }
  }
  Say ""
  Say "Installed. Open Thoth from the Start menu, or run: thoth"
  if (-not $env:SSH_CONNECTION -and -not $env:CC_PANEL_NO_OPEN -and -not $Hub) { & $node (Join-Path $root "bin\thoth.ts") web }
  if ($Hub) {
    Step "Joining your cloud brain"
    $setup = @("--hub", $Hub)
    if ($Join) { $setup += @("--join", $Join) }
    if ($Name) { $setup += @("--name", $Name) }
    & $node (Join-Path $root "bin\thoth.ts") setup @setup
    $script:SetupExit = $LASTEXITCODE
  }
}

function Uninstall-Thoth {
  Step "Removing Thoth"
  $node = Join-Path $NodeDir "node.exe"
  if (-not (Test-Path $node)) { $node = (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source }
  if ($node -and (Test-Path "$App\bin\thoth.ts")) {
    & $node "$App\bin\thoth.ts" services uninstall
    Invoke-Quiet $node @("$App\bin\thoth.ts", "stop")
  } else {
    $st = "$env:SystemRoot\System32\schtasks.exe"
    foreach ($t in @("ThothServer", "ThothBrain")) { Invoke-Quiet $st @("/end", "/tn", $t); Invoke-Quiet $st @("/delete", "/tn", $t, "/f") }
  }
  Remove-Item $StartMenu, $StartMenuUrl, (Join-Path $BinDir "thoth.cmd"), (Join-Path $BinDir "thoth") -ErrorAction SilentlyContinue
  $panel = Join-Path $env:USERPROFILE ".claude\commands\panel.md"
  Remove-Item $panel -ErrorAction SilentlyContinue
  if ((Test-Path $BinDir) -and -not (Get-ChildItem $BinDir -Force | Select-Object -First 1)) {
    $p = [Environment]::GetEnvironmentVariable("Path", "User")
    if ($p) { [Environment]::SetEnvironmentVariable("Path", (($p.Split(";") | Where-Object { $_ -and $_ -ne $BinDir }) -join ";"), "User") }
    Remove-Item $BinDir
  }
  $left = @()
  foreach ($d in @($App, "$App.thoth-old", "$App.thoth-new", "$App.thoth-lock", $NodeDir, $PythonDir, $BundleJson)) {
    if (Test-Path $d) {
      Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue
      if (Test-Path $d) { $left += $d }
    }
  }
  if ((Test-Path $Share) -and -not (Get-ChildItem $Share -Force | Select-Object -First 1)) { Remove-Item $Share }
  if ($left.Count -gt 0) { Say "Some files are still in use, so these folders are not fully removed: $($left -join ', '). Sign out (or restart), then run the uninstall again." }
  Say "Thoth is removed. Your settings and sessions stay in $env:USERPROFILE\.config\cc-panel and the brain's data in $env:USERPROFILE\.config\cc-brain; delete those folders to remove them too."
  Say "Git for Windows stays installed (other programs use it)."
}

function Main($un) {
  $ErrorActionPreference = "Stop"
  try {
    $sp = [Net.ServicePointManager]::SecurityProtocol
    if ([int]$sp -ne 0) { [Net.ServicePointManager]::SecurityProtocol = $sp -bor [Net.SecurityProtocolType]::Tls12 }
    if (($Join -or $Name) -and -not $Hub) { Write-Host "-Join and -Name need -Hub <brain address>."; throw "thoth-install-stopped" }
    if ($un) { Uninstall-Thoth } else { Install-Thoth }
    if ($PSCommandPath -and $script:SetupExit) { exit $script:SetupExit }
  } catch {
    $what = if ($un) { "Uninstall" } else { "Install" }
    if ("$_" -ne "thoth-install-stopped") { Write-Host ""; Write-Host "$what stopped: $_" }
    if ($PSCommandPath) { exit 1 }
  }
}
Main ($Uninstall -or ($args -contains "--uninstall"))
