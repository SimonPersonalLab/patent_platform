$ErrorActionPreference='Stop'
$target=Join-Path $PSScriptRoot 'config.json'
$template=Join-Path $PSScriptRoot 'config.example.json'
if(-not(Test-Path -LiteralPath $target)){Copy-Item -LiteralPath $template -Destination $target;Write-Host 'config.json created. Fill in database and service settings before running.';exit 0}
try{$c=Get-Content -LiteralPath $target -Raw -Encoding UTF8|ConvertFrom-Json}catch{throw 'config.json is invalid JSON. Fix its format before upgrading; no settings were changed.'}
if($c.PSObject.Properties.Name -contains 'text'){Write-Host 'Text configuration already exists. Existing settings and progress were preserved.';exit 0}
$defaults=(Get-Content -LiteralPath $template -Raw -Encoding UTF8|ConvertFrom-Json).text
$c|Add-Member -NotePropertyName 'text' -NotePropertyValue $defaults
Copy-Item -LiteralPath $target -Destination ($target+'.before-text-upgrade-'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'.bak')
[IO.File]::WriteAllText($target,($c|ConvertTo-Json -Depth 20),(New-Object Text.UTF8Encoding($false)))
Write-Host 'Text indexing configuration added. Database/model credentials and existing vector progress were preserved. Verify the text.buildIndex name before running.'
