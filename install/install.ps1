#requires -Version 5.1
<#
.SYNOPSIS
    Provon installer: CLI + Node server.
.DESCRIPTION
    Downloads and installs Provon to %USERPROFILE%\.provon by default.
    Usage: irm https://provon.dev/install.ps1 | iex
.PARAMETER Version
    Version to install (default: latest GitHub release).
.PARAMETER Prefix
    Install prefix (default: $env:USERPROFILE\.provon).
.PARAMETER DataDir
    Data directory (default: <Prefix>\data).
.PARAMETER Tarball
    Use local tarball instead of downloading.
.PARAMETER FromSource
    Build from source instead of downloading a release tarball.
.PARAMETER SourceRef
    Git ref to build from source (default: main; branch or tag).
.PARAMETER SourceDir
    Build from a local Provon checkout instead of downloading source.
.PARAMETER SkipChecksum
    Skip SHA256 verification.
.PARAMETER DryRun
    Print actions without executing.
.PARAMETER Yes
    Non-interactive mode.
#>
[CmdletBinding()]
param(
    [string]$Version = $env:PROVON_VERSION,
    [string]$Prefix = $env:PROVON_PREFIX,
    [string]$DataDir = $env:PROVON_DATA_DIR,
    [string]$Tarball = $env:PROVON_TARBALL,
    [switch]$FromSource = ($env:PROVON_FROM_SOURCE -eq '1'),
    [string]$SourceRef = $env:PROVON_SOURCE_REF,
    [string]$SourceDir = $env:PROVON_SOURCE_DIR,
    [switch]$SkipChecksum = ($env:PROVON_SKIP_CHECKSUM -eq '1'),
    [switch]$DryRun = ($env:PROVON_DRY_RUN -eq '1'),
    [switch]$Yes = ($env:PROVON_YES -eq '1')
)

$ErrorActionPreference = 'Stop'

# Defaults
if (-not $Prefix) { $Prefix = Join-Path $env:USERPROFILE '.provon' }
if (-not $DataDir) { $DataDir = Join-Path $Prefix 'data' }

# When piped from irm, the script is executed from memory (no PSCommandPath); switch to non-interactive mode.
if (-not $Yes -and -not $PSCommandPath) {
    $Yes = $true
}

$GITHUB_REPO = 'provon/provon'
$REQUIRED_NODE_MAJOR = 22

function Write-Log($Message) {
    Write-Host "==> $Message" -ForegroundColor Blue
}
function Write-Warn($Message) {
    Write-Host "==> $Message" -ForegroundColor Yellow
}
function Write-Err($Message) {
    Write-Host "==> $Message" -ForegroundColor Red
}

