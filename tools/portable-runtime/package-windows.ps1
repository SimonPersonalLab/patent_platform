param(
    [ValidateSet('Update','RuntimeUpdate','Full','LegacyFull')][string]$Mode = 'Update',
    [string]$OutputDirectory = 'F:\',
    [string]$BaseArchive,
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '../..')
try {
    # Read launcher paths from the environment to avoid cmd/native trailing-slash quoting.
    if (!$PSBoundParameters.ContainsKey('OutputDirectory') -and $env:PATENT_PACKAGE_OUTPUT) {
        $OutputDirectory = $env:PATENT_PACKAGE_OUTPUT
    }
    $OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)
    if (!(Test-Path -LiteralPath $OutputDirectory -PathType Container)) {
        throw "Output directory unavailable: $OutputDirectory"
    }
    if ($CheckOnly) {
        Write-Host "Path check passed: $OutputDirectory"
        return
    }
    if ($Mode -eq 'Full' -and !$BaseArchive) {
        $base = Get-ChildItem 'F:\PatentPlatform-20261204-*\PatentPlatform-20261204.tar' -File | Select-Object -First 1
        if (!$base) { throw 'Provide a compatible full TAR using -BaseArchive.' }
        $BaseArchive = $base.FullName
    }
    if ($BaseArchive) { $BaseArchive = (Resolve-Path -LiteralPath $BaseArchive).Path }
    $env:NEXT_TELEMETRY_DISABLED = '1'
    $env:NEXT_PUBLIC_VERCEL_ANALYTICS_ENABLED = 'false'
    $env:PATENT_RELEASE_EXTERNAL_DEPS = '1'
    $temp = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()))
    $env:TEMP = $temp.FullName
    $env:TMP = $temp.FullName
    & node node_modules/next/dist/bin/next build --webpack
    if ($LASTEXITCODE) { throw 'Production build failed.' }
    & python (Join-Path $PSScriptRoot 'package-windows.py') $Mode $OutputDirectory $BaseArchive
    if ($LASTEXITCODE) { throw 'Archive generation failed.' }
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
} finally {
    if ($temp -and !(Get-ChildItem -LiteralPath $temp.FullName -Force)) {
        Remove-Item -LiteralPath $temp.FullName
    }
}
