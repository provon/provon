# Provon Node server wrapper for Windows.
$PROVON_PREFIX = Split-Path $PSScriptRoot -Parent

$NODE_BIN = $env:PROVON_NODE_BIN
$NODE_MAJOR = $null

function Get-NodeMajor($cmd) {
    try {
        [int]((& $cmd --version 2>$null) -replace '^v' -split '\.')[0]
    } catch {
        $null
    }
}

if ($NODE_BIN) {
    $NODE_MAJOR = Get-NodeMajor $NODE_BIN
}

if (-not $NODE_BIN -or $NODE_MAJOR -lt 22) {
    $bundled = Join-Path $PROVON_PREFIX 'node\node.exe'
    if (Test-Path $bundled) {
        $NODE_BIN = $bundled
        $NODE_MAJOR = Get-NodeMajor $NODE_BIN
    }
}

if (-not $NODE_BIN -or $NODE_MAJOR -lt 22) {
    $systemNode = Get-Command node -ErrorAction SilentlyContinue
    if ($systemNode) {
        $NODE_BIN = $systemNode.Source
        $NODE_MAJOR = Get-NodeMajor $NODE_BIN
    }
}

if (-not $NODE_BIN -or $NODE_MAJOR -lt 22) {
    Write-Error 'Provon requires Node.js 22 or newer.'
    exit 1
}

& $NODE_BIN (Join-Path $PROVON_PREFIX 'node-server\dist\bin.js') @args