function Test-CommandExists($Name) {
    return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Get-Platform {
    $os = 'windows'
    $arch = switch ($env:PROCESSOR_ARCHITECTURE) {
        'AMD64' { 'amd64' }
        'ARM64' { 'arm64' }
        default {
            if ($env:PROCESSOR_ARCHITECTURE -match '64') { 'amd64' }
            else { throw "Unsupported architecture: $($env:PROCESSOR_ARCHITECTURE)" }
        }
    }
    return @{ OS = $os; Arch = $arch }
}

function Resolve-InstallMode {
    # Assign the script-scoped parameter: a plain assignment here would be
    # function-local and Build-FromSource would read an empty SourceRef.
    if (-not $SourceRef) { $script:SourceRef = 'main' }

    if ($Tarball) {
        $script:InstallMode = 'tarball'
        return
    }
    if ($SourceDir) {
        if (-not (Test-Path (Join-Path $SourceDir 'package.json'))) {
            throw "--SourceDir does not look like a Provon checkout (missing package.json): $SourceDir"
        }
        $script:InstallMode = 'source-local'
        $script:Version = 'source-local'
        return
    }
    if ($FromSource) {
        $script:InstallMode = 'source'
        $script:Version = "source-$SourceRef"
        return
    }
    if ($Version) {
        $script:InstallMode = 'release'
        return
    }

    # Discover the latest formal release. A 404 (no releases yet) must not
    # abort the installer: fall back to a source build.
    Write-Log 'Resolving latest Provon release...'
    $url = "https://api.github.com/repos/$GITHUB_REPO/releases/latest"
    $body = $null
    try {
        $body = Invoke-HttpText $url
    } catch {
        $body = $null
    }
    $match = if ($body) { [regex]::Match($body, '"tag_name"\s*:\s*"v([^"]+)"') } else { $null }
    if ($match -and $match.Success) {
        $script:Version = $match.Groups[1].Value
        $script:InstallMode = 'release'
        Write-Log "Latest release: v$Version"
        return
    }

    Write-Warn "No formal GitHub Release found for $GITHUB_REPO."
    Write-Warn "Building from source ref '$SourceRef' (use -Version to pin a release)."
    $script:InstallMode = 'source'
    $script:Version = "source-$SourceRef"
}

function Build-FromSource {
    if ($DryRun) {
        $sourceLabel = if ($SourceDir) { $SourceDir } else { $SourceRef }
        Write-Host "    # source checkout: $sourceLabel"
        Write-Host '    corepack pnpm install --frozen-lockfile'
        Write-Host '    corepack pnpm --filter @provon/cli... build'
        Write-Host '    corepack pnpm --filter @provon/node-server... build'
        Write-Host "    Remove-Item `"$Prefix\cli`", `"$Prefix\node-server`" -Recurse -Force"
        Write-Host "    corepack pnpm --filter @provon/cli deploy --legacy --prod `"$Prefix\cli`""
        Write-Host "    corepack pnpm --filter @provon/node-server deploy --legacy --prod `"$Prefix\node-server`""
        Write-Host "    Copy-Item scripts\release\templates\bin\* `"$Prefix\bin`" -Recurse -Force"
        Write-Host "    Copy-Item scripts\release\templates\install\* `"$Prefix\install`" -Recurse -Force"
        return
    }

    $cleanupDir = $null
    try {
        if ($InstallMode -eq 'source-local') {
            $src = $SourceDir
            Write-Log "Building from local source: $src"
        } else {
            $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("provon-src-" + [Guid]::NewGuid().ToString())
            New-Item -ItemType Directory -Path $tmp -Force | Out-Null
            # Track the temp dir immediately so every failure path removes it.
            $cleanupDir = $tmp
            $zipPath = Join-Path $tmp 'provon-source.zip'
            $url = "https://github.com/$GITHUB_REPO/archive/$SourceRef.zip"
            Write-Log "Downloading source archive for $SourceRef..."
            Invoke-Download $url $zipPath
            Expand-Archive -Path $zipPath -DestinationPath $tmp -Force
            $src = (Get-ChildItem -Path $tmp -Directory | Select-Object -First 1).FullName
            if (-not $src -or -not (Test-Path (Join-Path $src 'package.json'))) {
                throw 'Downloaded source archive did not contain a Provon checkout'
            }
        }

        $nodeBin = if ($script:NodeBin) { $script:NodeBin } else { Install-NodeRuntime }
        $nodeDir = Split-Path $nodeBin -Parent
        $env:Path = "$nodeDir;$env:Path"

        Push-Location $src
        try {
            Invoke-Run { corepack pnpm install --frozen-lockfile }
            Invoke-Run { corepack pnpm --filter @provon/cli... build }
            Invoke-Run { corepack pnpm --filter @provon/node-server... build }

            New-Item -ItemType Directory -Path $Prefix -Force | Out-Null
            # pnpm deploy refuses a non-empty target; replace the previous
            # install's outputs so a re-run/upgrade does not fail.
            foreach ($deployDir in @((Join-Path $Prefix 'cli'), (Join-Path $Prefix 'node-server'))) {
                if (Test-Path $deployDir) {
                    Remove-Item $deployDir -Recurse -Force
                }
            }
            Invoke-Run { corepack pnpm --filter @provon/cli deploy --legacy --prod (Join-Path $Prefix 'cli') }
            Invoke-Run { corepack pnpm --filter @provon/node-server deploy --legacy --prod (Join-Path $Prefix 'node-server') }

            New-Item -ItemType Directory -Path (Join-Path $Prefix 'bin') -Force | Out-Null
            New-Item -ItemType Directory -Path (Join-Path $Prefix 'install') -Force | Out-Null
            Copy-Item -Path (Join-Path $src 'scripts\release\templates\bin\*') -Destination (Join-Path $Prefix 'bin') -Recurse -Force
            Copy-Item -Path (Join-Path $src 'scripts\release\templates\install\*') -Destination (Join-Path $Prefix 'install') -Recurse -Force
        } finally {
            Pop-Location
        }
    } finally {
        if ($cleanupDir -and (Test-Path $cleanupDir)) {
            Remove-Item $cleanupDir -Recurse -Force
        }
    }
    Write-Log 'Source build complete.'
}

function Get-CurlExe {
    # On Windows PowerShell 5.1 `curl` is an alias for Invoke-WebRequest and
    # rejects curl flags; only curl.exe is the real curl binary.
    return (Get-Command curl.exe -ErrorAction SilentlyContinue).Source
}

function Invoke-HttpText($Url) {
    $curlExe = Get-CurlExe
    if ($curlExe) {
        return ((& $curlExe -fsSL $Url 2>$null) -join "`n")
    }
    return (Invoke-WebRequest -Uri $Url -UseBasicParsing).Content
}

function Invoke-Download($Url, $Dst) {
    $dstDir = Split-Path $Dst -Parent
    if (-not (Test-Path $dstDir)) {
        New-Item -ItemType Directory -Path $dstDir -Force | Out-Null
    }
    $curlExe = Get-CurlExe
    if ($curlExe) {
        & $curlExe -fsSL "$Url" -o "$Dst"
    } else {
        Invoke-WebRequest -Uri $Url -OutFile $Dst -UseBasicParsing
    }
}

function Get-ProvonTarball {
    if ($Tarball) {
        $script:TarballPath = $Tarball
        $script:ChecksumPath = ''
        return
    }

    $asset = "provon-$Version-windows-$($platform.Arch).zip"
    $base = "https://github.com/$GITHUB_REPO/releases/download/v$Version"
    $script:TarballUrl = "$base/$asset"
    $script:ChecksumUrl = "$base/$asset.sha256"

    $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("provon-install-" + [Guid]::NewGuid().ToString())
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    $script:TempDir = $tmp
    $script:TarballPath = Join-Path $tmp $asset
    $script:ChecksumPath = Join-Path $tmp "$asset.sha256"

    Write-Log "Downloading $asset..."
    Invoke-Run { Invoke-Download $script:TarballUrl $script:TarballPath }

    if (-not $SkipChecksum) {
        Write-Log 'Downloading checksum...'
        Invoke-Run { Invoke-Download $script:ChecksumUrl $script:ChecksumPath }
    }
}

function Confirm-Checksum {
    if ($SkipChecksum -or -not $ChecksumPath) { return }
    if ($DryRun) {
        Write-Host '    # would verify the downloaded SHA256 checksum'
        return
    }
    Write-Log 'Verifying SHA256 checksum...'
    $expected = (Get-Content $ChecksumPath -Raw).Trim().Split()[0]
    $actual = (Get-FileHash $TarballPath -Algorithm SHA256).Hash.ToLower()
    if ($expected -ne $actual) {
        throw "Checksum mismatch: expected $expected, got $actual"
    }
}

function Invoke-Run([scriptblock]$Script) {
    if ($DryRun) {
        Write-Host "    $($Script.ToString().Trim())"
        return
    }
    & $Script
    if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
        throw "Command failed with exit code $LASTEXITCODE"
    }
}

