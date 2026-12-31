# Sets up, starts and updates My Agent on this PC. Safe to run again: it keeps existing keys and data.
param(
  [string]$Project = 'my-agent-nod',
  [int]$Port = 4310,
  [string]$N8nProject = 'my-agent',
  [int]$N8nPort = 5678,
  [string]$AppsProject = 'my-agent-apps',
  [int]$AppsPort = 4320,
  [string]$Images = '',
  [switch]$WithN8n,
  [switch]$Update,
  [switch]$Stop,
  [switch]$CopyKey,
  [switch]$Phone,
  [switch]$Remove,
  [switch]$Quiet
)
$ErrorActionPreference = 'Stop'
# The installer is a 32-bit program and starts this in a 32-bit window, where ProgramFiles means "Program Files (x86)".
# Tailscale and Docker were then not found, and the phone's address was lost.
if ($env:ProgramW6432) { $env:ProgramFiles = $env:ProgramW6432 }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$nod = Join-Path $root 'nod'
$envFile = Join-Path $root '.env'
$bundle = Join-Path $root 'nod.tar.gz'
$bundleVersion = (Get-Content (Join-Path $root 'nod.version') -Raw).Trim()
$skipFile = Join-Path $root 'skipped-versions.txt'
$n8nFile = Join-Path $root 'n8n-compose.yml'
$n8nMark = Join-Path $root 'n8n.enabled'
$n8nPinned = Join-Path $root 'n8n.pinned'
$appsFile = Join-Path $root 'miniapps\compose.yml'
$appsKeyFile = Join-Path $root 'my-apps.key'
$skillMark = Join-Path $root 'n8n-skill.installed'
$nameMark = Join-Path $root 'name-rule.installed'
$tailscale = "$env:ProgramFiles\Tailscale\tailscale.exe"
$taskName = if ($Project -eq 'my-agent-nod') { 'My Agent update' } else { "My Agent update ($Project)" }
# Already on every PC that runs Nod: its compose file uses it.
$helper = 'node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20'

