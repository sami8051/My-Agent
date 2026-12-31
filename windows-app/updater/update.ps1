# Nightly updater for My Agent: n8n (Docker) and Nod (the Windows app).
# Run by the My Agent update scheduled task (registered by hand, not here).
# Plain ASCII only: Windows PowerShell 5.1 reads this file in the ANSI code page.
#
# n8n: pulls n8nio/n8n:stable for the compose project my-agent. When the image
# changed, it copies the data volume first, starts the new image and checks
# /healthz/readiness; when it does not answer, it goes back to the old image
# and pins it, like the older setup.ps1 Update-N8n does.
# Nod: looks for a newer nod-vX.Y.Z release tag, builds it in a folder of its
# own with our patches (build.mjs --tag --work --dist), runs check.mjs and all
# app tests, and only when all pass and the assistant is not working installs
# it silently. The last installer is kept. Otherwise the running version stays.
# One plain line is always written to updater/last-result.json and, for the app,
# to update-result.json in the user data folder.
param(
  [string]$ProjectDir = '',
  [string]$NodSource = '',
  [string]$InstallDir = '',
  [string]$N8nCompose = '',
  [string]$Docker = 'docker',
  [string]$Node = 'node',
  [string]$Git = 'git',
  [string]$NodRemote = 'origin',
  [string]$Installer = '',
  [string]$UserDataDir = '',
  [string]$AssistantProcess = 'My Agent',
  [int]$N8nPort = 5678,
  [int]$N8nWaitSeconds = 180,
  [int]$IdleMinutes = 15,
  [int]$BusyWaitSeconds = 7200,
  [int]$BusyPollSeconds = 60,
  [switch]$SkipN8n,
  [switch]$SkipNod
)
$ErrorActionPreference = 'Stop'
$ScriptDir = $PSScriptRoot
if (-not $ProjectDir) {
  if (Test-Path (Join-Path (Split-Path $ScriptDir -Parent) 'build.mjs')) {
    $ProjectDir = Split-Path $ScriptDir -Parent
  } elseif ($env:MY_AGENT_PROJECT_DIR) {
    $ProjectDir = $env:MY_AGENT_PROJECT_DIR
  } else {
    $ProjectDir = Split-Path $ScriptDir -Parent
  }
}
$ProjectDir = (Resolve-Path -LiteralPath $ProjectDir).Path
if (-not $NodSource) { $NodSource = Join-Path (Split-Path $ProjectDir -Parent) 'nod' }
if (-not $InstallDir) { $InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\MyAgent' }
if (-not $N8nCompose) { $N8nCompose = Join-Path $env:LOCALAPPDATA 'Programs\My Agent\n8n-compose.yml' }
if (-not $UserDataDir) { $UserDataDir = Join-Path $env:APPDATA 'MyAgent' }
$ResultFile = Join-Path $ScriptDir 'last-result.json'
# Already on every PC that runs the older setup: its volume copy helper image.
$VolumeHelper = 'node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20'
$N8nProject = 'my-agent'

function Invoke-Tool {
  param([string]$Command, [string[]]$Arguments, [string]$WorkingDirectory = '')
  $location = Get-Location
  if ($WorkingDirectory) { Set-Location -LiteralPath $WorkingDirectory }
  $lines = @()
  $code = 127
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $lines = @(& $Command @Arguments 2>&1 | ForEach-Object { "$_" })
    $code = $LASTEXITCODE
    if ($null -eq $code) { $code = 0 }
  } catch {
    $lines = @("$($_.Exception.Message)")
    $code = 127
  } finally {
    $ErrorActionPreference = $previous
    if ($WorkingDirectory) { Set-Location -LiteralPath $location }
  }
  return @{ Code = [int]$code; Text = (($lines | ForEach-Object { "$_" }) -join "`n"); Lines = @($lines | ForEach-Object { "$_" }) }
}

function Invoke-Docker {
  param([string[]]$Arguments)
  return Invoke-Tool -Command $Docker -Arguments $Arguments
}

function One-Line {
  param([string]$Text)
  return (($Text -replace '[\r\n]+', ' ').Trim())
}

