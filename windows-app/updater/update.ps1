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
  [int]$TrialPort = 5679,
  [int]$RestartAskSeconds = 120,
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
$ProgressFiles = @((Join-Path $ScriptDir 'last-progress.json'), (Join-Path $UserDataDir 'update-progress.json'))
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

function Get-PreUpdateBackupStatus {
  # TASK-2Q: record the last verified backup before updating. No password is read.
  $configFile = Join-Path $UserDataDir 'backup-config.json'
  if (-not (Test-Path -LiteralPath $configFile)) { return '' }
  try {
    $config = Get-Content -LiteralPath $configFile -Raw | ConvertFrom-Json
    if (-not $config -or -not $config.folder) { return '' }
    $folder = [string]$config.folder
    $stateFile = Join-Path $folder 'backup-state.json'
    if (-not (Test-Path -LiteralPath $stateFile)) { return 'Backup folder is set; no verified backup yet.' }
    $state = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
    if (-not $state -or -not $state.lastFile) { return 'Backup folder is set; no verified backup yet.' }
    $backupFile = Join-Path $folder ([string]$state.lastFile)
    if (Test-Path -LiteralPath $backupFile) {
      return "Last verified backup: $($state.lastFile)."
    }
    return 'The last backup file was not found.'
  } catch {
    return ''
  }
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

function Get-N8nMajor {
  param([string]$Version)
  if ($Version -match '^(\d+)\.') { return [int]$Matches[1] }
  return -1
}

function Get-N8nTrialName {
  param([string]$Volume)
  $prefix = "${N8nProject}_"
  if ($Volume.StartsWith($prefix)) { return "${N8nProject}-trial_" + $Volume.Substring($prefix.Length) }
  return "${N8nProject}-trial_$Volume"
}

function Read-SqliteCounts {
  param([string]$Volume)
  $script = @'
const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('/data/database.sqlite');const n=(s)=>{try{return db.prepare(s).get().n}catch{return 0}};console.log(JSON.stringify({workflows:n('SELECT COUNT(*) n FROM workflow_entity'),credentials:n('SELECT COUNT(*) n FROM credentials_entity'),tables:n('SELECT COUNT(*) n FROM sqlite_master WHERE type = char(116,97,98,108,101) AND name NOT LIKE char(115,113,108,105,116,101,95,37)')}))
'@
  $script = ($script -replace "`r?`n", ' ').Trim()
  $r = Invoke-Docker -Arguments @('run', '--rm', '--network', 'none', '--volume', "${Volume}:/data", '--entrypoint', 'node', $VolumeHelper, '-e', $script)
  if ($r.Code -ne 0) { return '' }
  $line = ($r.Lines | Where-Object { $_ -and $_.Trim() } | Select-Object -Last 1)
  if (-not $line) { return '' }
  return (($line -replace '\s+', '').Trim())
}

function Invoke-N8nMajorTrial {
  param([string]$NewImage, [string]$NewVersion)
  $name = 'myagent-trial-n8n'
  $trialVolumes = @()
  $ok = $false
  $message = ''
  try {
    Invoke-Docker -Arguments @('rm', '--force', $name) | Out-Null
    foreach ($volume in Get-N8nVolumes) {
      $trial = Get-N8nTrialName -Volume $volume
      $trialVolumes += $trial
      Copy-Volume -From $volume -To $trial
    }
    if (-not $trialVolumes.Count) { throw 'No n8n data volume was found for the trial.' }
    $mount = @()
    foreach ($trial in $trialVolumes) { $mount += @('--volume', "${trial}:/home/node/.n8n") }
    $run = Invoke-Docker -Arguments (@('run', '--detach', '--name', $name, '-p', "127.0.0.1:${TrialPort}:5678") + $mount + @($NewImage))
    if ($run.Code -ne 0) { throw 'The trial n8n did not start.' }
    $until = (Get-Date).AddSeconds($N8nWaitSeconds)
    $ready = $false
    while ($true) {
      try {
        $answer = Invoke-RestMethod "http://127.0.0.1:$TrialPort/healthz/readiness" -TimeoutSec 5
        if ($answer.status -eq 'ok') { $ready = $true; break }
      } catch {}
      if ((Get-Date) -gt $until) { break }
      Start-Sleep -Milliseconds 500
    }
    if (-not $ready) { throw 'The new major n8n did not answer in the trial.' }
    foreach ($volume in Get-N8nVolumes) {
      $trial = Get-N8nTrialName -Volume $volume
      $before = Read-SqliteCounts -Volume $volume
      $after = Read-SqliteCounts -Volume $trial
      if (-not $before -or -not $after) { throw 'The data counts of the trial could not be read.' }
      if ($before -ne $after) { throw 'The data of the new major n8n differs from the present data.' }
    }
    $ok = $true
  } catch {
    $message = One-Line $_.Exception.Message
  } finally {
    try { Invoke-Docker -Arguments @('rm', '--force', $name) | Out-Null } catch {}
    foreach ($trial in $trialVolumes) {
      try { Invoke-Docker -Arguments @('volume', 'rm', '--force', $trial) | Out-Null } catch {}
    }
  }
  return @{ Ok = $ok; Message = $message }
}

function Update-N8n {
  $state = @{ Message = ''; Version = ''; Newest = '' }
  if (-not (Test-Path -LiteralPath $N8nCompose)) {
    $state.Message = 'n8n is not set up on this PC.'
    return $state
  }
  $state.Version = Get-N8nVersion
  $pinned = Join-Path (Split-Path $N8nCompose -Parent) 'n8n.pinned'
  $pinnedImage = ''
  if (Test-Path -LiteralPath $pinned) {
    $pinnedImage = (Get-Content -LiteralPath $pinned -Raw)
    if ($pinnedImage) { $pinnedImage = $pinnedImage.Trim() }
  }
  $container = Invoke-N8nCompose -Arguments @('ps', '--quiet', 'n8n')
  if ($container.Code -ne 0 -or -not $container.Text.Trim()) {
    $state.Message = "n8n is not running ($($state.Version))."
    $state.Newest = $state.Version
    return $state
  }
  $containerId = ($container.Text -split "`n")[0].Trim()
  $current = Invoke-Docker -Arguments @('inspect', '--format', '{{.Image}}', $containerId)
  if ($current.Code -ne 0 -or -not $current.Text.Trim()) { throw 'Could not read the running n8n image.' }
  $currentImage = $current.Text.Trim()
  Write-Progress-Line -Step 'n8n' -Line 'Updating n8n...'
  $pull = Invoke-N8nCompose -Arguments @('pull', '--quiet')
  if ($pull.Code -ne 0) { throw 'n8n could not be downloaded.' }
  $latest = Invoke-Docker -Arguments @('image', 'inspect', '--format', '{{.Id}}', 'n8nio/n8n:stable')
  if ($latest.Code -ne 0) { throw 'n8n could not be read after the download.' }
  $latestId = $latest.Text.Trim()
  $newVersion = Get-N8nVersion
  $state.Newest = $newVersion
  if ($latestId -eq $currentImage) {
    $label = if ($state.Version) { "n8n $($state.Version)" } else { 'n8n' }
    $state.Message = "$label is current."
    return $state
  }
  if ($pinnedImage -and $latestId -eq $pinnedImage) {
    $label = if ($state.Version) { "n8n $($state.Version)" } else { 'n8n' }
    $state.Message = "An earlier n8n update failed; $label is running."
    return $state
  }
  $oldVersion = $state.Version
  if (-not $oldVersion) {
    $prevLabel = Get-N8nVersion -Image 'n8nio/n8n:my-agent-previous'
    if ($prevLabel) { $oldVersion = $prevLabel }
  }
  $oldMajor = Get-N8nMajor $oldVersion
  $newMajor = Get-N8nMajor $newVersion
  if ($oldMajor -gt 0 -and $newMajor -gt $oldMajor) {
    Write-Output "Trying the new major n8n $newVersion on a copy of the data..."
    $trial = Invoke-N8nMajorTrial -NewImage $latestId -NewVersion $newVersion
    if (-not $trial.Ok) {
      Set-Content -LiteralPath $pinned -Value $latestId -Encoding ascii
      $state.Version = $oldVersion
      $label = if ($oldVersion) { "n8n $oldVersion" } else { 'n8n' }
      $state.Message = "The new major n8n $newVersion did not pass the trial ($($trial.Message)); $label stays."
      return $state
    }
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
    if (-not $state.Version) { $state.Version = $newVersion }
    if (Test-Path -LiteralPath $pinned) { Remove-Item -LiteralPath $pinned -ErrorAction SilentlyContinue }
    $label = if ($state.Version) { "n8n $($state.Version)" } else { 'n8n' }
    $state.Message = "$label was updated."
    return $state
  } catch {
    Write-Output 'The new n8n did not work. Going back...'
    $downAgain = Invoke-N8nCompose -Arguments @('down')
    Restore-N8nData
    # Only the image that failed is pinned; a later, different image is tried again.
    Set-Content -LiteralPath $pinned -Value $latestId -Encoding ascii
    $env:N8N_IMAGE = 'n8nio/n8n:my-agent-previous'
    try { Start-N8n } finally { Remove-Item Env:N8N_IMAGE -ErrorAction SilentlyContinue }
    $state.Version = Get-N8nVersion -Image 'n8nio/n8n:my-agent-previous'
    $label = if ($state.Version) { "n8n $($state.Version)" } else { 'n8n' }
    $state.Message = "An n8n update failed: the new n8n $newVersion did not answer; the old n8n is running again and pinned ($label runs)."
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
  Write-Progress-Line -Step 'nod' -Line "Building Nod $($newer.Version)..."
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
  $manualFile = Get-ManualFlag
  $manual = Test-Path -LiteralPath $manualFile
  $choice = ''
  if ($manual) {
    # Started by hand: do not wait for the night's idle time; ask the owner first.
    Write-Progress-Line -Step 'restart' -Line 'My Agent will restart. Now or tonight?' -Question 'My Agent will restart. Now or tonight?'
    $choiceFile = Get-RestartChoiceFile
    $untilChoice = (Get-Date).AddSeconds([Math]::Max(1, $RestartAskSeconds))
    while ($true) {
      if (Test-Path -LiteralPath $choiceFile) {
        $choice = (Get-Content -LiteralPath $choiceFile -Raw)
        if ($choice) { $choice = $choice.Trim().ToLower() }
        break
      }
      if ((Get-Date) -ge $untilChoice) { break }
      Start-Sleep -Milliseconds 250
    }
    Remove-Item -LiteralPath $choiceFile -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $manualFile -ErrorAction SilentlyContinue
  }
  if ($choice -ne 'now') {
    $waitUntil = (Get-Date).AddSeconds($BusyWaitSeconds)
    while (Test-WindowBusy) {
      if ((Get-Date) -ge $waitUntil) {
        return "My Agent was in use or a sign-in window was open; the update to Nod $($newer.Version) waits for the next night."
      }
      Start-Sleep -Seconds ([Math]::Max(1, $BusyPollSeconds))
    }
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

$script:ProgressLines = @()
function Write-Progress-Line {
  param([string]$Step, [string]$Line, [bool]$Done = $false, [string]$Question = '')
  $cleanLine = (One-Line $Line)
  $script:ProgressLines = @($script:ProgressLines + $cleanLine)
  $record = [ordered]@{
    at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    step = $Step
    line = $cleanLine
    done = $Done
    question = $Question
    lines = @($script:ProgressLines)
  }
  $json = ($record | ConvertTo-Json -Compress)
  foreach ($file in $ProgressFiles) {
    try {
      $dir = Split-Path $file -Parent
      if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
      if ($dir) { [IO.File]::WriteAllText($file, $json + "`n") }
    } catch {}
  }
}

function Get-ManualFlag {
  return (Join-Path $UserDataDir 'update-manual.flag')
}

function Get-RestartChoiceFile {
  return (Join-Path $UserDataDir 'update-restart-choice')
}

function Write-Result {
  param([string]$Message, [string]$N8nVersion, [string]$NewestN8n = '')
  $nodVersion = Get-InstalledVersion
  $record = [ordered]@{
    at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    myAgent = $nodVersion
    nod = $nodVersion
    n8n = $N8nVersion
    n8nNewest = $NewestN8n
    result = (One-Line $Message)
  }
  $line = ($record | ConvertTo-Json -Compress)
  [IO.File]::WriteAllText($ResultFile, $line + "`n")
  # The app shows this one in Settings, About. It lies with the user data, because
  # a new install replaces the program folder.
  if (Test-Path -LiteralPath $UserDataDir) {
    try {
      [IO.File]::WriteAllText((Join-Path $UserDataDir 'update-result.json'), $line + "`n")
    } catch {}
  }
  return $line
}

Write-Progress-Line -Step 'start' -Line 'Checking...'
$backupStatus = Get-PreUpdateBackupStatus
if ($backupStatus) {
  Write-Progress-Line -Step 'backup' -Line $backupStatus
  try {
    $statusRecord = [ordered]@{
      at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
      line = (One-Line $backupStatus)
    }
    $statusLine = ($statusRecord | ConvertTo-Json -Compress)
    if (Test-Path -LiteralPath $UserDataDir) {
      [IO.File]::WriteAllText((Join-Path $UserDataDir 'backup-before-update.json'), $statusLine + "`n")
    }
  } catch {}
}
$messages = @()
$n8nVersion = ''
$n8nNewest = ''
if (-not $SkipN8n) {
  try {
    $n8n = Update-N8n
    $n8nVersion = $n8n.Version
    if ($n8n.Newest) { $n8nNewest = $n8n.Newest }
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
$line = Write-Result -Message $summary -N8nVersion $n8nVersion -NewestN8n $n8nNewest
Write-Progress-Line -Step 'done' -Line $summary -Done $true
Write-Output $line
exit 0
