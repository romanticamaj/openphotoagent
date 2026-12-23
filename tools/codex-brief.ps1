#requires -Version 7
param(
    [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$Round,
    [Parameter(Mandatory)][ValidateNotNullOrWhiteSpace()][string]$Changes,
    [switch]$Save
)
$ErrorActionPreference = 'Stop'
$root = (Split-Path $PSScriptRoot).Replace('\','/')
$template = Get-Content -Raw -LiteralPath "$root/docs/audit-template.md"
$section = "## What changed since round $($Round - 1)`n$Changes"
$brief = $template.Replace('{{ROOT}}',$root).Replace('{{ROUND}}',"$Round").Replace('{{CHANGES}}',$section)
if ($brief -match '\{\{|[\x07\t]' -or !$brief.Contains('## Hard rules') -or !$brief.Contains("writes$Round.md")) {
    throw 'Invalid brief. Check template, control characters and round.'
}
if (!$Save) { return $brief }
$dir = 'C:/t/audit'
foreach ($artifact in "round$Round.md","writes$Round.md","shots$Round","share$Round") {
    if (Test-Path -LiteralPath "$dir/$artifact") { throw "Existing audit data: $artifact" }
}
$file = "$dir/brief$Round.md"
$stream = [IO.File]::Open($file,[IO.FileMode]::CreateNew)
try { $stream.Write([Text.Encoding]::UTF8.GetBytes($brief)) } finally { $stream.Dispose() }
"Read $file and carry it out exactly. Its hard rules are absolute. Log every write in $dir/writes$Round.md and nowhere else. Write the report to $dir/round$Round.md. Reply with that path and the four scores."