function Get-N8nVersion {
  param([string]$Image = 'n8nio/n8n:stable')
  # No quotes inside the format: Windows PowerShell drops them on the way to docker.
  $named = Invoke-Docker -Arguments @('image', 'inspect', '--format', '{{json .Config.Labels}}', $Image)
  if ($named.Code -eq 0) {
    try {
      $version = ($named.Text | ConvertFrom-Json).'org.opencontainers.image.version'
      if ($version) { return "$version".Trim() }
    } catch {}
  }
  $id = Invoke-Docker -Arguments @('image', 'inspect', '--format', '{{.Id}}', $Image)
  if ($id.Code -eq 0 -and $id.Text) {
    $short = $id.Text.Trim()
    if ($short -like 'sha256:*') { return $short.Substring(7, [Math]::Min(12, $short.Length - 7)) }
    return $short
  }
  return ''
}

function Get-N8nVolumes {
  $result = Invoke-Docker -Arguments @('volume', 'ls', '--quiet', '--filter', "label=com.docker.compose.project=$N8nProject")
  if ($result.Code -ne 0) { throw 'Could not list the n8n data volumes.' }
  return @($result.Lines | Where-Object { $_.Trim() })
}

function Copy-Volume {
  param([string]$From, [string]$To)
  $copy = Invoke-Docker -Arguments @('run', '--rm', '--network', 'none', '--volume', "${From}:/from:ro", '--volume', "${To}:/to", '--entrypoint', 'sh', $VolumeHelper, '-c', 'find /to -mindepth 1 -delete && cp -a /from/. /to/')
  if ($copy.Code -ne 0) { throw "Could not copy $From." }
}

function Get-N8nBackupName {
  param([string]$Volume)
  $prefix = "${N8nProject}_"
  if ($Volume.StartsWith($prefix)) { return "${N8nProject}-backup_" + $Volume.Substring($prefix.Length) }
  return "${N8nProject}-backup_$Volume"
}

function Backup-N8nData {
  foreach ($volume in Get-N8nVolumes) {
    Copy-Volume -From $volume -To (Get-N8nBackupName -Volume $volume)
  }
}

function Restore-N8nData {
  foreach ($volume in Get-N8nVolumes) {
    Copy-Volume -From (Get-N8nBackupName -Volume $volume) -To $volume
  }
}

function Invoke-N8nCompose {
  param([string[]]$Arguments)
  return Invoke-Docker -Arguments (@('compose', '--file', $N8nCompose, '--project-name', $N8nProject) + $Arguments)
}

function Start-N8n {
  $up = Invoke-N8nCompose -Arguments @('up', '--detach')
  if ($up.Code -ne 0) { throw 'n8n did not start.' }
  $until = (Get-Date).AddSeconds($N8nWaitSeconds)
  while ($true) {
    try {
      $answer = Invoke-RestMethod "http://127.0.0.1:$N8nPort/healthz/readiness" -TimeoutSec 5
      if ($answer.status -eq 'ok') { return }
    } catch {}
    if ((Get-Date) -gt $until) { throw 'n8n did not answer.' }
    Start-Sleep -Milliseconds 500
  }
}

