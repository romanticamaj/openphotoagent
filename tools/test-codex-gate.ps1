$ErrorActionPreference = 'Stop'
$gate = Join-Path $PSScriptRoot 'codex-gate.ps1'
function Test-Preflight($path, $expected) {
    $output = pwsh -NoProfile -File $gate -CheckOnly -WebTests $path 2>&1
    if ($LASTEXITCODE -ne $expected -or "$output" -notmatch [regex]::Escape($path) -or "$output" -match 'GATE-OK') {
        throw "Unexpected preflight for $path (exit $LASTEXITCODE): $output"
    }
}
Test-Preflight 'src/features/viewer/Lightbox.test.tsx' 1
Test-Preflight 'src/features/viewer/LightboxFaces.test.tsx' 0
Test-Preflight '../../pyproject.toml' 1
'Preflight tests passed'
