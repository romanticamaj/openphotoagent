$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot 'codex-brief.ps1'
$brief = (& $scriptPath -Round 151 -Changes 'Verify SHARE-048') -join "`n"
foreach ($required in 'Round 151','writes151.md','round151.md','share151','shots151','Hard rules','Never approve','Cancel every face warning','since round 150','Verify SHARE-048','Part 1: verify','Top 5 fixes') {
    if (!$brief.Contains($required)) { throw "Missing $required" }
}
if ($brief -match '\{\{|[\x07\t]|writes150|share150|round150\.md') { throw 'Stale round or malformed path' }
'Brief tests passed'