function Update-N8n {
  $state = @{ Message = ''; Version = '' }
  if (-not (Test-Path -LiteralPath $N8nCompose)) {
    $state.Message = 'n8n is not set up on this PC.'
    return $state
  }
  $state.Version = Get-N8nVersion
  $pinned = Join-Path (Split-Path $N8nCompose -Parent) 'n8n.pinned'
  if (Test-Path -LiteralPath $pinned) {
    $state.Message = "n8n stays on the pinned image ($($state.Version))."
    return $state
  }
  $container = Invoke-N8nCompose -Arguments @('ps', '--quiet', 'n8n')
  if ($container.Code -ne 0 -or -not $container.Text.Trim()) {
    $state.Message = "n8n is not running ($($state.Version))."
    return $state
  }
  $containerId = ($container.Text -split "`n")[0].Trim()
  $current = Invoke-Docker -Arguments @('inspect', '--format', '{{.Image}}', $containerId)
  if ($current.Code -ne 0 -or -not $current.Text.Trim()) { throw 'Could not read the running n8n image.' }
  $currentImage = $current.Text.Trim()
  $pull = Invoke-N8nCompose -Arguments @('pull', '--quiet')
  if ($pull.Code -ne 0) { throw 'n8n could not be downloaded.' }
  $latest = Invoke-Docker -Arguments @('image', 'inspect', '--format', '{{.Id}}', 'n8nio/n8n:stable')
  if ($latest.Code -ne 0) { throw 'n8n could not be read after the download.' }
  if ($latest.Text.Trim() -eq $currentImage) {
    $label = if ($state.Version) { "n8n $($state.Version)" } else { 'n8n' }
    $state.Message = "$label is current."
    return $state
  }
  Write-Output 'Updating n8n...'
  $tag = Invoke-Docker -Arguments @('tag', $currentImage, 'n8nio/n8n:my-agent-previous')
  if ($tag.Code -ne 0) { throw 'The old n8n image could not be kept.' }
  $down = Invoke-N8nCompose -Arguments @('down')
  if ($down.Code -ne 0) { throw 'n8n could not be stopped for the update.' }
  try {
    Backup-N8nData
  } catch {
    # Without a whole copy nothing new touches the data: the old image goes on.
    $reason = One-Line $_.Exception.Message
    $env:N8N_IMAGE = 'n8nio/n8n:my-agent-previous'
    try { Start-N8n } finally { Remove-Item Env:N8N_IMAGE -ErrorAction SilentlyContinue }
    $state.Version = Get-N8nVersion -Image 'n8nio/n8n:my-agent-previous'
    $state.Message = "The n8n data could not be copied ($reason); the old n8n is running again."
    return $state
  }
  try {
    Start-N8n
    $state.Version = Get-N8nVersion
    $label = if ($state.Version) { "n8n $($state.Version)" } else { 'n8n' }
    $state.Message = "$label was updated."
    return $state
  } catch {
    Write-Output 'The new n8n did not work. Going back...'
    $downAgain = Invoke-N8nCompose -Arguments @('down')
    Restore-N8nData
    Set-Content -LiteralPath $pinned -Value 'n8nio/n8n:my-agent-previous' -Encoding ascii
    $env:N8N_IMAGE = 'n8nio/n8n:my-agent-previous'
    try { Start-N8n } finally { Remove-Item Env:N8N_IMAGE -ErrorAction SilentlyContinue }
    $state.Version = Get-N8nVersion -Image 'n8nio/n8n:my-agent-previous'
    $state.Message = "The new n8n did not answer; the old n8n is running again and pinned."
    return $state
  }
}

function Get-InstalledVersion {
  $package = Join-Path $InstallDir 'resources\app\package.json'
  try {
    $value = Get-Content -LiteralPath $package -Raw | ConvertFrom-Json
    if ($value -and $value.version) { return "$($value.version)" }
  } catch {}
  return ''
}

function Find-NewerNodTag {
  param([string]$Current)
  if (-not (Test-Path -LiteralPath $NodSource)) { throw "The Nod source folder is missing: $NodSource" }
  $result = Invoke-Tool -Command $Git -Arguments @('-C', $NodSource, 'ls-remote', '--tags', '--refs', $NodRemote, 'refs/tags/nod-v*')
  if ($result.Code -ne 0) { throw 'Could not look for a newer Nod release tag.' }
  $best = $null
  foreach ($line in $result.Lines) {
    if ($line -match 'refs/tags/(nod-v(\d+)\.(\d+)\.(\d+))$') {
      $tag = $Matches[1]
      $version = "$($Matches[2]).$($Matches[3]).$($Matches[4])"
      if ($Current) {
        try { if ([version]$version -le [version]$Current) { continue } } catch {}
      }
      if (-not $best -or [version]$version -gt [version]$best.Version) {
        $best = @{ Tag = $tag; Version = $version }
      }
    }
  }
  return $best
}

function Test-AssistantBusy {
  $running = $false
  if ($AssistantProcess) {
    try { $running = [bool](Get-Process -Name $AssistantProcess -ErrorAction SilentlyContinue) } catch { $running = $false }
  }
  if (-not $running) { return $false }
  $file = Join-Path $UserDataDir 'assistant-working.json'
  if (-not (Test-Path -LiteralPath $file)) { return $false }
  try {
    $value = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
    return [bool]($value -and $value.working -eq $true)
  } catch {
    return $false
  }
}

