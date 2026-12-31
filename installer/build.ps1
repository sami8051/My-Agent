# Builds dist\My-Agent-Setup.exe. With -Images it also saves the ready-made parts next to it,
# which lets another PC skip the long first build.
# -Apps: another copy of the My apps service, while the one in the project is being changed.
param([switch]$Images, [string]$Apps = '')
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$nod = Join-Path $here '..\nod'
$stage = Join-Path $here 'stage'
$dist = Join-Path $here 'dist'
if (-not $Apps) { $Apps = Join-Path $here '..\miniapps' }
$version = '0.11.4'
$tag = "my-agent-$version"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force $stage, $dist | Out-Null

# Only committed files, so the key file and anything local can never get in.
$parts = 'LICENSE', 'NOTICE', '.dockerignore', 'Dockerfile.browser', 'Dockerfile.workspace', 'package.json', 'pnpm-lock.yaml',
'pnpm-workspace.yaml', 'tsconfig.json', 'vite.config.ts', 'index.html', 'patches', 'public', 'src', 'scripts',
'docs/src/content/docs', 'deployment/self-host', 'desktop/licenses', 'desktop/scripts'
git -C $nod archive --format=tar.gz --prefix=nod/ "--output=$stage\nod.tar.gz" "nod-v$version" $parts
if ($LASTEXITCODE -ne 0) { throw 'Could not read the Nod source.' }
if (& "$env:SystemRoot\System32\tar.exe" -tzf "$stage\nod.tar.gz" | Where-Object { $_ -match '/\.env$' }) { throw 'A key file got into the package.' }
Set-Content "$stage\nod.version" $version -Encoding ascii
Copy-Item "$here\setup.ps1", "$here\n8n-compose.yml" $stage
Copy-Item "$here\qr", "$here\assistant" $stage -Recurse
New-Item -ItemType Directory "$stage\miniapps" | Out-Null
'server.mjs', 'src', 'example', 'compose.yml' | ForEach-Object { Copy-Item "$Apps\$_" "$stage\miniapps" -Recurse }
Copy-Item "$here\brand\my-agent.ico" $stage

if ($Images) {
  $file = Join-Path $dist 'My-Agent-images.tar.gz'
  cmd /c "docker save nod-server:$tag nod-browser:$tag nod-workspace:$tag | `"$env:ProgramFiles\Git\usr\bin\gzip.exe`" -6 > `"$file`""
  if ($LASTEXITCODE -ne 0) { throw 'Could not save the ready-made parts.' }
}
if (Test-Path "$dist\My-Agent-images.tar.gz") {
  (Get-FileHash "$dist\My-Agent-images.tar.gz" -Algorithm SHA256).Hash | Set-Content "$stage\images.sha256" -Encoding ascii
}
& "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe" /Q "$here\my-agent.iss"
if ($LASTEXITCODE -ne 0) { throw 'Inno Setup failed.' }
Get-ChildItem $dist | Select-Object Name, @{ n = 'MB'; e = { [math]::Round($_.Length / 1MB, 1) } }