function Say($text) { Write-Host "`n$text" -ForegroundColor Cyan }
function Finish($code) {
  if (-not $Quiet) { Read-Host "`nPress Enter to close this window" | Out-Null }
  exit $code
}
function Fail($text) { Write-Host "`n$text" -ForegroundColor Yellow; Finish 1 }
function Assert-Native($text) { if ($LASTEXITCODE -ne 0) { throw $text } }
function Test-Docker { cmd /c 'docker info >nul 2>nul'; return $LASTEXITCODE -eq 0 }
function Read-Setting($name) {
  return @(Get-Content $envFile | Where-Object { $_ -like "$name=*" })[-1] -replace "^$name=", ''
}
function Set-Setting($name, $value) {
  $lines = @(Get-Content $envFile | Where-Object { $_ -notlike "$name=*" }) + "$name=$value"
  [IO.File]::WriteAllText($envFile, ($lines -join "`n") + "`n")
}
function Protect-Key($file) {
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  icacls $file /inheritance:r /grant:r "*${me}:F" | Out-Null
  if ($LASTEXITCODE -ne 0) { Remove-Item $file; throw 'Could not protect the key file.' }
}
function New-Bytes($count) {
  $bytes = New-Object byte[] $count
  $random = [Security.Cryptography.RandomNumberGenerator]::Create()
  $random.GetBytes($bytes); $random.Dispose()
  return , $bytes
}
function New-Hex { return -join ((New-Bytes 32) | ForEach-Object { $_.ToString('x2') }) }
function Invoke-Nod { docker compose --file "$nod\deployment\self-host\compose.yaml" --env-file $envFile @args }
function Invoke-N8n { docker compose --file $n8nFile --project-name $N8nProject @args }
function Invoke-Apps {
  # My apps gets only a fingerprint of the phone's key, never the key.
  $sha = [Security.Cryptography.SHA256]::Create()
  $env:PHONE_KEY_SHA256 = -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes((Read-Setting NOD_AUTH_TOKEN))) | ForEach-Object { $_.ToString('x2') })
  $sha.Dispose()
  $env:MCP_KEY = (Get-Content $appsKeyFile -Raw).Trim()
  $env:MY_APPS_PORT = $AppsPort
  # The address the phone uses, for connecting OpenRouter with one tap.
  $env:NOD_PUBLIC_URL = Get-Address
  try { docker compose --file $appsFile --project-name $AppsProject @args } finally { Remove-Item Env:PHONE_KEY_SHA256, Env:MCP_KEY, Env:MY_APPS_PORT, Env:NOD_PUBLIC_URL }
}
function Test-Port($number) {
  return [bool](Get-NetTCPConnection -LocalPort $number -State Listen -ErrorAction SilentlyContinue)
}
function Get-NodVersion {
  $file = Join-Path $nod '.version'
  if (Test-Path $file) { return [version](Get-Content $file -Raw).Trim() }
}
function Expand-Nod($archive, $version, $target) {
  if (Test-Path $target) { Remove-Item $target -Recurse -Force }
  New-Item -ItemType Directory $target | Out-Null
  & "$env:SystemRoot\System32\tar.exe" -xzf $archive -C $target --strip-components=1
  Assert-Native 'Could not unpack My Agent.'
  Set-Content (Join-Path $target '.version') $version -Encoding ascii
}
function Get-Volumes($project_) { return @(docker volume ls --quiet --filter "label=com.docker.compose.project=$project_") }
function Copy-Volume($from, $to) {
  docker run --rm --network none --volume "${from}:/from:ro" --volume "${to}:/to" --entrypoint sh $helper -c 'find /to -mindepth 1 -delete && cp -a /from/. /to/'
  Assert-Native "Could not copy $from."
}
function Backup-Data($project_) { foreach ($v in Get-Volumes $project_) { Copy-Volume $v ($v -replace "^${project_}_", "$project_-backup_") } }
function Restore-Data($project_) { foreach ($v in Get-Volumes $project_) { Copy-Volume ($v -replace "^${project_}_", "$project_-backup_") $v } }
function Get-Address { return (Read-Setting NOD_PUBLIC_URL).Replace('${PORT}', (Read-Setting PORT)).TrimEnd('/') }
function Get-Nod($path, $send, $method = 'Post') {
  # Nod answers only to its own address, also when it is asked from this PC.
  $headers = @{ Authorization = "Bearer $(Read-Setting NOD_AUTH_TOKEN)"; Host = ([uri](Get-Address)).Authority }
  $request = @{ Uri = "http://localhost:$(Read-Setting PORT)/api/$path"; Headers = $headers; TimeoutSec = 30 }
  if ($send) { $request += @{ Method = $method; ContentType = 'application/json'; Body = ($send | ConvertTo-Json -Compress) } }
  return Invoke-RestMethod @request
}
function Test-Skipped($version) { return (Test-Path $skipFile) -and @(Get-Content $skipFile) -contains $version }
function Test-Busy { return [bool]@((Get-Nod 'state').turns | Where-Object { $_.status -in 'running', 'queued' }) }
function Build-Nod($folder) {
  # A slow connection often fails once. Finished steps are kept, so another try is short.
  foreach ($try in 1..4) {
    docker compose --file "$folder\deployment\self-host\compose.yaml" --env-file $envFile build | Out-Host
    if ($LASTEXITCODE -eq 0) { return }
    if ($try -lt 4) { Say 'A download failed. Trying again...'; Start-Sleep 15 }
  }
  throw 'My Agent could not be prepared. Check the internet connection, then try again. It continues where it stopped.'
}
function Start-Nod {
  Invoke-Nod up --detach --no-build --wait --wait-timeout 300 | Out-Host
  Assert-Native 'My Agent did not start.'
  # The phone app needs these, so a version without them counts as broken.
  $state = Get-Nod 'state'; $models = Get-Nod 'models'
  foreach ($name in 'threadId', 'messages', 'turns', 'tasks') { if ($state.PSObject.Properties.Name -notcontains $name) { throw "This version has no $name for the phone app." } }
  if ($models.PSObject.Properties.Name -notcontains 'connections') { throw 'This version has no model list for the phone app.' }
}
function Update-Nod($archive, $version) {
  $new = Join-Path $root 'nod-new'; $old = Join-Path $root 'nod-old'
  $before = Get-NodVersion; $oldTag = Read-Setting NOD_IMAGE_TAG
  Say "Preparing version $version. My Agent keeps working meanwhile..."
  Expand-Nod $archive $version $new
  $tag = "my-agent-$version"
  # The shell setting wins over the key file for this one build.
  $env:NOD_IMAGE_TAG = $tag
  try { Build-Nod $new } finally { Remove-Item Env:NOD_IMAGE_TAG }
  if (Test-Busy) { Say 'My Agent is working on something. The update waits until next time.'; return }

  Say 'Copying your data, then switching...'
  Invoke-Nod down | Out-Host
  Assert-Native 'My Agent could not be stopped for the update.'
  $copied = $false
  try {
    Backup-Data $Project; $copied = $true
    if (Test-Path $old) { Remove-Item $old -Recurse -Force }
    Move-Item $nod $old; Move-Item $new $nod
    Set-Setting NOD_IMAGE_TAG $tag
    Start-Nod
  } catch {
    $reason = $_.Exception.Message
    Say "Version $version did not work ($reason). Going back to $before..."
    if (Test-Path $old) {
      Invoke-Nod down | Out-Host
      Remove-Item $nod -Recurse -Force; Move-Item $old $nod
    }
    Set-Setting NOD_IMAGE_TAG $oldTag
    if ($copied) { Restore-Data $Project }
    Add-Content $skipFile "$version"
    Start-Nod
    Say "Version $before is running again with your data."
    return
  }
  if (Test-Path $old) { Remove-Item $old -Recurse -Force }
  if ($oldTag -like 'my-agent-*' -and $oldTag -ne $tag) { 'nod-server', 'nod-browser', 'nod-workspace' | ForEach-Object { cmd /c "docker image rm ${_}:$oldTag >nul 2>nul" } }
  Say "My Agent is now on version $version."
}
function Update-N8n {
  if (Test-Path $n8nPinned) { return }
  $container = Invoke-N8n ps --quiet n8n
  if (-not $container) { return }
  $current = docker inspect --format '{{.Image}}' $container
  Invoke-N8n pull --quiet | Out-Host
  Assert-Native 'n8n could not be downloaded.'
  if ((docker image inspect --format '{{.Id}}' 'n8nio/n8n:stable') -eq $current) { return }
  Say 'Updating n8n...'
  docker tag $current 'n8nio/n8n:my-agent-previous'
  Invoke-N8n down | Out-Host
  Backup-Data $N8nProject
  try { Start-N8n } catch {
    Say 'The new n8n did not work. Going back...'
    Invoke-N8n down | Out-Host
    Restore-Data $N8nProject
    Set-Content $n8nPinned 'n8nio/n8n:my-agent-previous' -Encoding ascii
    $env:N8N_IMAGE = 'n8nio/n8n:my-agent-previous'
    Start-N8n
  }
}
function Start-N8n {
  Invoke-N8n up --detach | Out-Host
  Assert-Native 'n8n did not start.'
  $until = (Get-Date).AddMinutes(3)
  while ($true) {
    try { if ((Invoke-RestMethod "http://localhost:$N8nPort/healthz/readiness" -TimeoutSec 5).status -eq 'ok') { return } } catch {}
    if ((Get-Date) -gt $until) { throw 'n8n did not answer.' }
    Start-Sleep 3
  }
}