function Get-IdleSeconds {
  if ($env:MY_AGENT_TEST_IDLE_SECONDS -ne $null -and $env:MY_AGENT_TEST_IDLE_SECONDS -ne '') {
    return [int]$env:MY_AGENT_TEST_IDLE_SECONDS
  }
  try {
    if (-not ('MyAgentIdle' -as [type])) {
      Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class MyAgentIdle { [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; } [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii); public static int IdleSeconds() { LASTINPUTINFO l = new LASTINPUTINFO(); l.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO)); if (!GetLastInputInfo(ref l)) return -1; return (int)(((uint)Environment.TickCount - l.dwTime) / 1000); } }'
    }
    return [int][MyAgentIdle]::IdleSeconds()
  } catch {
    return -1
  }
}

function Test-SignInWindowOpen {
  if ($env:MY_AGENT_TEST_SIGNIN_OPEN -eq '1') { return $true }
  try {
    $windows = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle -match '(?i)sign\s*-?\s*in' })
    return [bool]($windows.Count -gt 0)
  } catch {
    return $false
  }
}

function Test-WindowBusy {
  $running = $false
  if ($AssistantProcess) {
    try { $running = [bool](Get-Process -Name $AssistantProcess -ErrorAction SilentlyContinue) } catch { $running = $false }
  }
  if (-not $running) { return $false }
  $idle = Get-IdleSeconds
  if ($idle -ge 0 -and $idle -lt ($IdleMinutes * 60)) { return $true }
  return (Test-SignInWindowOpen)
}

function Start-RestoredApp {
  $exe = Join-Path $InstallDir 'My Agent.exe'
  if (Test-Path -LiteralPath $exe) {
    try { Start-Process -FilePath $exe -ErrorAction SilentlyContinue } catch {}
  }
}

