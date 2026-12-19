#requires -Version 7
param(
    [switch]$CheckOnly,
    [string[]]$PyTests = @('apps/api/tests/ask','packages/assistant','apps/api/tests/faces/test_faces_api.py','apps/api/tests/mcp'),
    [string[]]$WebTests = @('src/features/viewer/LightboxFaces.test.tsx','src/features/viewer/LightboxKeys.test.tsx','src/features/viewer/LightboxShare.test.tsx')
)
$ErrorActionPreference = 'Stop'
function Assert-TestPaths($base, $paths, $web) {
    if (!$paths.Count) { throw "Missing test selection under $base" }
    foreach ($item in $paths) {
        if (!$item -or $item.StartsWith('-') -or [IO.Path]::IsPathRooted($item) -or $item -match '(^|[\\/])\.\.([\\/]|$)') {
            throw "Expected a relative test path under $base : $item"
        }
        $target = Join-Path $base $item
        if (!(Test-Path -LiteralPath $target) -or ($web -and (!(Test-Path -LiteralPath $target -PathType Leaf) -or $item -notmatch '\.(test|spec)\.[jt]sx?$'))) {
            throw "Invalid test path under $base : $item"
        }
        Write-Host "Selected $item"
    }
}
function Invoke-Checked($tool) {
    Write-Host "> $tool $args"
    & $tool @args
    if ($LASTEXITCODE -ne 0) { throw "$tool $args failed (rc=$LASTEXITCODE)" }
}
Push-Location (Split-Path $PSScriptRoot)
try {
    Assert-TestPaths $PWD.Path $PyTests $false
    Assert-TestPaths (Join-Path $PWD.Path 'apps/web') $WebTests $true
    if ($CheckOnly) { Write-Host 'Paths OK'; exit 0 }
    $env:PYTHONIOENCODING = 'utf-8'
    if (!$env:OPAGENT_PG_BIN -and $IsWindows) {
        $env:OPAGENT_PG_BIN = Join-Path $env:LOCALAPPDATA 'Programs/OpenPhotoAgent/pg/bin'
    }
    Invoke-Checked uv run ruff check .
    Invoke-Checked uv run ruff format --check .
    foreach ($gen in 'gen_error_i18n','gen_api_labels','gen_problem_stories') {
        Invoke-Checked uv run python "tools/$gen.py" --check
    }
    Invoke-Checked uv run python tools/contracts.py
    Invoke-Checked uv run mypy -p opagent_worker -p opagent_api -p opagent_adapters -p opagent_search -p opagent_core
    Invoke-Checked uv run pytest @PyTests -q -p no:randomly
    Set-Location apps/web
    Invoke-Checked pnpm exec tsc --noEmit -p .
    Invoke-Checked pnpm exec eslint src --quiet
    Invoke-Checked pnpm exec vitest run --pool=threads @WebTests
    Write-Host 'GATE-OK'
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    Pop-Location
}