function Start-Apps {
  if (-not (Test-Path $appsKeyFile)) {
    [IO.File]::WriteAllText($appsKeyFile, '')
    Protect-Key $appsKeyFile
    [IO.File]::WriteAllText($appsKeyFile, (New-Hex))
  }
  # Stopped first, so that the copy is complete and new program files are used.
  Invoke-Apps down | Out-Host
  Assert-Native 'My apps could not be stopped.'
  if (Get-Volumes $AppsProject) { Backup-Data $AppsProject }
  Invoke-Apps up --detach --wait --wait-timeout 120 | Out-Host
  Assert-Native 'My apps did not start.'
  $endpoint = "http://host.docker.internal:$AppsPort/mcp"
  $known = @(Get-Nod 'apps' | ForEach-Object { $_ } | Where-Object { $_.status -eq 'connected' -and $_.accessPaths.endpoint -contains $endpoint })
  if (-not $known) {
    $setup = Get-Nod 'apps/mcp' @{ name = 'My apps'; endpoint = $endpoint; auth = 'bearer' }
    Get-Nod "apps/discovery/$($setup.id)/complete" @{ token = (Get-Content $appsKeyFile -Raw).Trim(); accountName = 'This PC' } | Out-Null
  }
  Share-Apps
}
function Add-NameRule {
  # Once only, added below the owner's own rules. Plain ASCII, as above.
  if (Test-Path $nameMark) { return }
  $rules = "$((Get-Nod 'preferences').rules)".Trim()
  if ($rules -notlike '*My rules for names:*') {
    $name = [IO.File]::ReadAllText((Join-Path $root 'assistant\name-rule.txt')).Trim()
    Get-Nod 'preferences' @{ rules = "$rules`n`n$name".Trim() } 'Patch' | Out-Null
  }
  New-Item -ItemType File $nameMark | Out-Null
}
function Add-N8nSkill {
  # Once only: what the owner changes or deletes afterwards stays that way.
  if ((Test-Path $skillMark) -or -not (Test-Path $n8nMark)) { return }
  # These two texts must stay plain ASCII: Windows PowerShell sends other letters broken.
  $skill = [IO.File]::ReadAllText((Join-Path $root 'assistant\n8n-skill.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json
  if (@((Get-Nod 'memory').skills | ForEach-Object { $_.name }) -notcontains 'build-it-in-n8n') {
    Get-Nod 'memory/skills' @{ title = $skill.title; description = $skill.description; body = $skill.body } | Out-Null
  }
  $rules = "$((Get-Nod 'preferences').rules)".Trim()
  $name = [IO.File]::ReadAllText((Join-Path $root 'assistant\name-rule.txt')).Trim()
  if (-not $rules -or $rules -eq $name) {
    $n8n = [IO.File]::ReadAllText((Join-Path $root 'assistant\n8n-rule.txt')).Trim()
    Get-Nod 'preferences' @{ rules = "$n8n`n`n$rules".Trim() } 'Patch' | Out-Null
  }
  New-Item -ItemType File $skillMark | Out-Null
}
function Share-Apps {
  # The phone reaches My apps at the same private address, under /my-apps.
  $address = Get-Address
  if ($address -notlike 'https://*.ts.net' -or -not (Test-Path $tailscale)) { return }
  $served = & $tailscale serve status --json | Out-String | ConvertFrom-Json
  $current = $served.Web."$(([uri]$address).Host):443".Handlers.'/my-apps'.Proxy
  if ($current -eq "http://127.0.0.1:$AppsPort") { return }
  if ($current) { throw 'Tailscale already shares something else at /my-apps.' }
  & $tailscale serve --bg --set-path /my-apps "http://127.0.0.1:$AppsPort" | Out-Host
  Assert-Native 'Tailscale could not open the address for My apps.'
}

function Connect-Phone {
  if (-not (Test-Path $envFile) -or -not (Test-Docker) -or -not (Invoke-Nod ps --status running --quiet server)) { Fail 'My Agent is not running. Open "Start My Agent" first.' }
  if (-not (Test-Path $tailscale)) {
    Say 'Your phone reaches this PC through Tailscale, a private encrypted network between your own devices. It needs a Tailscale account, which is free for personal use.'
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
      Start-Process 'https://tailscale.com/download/windows'
      Fail 'Install Tailscale from the page that opened, then open "Connect phone" again.'
    }
    if ((Read-Host 'Download and install Tailscale now? (y/n)') -notmatch '^y') { Fail 'Nothing was changed.' }
    winget install --exact --id Tailscale.Tailscale --source winget
    if (-not (Test-Path $tailscale)) { Fail 'Tailscale was not installed. See the message above, then try again.' }
  }
  $status = & $tailscale status --json | Out-String | ConvertFrom-Json
  if ($status.BackendState -ne 'Running') {
    Say 'Sign in to Tailscale with the link below, then come back to this window.'
    & $tailscale up
    Assert-Native 'Tailscale is not signed in.'
    $status = & $tailscale status --json | Out-String | ConvertFrom-Json
  }
  $name = "$($status.Self.DNSName)".TrimEnd('.')
  if ($name -notlike '*.ts.net') { throw 'Tailscale gave this PC no name. Turn on MagicDNS in the Tailscale settings.' }
  $address = "https://$name"; $port = Read-Setting PORT; $before = Get-Address

  $served = & $tailscale serve status --json | Out-String | ConvertFrom-Json
  $current = $served.Web."${name}:443".Handlers.'/'.Proxy
  if ($served.Web."${name}:443" -and $current -ne "http://127.0.0.1:$port") { throw 'Tailscale already shares something else from this PC. Turn that off first with: tailscale serve reset' }
  if (-not $current) {
    Say 'Opening the private address. If a link appears below, open it and allow HTTPS.'
    & $tailscale serve --bg $port
    Assert-Native 'Tailscale could not open the private address.'
  }
  if ($before -ne $address) {
    if (Test-Busy) { throw 'My Agent is working on something. Try again when it is done.' }
    Say 'Switching My Agent to its private address...'
    Set-Setting NOD_PUBLIC_URL $address
    try {
      Start-Nod
      $until = (Get-Date).AddMinutes(3)
      while ($true) {
        try { Invoke-RestMethod "$address/api/state" -Headers @{ Authorization = "Bearer $(Read-Setting NOD_AUTH_TOKEN)" } -TimeoutSec 30 | Out-Null; break } catch { if ((Get-Date) -gt $until) { throw } }
        Start-Sleep 5
      }
    } catch {
      Set-Setting NOD_PUBLIC_URL $before
      Start-Nod
      throw "The private address did not work, so everything is as it was. $($_.Exception.Message)"
    }
  }
  if (Test-Path $appsKeyFile) { try { Invoke-Apps up --detach --wait --wait-timeout 120 | Out-Host; Share-Apps } catch { Write-Host "$($_.Exception.Message) The rest of My Agent works without it." -ForegroundColor Yellow } }
  Say "On your phone:
  1. Install Tailscale from the Play Store and sign in with the same account.
  2. Open My Agent and tap ""Scan the code on your PC""."
  Write-Host "`nThis code holds your access key. Do not share or photograph it.`n" -ForegroundColor Yellow
  [Console]::OutputEncoding = [Text.Encoding]::UTF8
  $code = [ordered]@{ app = 'my-agent'; v = 1; address = $address; token = (Read-Setting NOD_AUTH_TOKEN) } | ConvertTo-Json -Compress
  $code | docker run --rm --interactive --network none --volume "$(Join-Path $root 'qr'):/qr:ro" $helper node /qr/show.mjs | ForEach-Object { Write-Host $_ -ForegroundColor White -BackgroundColor Black }
  Assert-Native 'The code could not be drawn.'
  Write-Host "`nOn this PC, My Agent is now at $address"
}

# Settings from the shell would silently win over the key file.
'NOD_AUTH_TOKEN', 'NOD_VAULT_KEY', 'NOD_POSTGRES_PASSWORD', 'NOD_IMAGE_TAG', 'NOD_PUBLIC_URL', 'NOD_BIND_ADDRESS',
'DATABASE_URL', 'PORT', 'COMPOSE_PROJECT_NAME', 'COMPOSE_FILE', 'COMPOSE_PROFILES' |
  ForEach-Object { Remove-Item "Env:$_" -ErrorAction SilentlyContinue }
$env:NOD_ENV_FILE = $envFile
$env:N8N_PORT = $N8nPort
if (Test-Path $n8nPinned) { $env:N8N_IMAGE = (Get-Content $n8nPinned -Raw).Trim() }
$env:Path += ";$env:ProgramFiles\Docker\Docker\resources\bin;$env:LOCALAPPDATA\Programs\DockerDesktop\resources\bin"
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$lock = New-Object Threading.Mutex($false, "Local\MyAgentSetup-$Project")
try {
  if ($CopyKey) {
    if (-not (Test-Path $envFile)) { Fail 'My Agent is not set up yet. Open "Start My Agent" first.' }
    Read-Setting NOD_AUTH_TOKEN | Set-Clipboard
    Write-Host 'The access key is on the clipboard. Treat it like a password.'
    Finish 0
  }
  try { $free = $lock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $free = $true }
  if (-not $free) { Fail 'My Agent is already being set up or updated. Try again in a few minutes.' }

  if ($Phone) { Connect-Phone; Read-Host "`nPress Enter when the phone is connected" | Out-Null; Clear-Host; exit 0 }

  if ($Stop -or $Remove) {
    $verb = if ($Remove) { 'down' } else { 'stop' }
    if ((Test-Path $envFile) -and (Get-Command docker -ErrorAction SilentlyContinue) -and (Test-Docker)) {
      Invoke-Nod $verb
      if (Test-Path $n8nMark) { Invoke-N8n $verb }
      if (Test-Path $appsKeyFile) { Invoke-Apps $verb }
    }
    if ($Remove) { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue }
    Write-Host "`nMy Agent is off. Its data is still on this PC."
    if ($Remove) { exit 0 }
    Finish 0
  }

  if ($Update) {
    Start-Transcript (Join-Path $root 'update.log') | Out-Null
    # An agent that the owner turned off stays off.
    if (-not (Test-Path $envFile) -or -not (Test-Docker) -or -not (Invoke-Nod ps --status running --quiet server)) { Write-Host 'My Agent is off, so nothing was updated.'; exit 0 }
    $latest = (Invoke-RestMethod 'https://api.github.com/repos/n8n-io/nod/releases/latest' -Headers @{ 'User-Agent' = 'installer' }).tag_name
    if ($latest -notmatch '^nod-v(\d+\.\d+\.\d+)$') { throw "Unexpected version name: $latest" }
    $version = $Matches[1]
    if ([version]$version -gt (Get-NodVersion) -and -not (Test-Skipped $version)) {
      $archive = Join-Path $root 'nod-download.tar.gz'
      $ProgressPreference = 'SilentlyContinue'
      Invoke-WebRequest "https://codeload.github.com/n8n-io/nod/tar.gz/refs/tags/$latest" -OutFile $archive -UseBasicParsing
      try { Update-Nod $archive $version } finally { Remove-Item $archive -ErrorAction SilentlyContinue }
    } else { Write-Host "My Agent $(Get-NodVersion) is up to date." }
    if (Test-Path $n8nMark) { Update-N8n }
    if (Test-Path $appsKeyFile) { Start-Apps }
    exit 0
  }

  Write-Host 'My Agent setup. The first run downloads several gigabytes. Please leave this window open.'
  if ([Environment]::OSVersion.Version.Build -lt 19045) { Fail 'My Agent needs Windows 10 22H2 or Windows 11.' }

  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Say 'My Agent runs inside Docker Desktop, which is not on this PC.'
    if ($Quiet) { Fail 'Install Docker Desktop, then run this again.' }
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
      Start-Process 'https://www.docker.com/products/docker-desktop/'
      Fail 'Install Docker Desktop from the page that opened, restart Windows, then open "Start My Agent" from the Start menu.'
    }
    if ((Read-Host 'Download and install Docker Desktop from Docker now? (y/n)') -notmatch '^y') { Fail 'Nothing was installed.' }
    winget install --exact --id Docker.DockerDesktop --source winget
    if ($LASTEXITCODE -ne 0) { Fail 'Docker Desktop was not installed. See the message above, then try again.' }
    Fail 'Almost there: restart Windows, open Docker Desktop once and accept its terms, then open "Start My Agent" from the Start menu.'
  }
  if (-not (Test-Docker)) {
    Say 'Starting Docker Desktop...'
    $app = "$env:ProgramFiles\Docker\Docker\Docker Desktop.exe", "$env:LOCALAPPDATA\Programs\DockerDesktop\Docker Desktop.exe" |
      Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($app) { Start-Process $app }
    $until = (Get-Date).AddMinutes(5)
    while (-not (Test-Docker)) {
      if ((Get-Date) -gt $until) { Fail 'Docker Desktop did not start. Open it, follow what it asks, then open "Start My Agent" again.' }
      Start-Sleep 3
    }
  }
  $engine = (docker version --format '{{.Server.Os}} {{.Server.APIVersion}}') -split ' '
  if ($engine[0] -ne 'linux') { Fail 'Docker Desktop is set to Windows containers. Switch it to Linux containers, then try again.' }
  if ([version]$engine[1] -lt [version]'1.44') { Fail 'Docker Desktop is too old. Update it, then try again.' }

  if (-not (Test-Path $envFile)) {
    $container = @(docker ps --all --quiet --filter "label=com.docker.compose.project=$Project" --filter 'label=com.docker.compose.service=server')[0]
    if ($container) {
      # Another copy of My Agent already runs here: take over its key and data.
      $theirs = (docker inspect --format '{{json .Config.Labels}}' $container | ConvertFrom-Json).'com.docker.compose.project.environment_file'
      if (-not $theirs -or -not (Test-Path $theirs)) { Fail 'My Agent is already on this PC, but its key file was not found. A new key could not open its data.' }
      Say "My Agent is already on this PC, in $(Split-Path -Parent $theirs)."
      if (-not $Quiet -and (Read-Host 'Continue with it here, and keep its key, memory and connections? (y/n)') -notmatch '^y') { Fail 'Nothing was changed.' }
      Copy-Item $theirs $envFile
      Protect-Key $envFile
    } else {
      if (docker volume ls --quiet --filter "name=^${Project}_") { Fail "My Agent's data is on this PC, but its key file is not. Copy the old .env file to $root. A new key could not open that data." }
      if (Test-Port $Port) { Fail "Another program uses port $Port. Close it, then try again." }
      if ((Get-PSDrive $env:SystemDrive[0]).Free -lt 20GB) { Fail 'My Agent needs at least 20 GB of free disk space.' }
      Say 'Creating new private keys for this PC...'
      [IO.File]::WriteAllText($envFile, '')
      Protect-Key $envFile
      $values = [ordered]@{
        COMPOSE_PROJECT_NAME  = $Project
        PORT                  = $Port
        NOD_BIND_ADDRESS      = '127.0.0.1'
        NOD_PUBLIC_URL        = "http://localhost:$Port"
        NOD_AUTH_TOKEN        = New-Hex
        NOD_VAULT_KEY         = [Convert]::ToBase64String((New-Bytes 32))
        NOD_POSTGRES_PASSWORD = New-Hex
        NOD_ANALYTICS_ENABLED = 'false'
        NOD_SERVER_MEMORY     = '2g'
        NOD_BROWSER_MEMORY    = '2g'
        NOD_WORKSPACE_MEMORY  = '2g'
      }
      foreach ($name in $values.Keys) { Set-Setting $name $values[$name] }
    }
  }

  if ((Get-Address) -like '*.ts.net' -and -not (Test-Path $tailscale)) {
    Say 'Tailscale is gone from this PC, so My Agent goes back to its local address.'
    Set-Setting NOD_PUBLIC_URL "http://localhost:$(Read-Setting PORT)"
  }
  $have = Get-NodVersion
  if ($have -and $have -lt [version]$bundleVersion -and -not (Test-Skipped $bundleVersion)) {
    Start-Nod
    Update-Nod $bundle $bundleVersion
  } else {
    if (-not $have) { Expand-Nod $bundle $bundleVersion $nod }
    $tag = "my-agent-$(Get-NodVersion)"
    Set-Setting NOD_IMAGE_TAG $tag
    if ('nod-server', 'nod-browser', 'nod-workspace' | Where-Object { -not (docker images --quiet "${_}:$tag") }) {
      $expected = Join-Path $root 'images.sha256'
      if ($Images -and (Test-Path $Images) -and (Test-Path $expected) -and $env:PROCESSOR_ARCHITECTURE -eq 'AMD64') {
        Say 'Loading the ready-made parts...'
        if ((Get-FileHash $Images -Algorithm SHA256).Hash -ne (Get-Content $expected -Raw).Trim()) { Fail "$Images is damaged or belongs to another version. Copy it again, or remove it to download the parts." }
        docker load --input $Images
        Assert-Native "$Images could not be loaded."
      } else {
        Say 'Building My Agent. This takes about 10 to 30 minutes, only the first time...'
        Build-Nod $nod
      }
    }
    Say 'Starting My Agent...'
    Start-Nod
  }

  if ($WithN8n -and -not (Test-Path $n8nMark)) {
    $ours = docker ps --quiet --filter "label=com.docker.compose.project=$N8nProject" --filter 'label=com.docker.compose.service=n8n'
    if (-not $ours -and (Test-Port $N8nPort)) { Write-Host "n8n was skipped: another program uses port $N8nPort." -ForegroundColor Yellow }
    else { New-Item -ItemType File $n8nMark | Out-Null }
  }
  if (Test-Path $n8nMark) {
    Say 'Starting n8n...'
    # An n8n that was here before gets the same copy-first update as every night.
    try { if ($ours) { Update-N8n } else { Start-N8n } } catch { Write-Host "$($_.Exception.Message) My Agent works without it." -ForegroundColor Yellow }
  }

  Say 'Starting My apps...'
  try { Start-Apps } catch { Write-Host "$($_.Exception.Message) My Agent works without it. Open ""Start My Agent"" to try again." -ForegroundColor Yellow }
  try { Add-N8nSkill } catch { Write-Host "The assistant did not get its n8n skill: $($_.Exception.Message) Open ""Start My Agent"" to try again." -ForegroundColor Yellow }
  try { Add-NameRule } catch { Write-Host "The assistant did not get its name rule: $($_.Exception.Message)" -ForegroundColor Yellow }

  $arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$root\setup.ps1`" -Update -Quiet -Project $Project -N8nProject $N8nProject -N8nPort $N8nPort -AppsProject $AppsProject -AppsPort $AppsPort"
  try {
    Register-ScheduledTask -TaskName $taskName -Force -Description 'Keeps My Agent on the latest version.' `
      -Action (New-ScheduledTaskAction -Execute "$PSHOME\powershell.exe" -Argument $arguments) `
      -Trigger (New-ScheduledTaskTrigger -Daily -At '04:00') `
      -Settings (New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 3)) | Out-Null
  } catch {
    # A task made by a setup that ran as administrator cannot be replaced from here. It starts this same file, so it still works.
    if (-not (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue)) { Write-Host "The nightly update could not be set up: $($_.Exception.Message) My Agent works without it." -ForegroundColor Yellow }
  }

  $address = Get-Address
  Write-Host "`nMy Agent $(Get-NodVersion) is ready at $address. It checks for a new version every day." -ForegroundColor Green
  Write-Host 'To use it from your phone, open "Connect phone" in the Start menu.'
  if (-not $Quiet) {
    Read-Setting NOD_AUTH_TOKEN | Set-Clipboard
    Write-Host 'Its access key is on the clipboard. Paste it in the page that opens, and treat it like a password.'
    Start-Process $address
  }
  Finish 0
} catch {
  Fail "My Agent stopped: $($_.Exception.Message)"
}