function Update-Nod {
  $current = Get-InstalledVersion
  if (-not $current) {
    return 'My Agent is not installed here; Nod was not updated.'
  }
  $newer = Find-NewerNodTag -Current $current
  if (-not $newer) {
    return "Nod $current is current."
  }
  Write-Output "Found Nod $($newer.Tag). Building in a folder of its own..."
  $fetch = Invoke-Tool -Command $Git -Arguments @('-C', $NodSource, 'fetch', '--no-tags', $NodRemote, "refs/tags/$($newer.Tag):refs/tags/$($newer.Tag)")
  if ($fetch.Code -ne 0) { throw "Nod $($newer.Version) could not be downloaded." }
  $updateRoot = Join-Path ([IO.Path]::GetTempPath()) ("myagent-update-" + $newer.Tag)
  if (Test-Path -LiteralPath $updateRoot) { Remove-Item -LiteralPath $updateRoot -Recurse -Force }
  New-Item -ItemType Directory -Path $updateRoot -Force | Out-Null
  $buildWork = Join-Path $updateRoot 'work'
  $buildDist = Join-Path $updateRoot 'dist'
  $build = Invoke-Tool -Command $Node -Arguments @('build.mjs', '--tag', $newer.Tag, '--work', $buildWork, '--dist', $buildDist) -WorkingDirectory $ProjectDir
  if ($build.Code -ne 0) {
    return "Nod $($newer.Version) did not build; Nod $current stays."
  }
  $check = Invoke-Tool -Command $Node -Arguments @('check.mjs', '--work', $buildWork) -WorkingDirectory $ProjectDir
  if ($check.Code -ne 0) {
    return "Nod $($newer.Version) did not pass the check; Nod $current stays."
  }
  $testFiles = @(Get-ChildItem -Path (Join-Path $ProjectDir 'app\tests') -Filter '*.test.mjs' | ForEach-Object { $_.FullName })
  if (-not $testFiles.Count) {
    return "Nod $($newer.Version) could not be tested (no tests); Nod $current stays."
  }
  $previousWorkDir = $env:MY_AGENT_WORK_DIR
  $env:MY_AGENT_WORK_DIR = $buildWork
  try {
    $tests = Invoke-Tool -Command $Node -Arguments (@('--test') + $testFiles) -WorkingDirectory $ProjectDir
  } finally {
    if ($null -eq $previousWorkDir) { Remove-Item Env:MY_AGENT_WORK_DIR -ErrorAction SilentlyContinue }
    else { $env:MY_AGENT_WORK_DIR = $previousWorkDir }
  }
  if ($tests.Code -ne 0) {
    return "Nod $($newer.Version) did not pass the tests; Nod $current stays."
  }
  if (Test-AssistantBusy) {
    return "My Agent is working; the update to Nod $($newer.Version) waits until next time."
  }
  $waitUntil = (Get-Date).AddSeconds($BusyWaitSeconds)
  while (Test-WindowBusy) {
    if ((Get-Date) -ge $waitUntil) {
      return "My Agent was in use or a sign-in window was open; the update to Nod $($newer.Version) waits for the next night."
    }
    Start-Sleep -Seconds ([Math]::Max(1, $BusyPollSeconds))
  }
  $installerFile = Join-Path $buildDist 'My-Agent-Setup.exe'
  if (-not (Test-Path -LiteralPath $installerFile)) {
    return "Nod $($newer.Version) made no installer; Nod $current stays."
  }
  $runner = if ($Installer) { $Installer } else { $installerFile }
  $install = Invoke-Tool -Command $runner -Arguments @('/S') -WorkingDirectory $buildDist
  if ($install.Code -ne 0) {
    $reason = One-Line (($install.Lines | Where-Object { $_ -and $_.Trim() } | Select-Object -Last 1))
    if (-not $reason) { $reason = "installer exit code $($install.Code)" }
    Start-RestoredApp
    return "Nod $($newer.Version) could not be installed (code $($install.Code): $reason); the restored My Agent was started again."
  }
  $installed = Get-InstalledVersion
  if ($installed -ne $newer.Version) {
    return "Nod $($newer.Version) is not the installed version ($installed); Nod $current stays."
  }
  # Keep the installer of the running version for one step back, and the new one.
  $keepDir = Join-Path $ScriptDir 'last-installer'
  $previousDir = Join-Path $ScriptDir 'previous-installer'
  try {
    if (Test-Path -LiteralPath $keepDir) {
      if (Test-Path -LiteralPath $previousDir) { Remove-Item -LiteralPath $previousDir -Recurse -Force }
      Move-Item -LiteralPath $keepDir -Destination $previousDir
    }
    New-Item -ItemType Directory -Path $keepDir -Force | Out-Null
    foreach ($name in @('My-Agent-Setup.exe', 'My-Agent-Runtime-win32-x64.tar.gz', 'SHA256SUMS')) {
      $source = Join-Path $buildDist $name
      if (Test-Path -LiteralPath $source) { Copy-Item -LiteralPath $source -Destination (Join-Path $keepDir $name) -Force }
    }
  } catch {
    Write-Output "The last installer could not be kept: $($_.Exception.Message)"
  }
  Remove-Item -LiteralPath $updateRoot -Recurse -Force -ErrorAction SilentlyContinue
  return "Nod $($newer.Version) is installed."
}

function Write-Result {
  param([string]$Message, [string]$N8nVersion)
  $nodVersion = Get-InstalledVersion
  $record = [ordered]@{
    at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    myAgent = $nodVersion
    nod = $nodVersion
    n8n = $N8nVersion
    result = (One-Line $Message)
  }
  $line = ($record | ConvertTo-Json -Compress)
  [IO.File]::WriteAllText($ResultFile, $line + "`n")
  # The app shows this one in Settings, About. It lies with the user data, because
  # a new install replaces the program folder.
  if (Test-Path -LiteralPath $UserDataDir) {
    try { [IO.File]::WriteAllText((Join-Path $UserDataDir 'update-result.json'), $line + "`n") } catch {}
  }
  return $line
}

$messages = @()
$n8nVersion = ''
if (-not $SkipN8n) {
  try {
    $n8n = Update-N8n
    $n8nVersion = $n8n.Version
    if ($n8n.Message) { $messages += $n8n.Message }
  } catch {
    $messages += "n8n update failed: $(One-Line $_.Exception.Message)"
    try { $n8nVersion = Get-N8nVersion } catch {}
  }
} else {
  try { $n8nVersion = Get-N8nVersion } catch {}
}
if (-not $SkipNod) {
  try {
    $messages += Update-Nod
  } catch {
    $messages += "Nod update failed: $(One-Line $_.Exception.Message)"
  }
}
$summary = ($messages -join ' ')
$line = Write-Result -Message $summary -N8nVersion $n8nVersion
Write-Output $line
exit 0