function Find-Node {
    if (Test-CommandExists 'node') {
        $verString = node --version 2>$null
        $m = [regex]::Match($verString, 'v?(\d+)')
        if ($m.Success) {
            $major = [int]$m.Groups[1].Value
            if ($major -ge $REQUIRED_NODE_MAJOR) {
                return (Get-Command 'node').Source
            }
        }
    }
    return $null
}

function Install-NodeRuntime {
    $nodeBin = Find-Node
    if ($nodeBin) {
        Write-Log "Using system Node.js: $nodeBin"
        return $nodeBin
    }

    $nodeVersion = '22.11.0'
    $nodeArch = if ($platform.Arch -eq 'arm64') { 'arm64' } else { 'x64' }
    $nodeZip = "node-v$nodeVersion-win-$nodeArch.zip"
    $nodeUrl = "https://nodejs.org/dist/v$nodeVersion/$nodeZip"

    Write-Log "Downloading Node.js $nodeVersion..."
    $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("provon-node-" + [Guid]::NewGuid().ToString())
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    $zipPath = Join-Path $tmp $nodeZip
    Invoke-Run { Invoke-Download $nodeUrl $zipPath }
    Invoke-Run { Expand-Archive -Path $zipPath -DestinationPath $tmp -Force }

    $nodeDir = Join-Path $Prefix 'node'
    if ($DryRun) {
        Write-Host "    # would replace $nodeDir with the extracted Node runtime"
        return (Join-Path $nodeDir 'node.exe')
    }
    if (Test-Path $nodeDir) {
        Remove-Item $nodeDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $Prefix -Force | Out-Null
    Move-Item (Join-Path $tmp "node-v$nodeVersion-win-$nodeArch") $nodeDir -Force
    Remove-Item $tmp -Recurse -Force
    $nodeBin = Join-Path $nodeDir 'node.exe'
    Write-Log "Node.js installed at $nodeBin"
    return $nodeBin
}

# Read the raw PROVON_AUTH_SECRET already present in a rendered env file. The
# template stores it inside one quote layer; strip that layer so callers get
# the verbatim secret. Throws when the file still uses the legacy AUTH_SECRET
# key without PROVON_AUTH_SECRET (the same refusal as install.sh), because
# minting a replacement would invalidate sessions and sealed credentials.
function Read-ExistingAuthSecret($EnvFile) {
    if (-not (Test-Path $EnvFile)) { return $null }
    $hasLegacy = $false
    $hasCurrent = $false
    $secret = $null
    foreach ($line in Get-Content $EnvFile) {
        if ($line -match '^\s*export\s+AUTH_SECRET\s*=') { $hasLegacy = $true }
        if ($line -match '^\s*export\s+PROVON_AUTH_SECRET\s*=(.*)$') {
            $hasCurrent = $true
            $raw = $Matches[1].Trim()
            if ($raw.Length -ge 2 -and
                ((($raw[0] -eq "'") -and ($raw[$raw.Length - 1] -eq "'")) -or
                 (($raw[0] -eq '"') -and ($raw[$raw.Length - 1] -eq '"')))) {
                $raw = $raw.Substring(1, $raw.Length - 2)
            }
            $secret = $raw
        }
    }
    if ($hasLegacy -and -not $hasCurrent) {
        throw "Existing $EnvFile still uses the legacy AUTH_SECRET key. Rename that line to 'export PROVON_AUTH_SECRET=...' keeping the SAME value, then re-run. Refusing to generate a new secret (a new value would break sessions and encrypted data)."
    }
    return $secret
}

function Write-EnvFiles {
    $envTemplate = Join-Path $Prefix 'install\env'
    $envFile = Join-Path $Prefix 'env'
    $envPs1 = Join-Path $Prefix 'env.ps1'

    # Read-only and intentionally before the DryRun return so a legacy-key env
    # still fails a dry run exactly as a real run would.
    $existingSecret = Read-ExistingAuthSecret $envFile

    if ($DryRun) {
        Write-Host "    # would render $envFile and $envPs1 from $envTemplate"
        Write-Host "    New-Item -ItemType Directory -Path $(Join-Path $DataDir 'logs'), $(Join-Path $DataDir 'blobs') -Force"
        return
    }

    if ($existingSecret) {
        $secret = $existingSecret
        Write-Log "Reusing PROVON_AUTH_SECRET from $envFile"
    } else {
        $secret = [Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Maximum 256 } | ForEach-Object { [byte]$_ }))
    }

    $prefixFwd = $Prefix.Replace('\', '/')
    $dataDirFwd = $DataDir.Replace('\', '/')

    $template = Get-Content $envTemplate -Raw
    $content = $template.
        Replace('{{PROVON_DATA_DIR}}', $dataDirFwd).
        Replace('{{PROVON_PREFIX}}', $prefixFwd).
        Replace('{{PROVON_AUTH_SECRET}}', $secret).
        Replace('{{PROVON_USER}}', $env:USERNAME).
        Replace('{{PROVON_GROUP}}', $env:USERDOMAIN)

    if (-not (Test-Path $envFile) -or $Yes) {
        $content | Set-Content $envFile -Encoding UTF8
        Write-Log "Generated $envFile"
    } else {
        Write-Log "Keeping existing $envFile"
    }

    # Also emit a PowerShell-sourcable env file. The shell template quotes every
    # RHS with single quotes; recognize the optional `export` prefix and strip
    # that one quote layer before embedding the value in a PowerShell string.
    $ps1Lines = $content -split "`r?`n" | ForEach-Object {
        $line = $_.Trim()
        if ($line -match '^(?:export\s+)?([A-Za-z_]\w*)=(.*)$') {
            $key = $matches[1]
            $value = $matches[2]
            if ($value -match "^'(.*)'\s*$") { $value = $matches[1] }
            elseif ($value -match '^"(.*)"\s*$') { $value = $matches[1] }
            $value = $value -replace '`', '``' -replace '"', '`"'
            "`$env:$key = `"$value`""
        } else {
            $line
        }
    }
    $ps1Lines | Set-Content $envPs1 -Encoding UTF8
    Write-Log "Generated $envPs1"

    Write-Log 'Creating data directories...'
    New-Item -ItemType Directory -Path (Join-Path $DataDir 'logs') -Force | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $DataDir 'blobs') -Force | Out-Null
}

function Update-PathEntry {
    $binDir = Join-Path $Prefix 'bin'
    $currentPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if ($currentPath -split ';' -contains $binDir) {
        Write-Log 'PATH already contains Provon bin directory'
        return
    }

    if (-not $Yes) {
        $answer = Read-Host "Add $binDir to your user PATH? [Y/n]"
        if (-not $answer) { $answer = 'Y' }
        if ($answer -notmatch '^[Yy]') {
            Write-Log 'Skipped PATH update'
            return
        }
    }

    if ($DryRun) {
        Write-Host "    # would append $binDir to the user PATH"
        return
    }

    [Environment]::SetEnvironmentVariable('Path', "$currentPath;$binDir", 'User')
    Write-Log 'Updated user PATH'
}

function Confirm-Install {
    if ($Yes) { return }
    Write-Host @"
Provon will be installed to:
  $Prefix
Data directory:
  $DataDir
Platform:
  $($platform.OS)/$($platform.Arch)
Version:
  $Version
"@
    $answer = Read-Host 'Proceed? [Y/n]'
    if (-not $answer) { $answer = 'Y' }
    if ($answer -notmatch '^[Yy]') {
        Write-Log 'Cancelled'
        exit 0
    }
}

# Main
$platform = Get-Platform
if ($platform.OS -ne 'windows') {
    Write-Err 'This installer is for Windows. Use install.sh on Linux/macOS.'
    exit 1
}

Resolve-InstallMode

Confirm-Install

Write-Log "Installing Provon $Version to $Prefix..."

if ($DryRun) {
    Write-Host "    New-Item -ItemType Directory -Path $(Join-Path $Prefix 'bin') -Force"
} else {
    New-Item -ItemType Directory -Path (Join-Path $Prefix 'bin') -Force | Out-Null
}

# Ensure Node 22 is available before a source build (the tarball flow only
# needs it at runtime; the wrapper falls back to <Prefix>\node).
$script:NodeBin = Install-NodeRuntime

if ($InstallMode -eq 'source' -or $InstallMode -eq 'source-local') {
    Build-FromSource
} else {
    Get-ProvonTarball
    Confirm-Checksum

    Write-Log 'Extracting archive...'
    Invoke-Run { Expand-Archive -Path $TarballPath -DestinationPath $Prefix -Force }
}

Write-EnvFiles
Update-PathEntry

Write-Log 'Installation complete.'
Write-Log "Binaries: $(Join-Path $Prefix 'bin')"
Write-Log "Config:   $(Join-Path $Prefix 'env')"
Write-Log "Data:     $DataDir"
Write-Log ''
Write-Log 'Start manually in a separate PowerShell window:'
Write-Log "  & '$Prefix\env.ps1'"
Write-Log "  & '$Prefix\bin\provon-server.cmd'"

# Cleanup temp directory if we created one.
if ($TempDir -and (Test-Path $TempDir)) {
    Remove-Item $TempDir -Recurse -Force
}
