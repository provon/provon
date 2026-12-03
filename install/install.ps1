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

function Resolve-Version {
    if ($Version) { return $Version }
    if (-not (Test-CommandExists 'curl') -and -not (Test-CommandExists 'Invoke-WebRequest')) {
        throw 'curl or Invoke-WebRequest is required to resolve the latest release'
    }
    Write-Log 'Resolving latest Provon release...'
    $url = "https://api.github.com/repos/$GITHUB_REPO/releases/latest"
    $body = if (Test-CommandExists 'curl') {
        curl -fsSL $url
    } else {
        (Invoke-WebRequest -Uri $url -UseBasicParsing).Content
    }
    $match = [regex]::Match($body, '"tag_name"\s*:\s*"v([^"]+)"')
    if (-not $match.Success) {
        throw 'Could not resolve latest release'
    }
    $script:Version = $match.Groups[1].Value
    Write-Log "Latest release: v$Version"
}

function Invoke-Download($Url, $Dst) {
    $dstDir = Split-Path $Dst -Parent
    if (-not (Test-Path $dstDir)) {
        New-Item -ItemType Directory -Path $dstDir -Force | Out-Null
    }
    if (Test-CommandExists 'curl') {
        curl -fsSL "$Url" -o "$Dst"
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

function Write-EnvFiles {
    $envTemplate = Join-Path $Prefix 'install\env'
    $envFile = Join-Path $Prefix 'env'
    $envPs1 = Join-Path $Prefix 'env.ps1'

    $secret = [Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Maximum 256 } | ForEach-Object { [byte]$_ }))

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

if (-not $Tarball) {
    Resolve-Version
}

Confirm-Install

Write-Log "Installing Provon v$Version to $Prefix..."

New-Item -ItemType Directory -Path (Join-Path $Prefix 'bin') -Force | Out-Null

Get-ProvonTarball
Confirm-Checksum

Write-Log 'Extracting archive...'
Invoke-Run { Expand-Archive -Path $TarballPath -DestinationPath $Prefix -Force }

$null = Install-NodeRuntime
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
