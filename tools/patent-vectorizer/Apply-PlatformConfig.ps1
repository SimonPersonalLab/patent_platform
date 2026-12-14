param([string]$AppDirectory = (Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'app'),[ValidateSet('Vector','Text')][string]$Mode='Vector')
$ErrorActionPreference='Stop'
$source=Join-Path $PSScriptRoot $(if($Mode -eq 'Text'){'platform-text.env'}else{'platform-vector.env'})
$target=Join-Path $AppDirectory '.env'
if (-not (Test-Path -LiteralPath $source)) { throw 'Generated platform configuration is missing. Complete the matching task and activate its index first.' }
if (-not (Test-Path -LiteralPath $target)) { throw "App .env not found in $AppDirectory. Pass -AppDirectory with the correct directory." }
$allowed=@('OPENSEARCH_SEMANTIC_INDEX','PATENT_VECTOR_SEARCH_ENABLED','PATENT_VECTOR_FIELD','PATENT_EMBEDDING_BASE_URL','PATENT_EMBEDDING_MODEL','PATENT_EMBEDDING_VERSION','PATENT_EMBEDDING_API_KEY')
if($Mode -eq 'Text'){$allowed=@('OPENSEARCH_TEXT_INDEX')}
$values=@{}
foreach($line in (Get-Content -LiteralPath $source -Encoding UTF8)) {
    if ($line -match '^([A-Z_]+)=') {
        if ($Matches[1] -notin $allowed) { throw 'Unexpected configuration key.' }
        $values[$Matches[1]]=$line
    }
}
if ($values.Count -ne $allowed.Count) { throw 'Generated vector configuration is incomplete.' }
$original=Get-Content -LiteralPath $target -Encoding UTF8
$lines=New-Object 'System.Collections.Generic.List[string]'
foreach($line in $original) {
    if($line -match '^\s*(?:export\s+)?([A-Z_]+)\s*=' -and $Matches[1] -in $allowed) { continue }
    $lines.Add($line)
}
$lines.Add('')
foreach($key in $allowed){$lines.Add($values[$key])}
Copy-Item -LiteralPath $target -Destination ($target+'.before-'+$Mode.ToLower()+'-'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'.bak')
[IO.File]::WriteAllText($target,($lines -join "`r`n")+"`r`n",(New-Object Text.UTF8Encoding($false)))
Write-Host "Patent $Mode configuration updated. Restart the main platform using its original launcher. Other settings were preserved."
