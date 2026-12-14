param([string]$StartupPath = '')
$ErrorActionPreference = 'Stop'
$diagnosticFolder = $PSScriptRoot
$platformFolder = Split-Path -Parent $diagnosticFolder
if (-not (Test-Path -LiteralPath (Join-Path $platformFolder 'app/server.js'))) { throw '请将整个诊断文件夹放到平台根目录，与 app、runtimes 并列。' }
if (-not $StartupPath) {
  $choices = @(@('start.bat','启动平台.cmd','start.ps1') | ForEach-Object { $candidate = Join-Path $platformFolder $_; if (Test-Path -LiteralPath $candidate) { $candidate } })
  if ($choices.Count -eq 1) { $StartupPath = $choices[0] }
  elseif ($choices.Count -gt 1) {
    for ($i=0; $i -lt $choices.Count; $i++) { Write-Host ('{0}. {1}' -f ($i+1), (Split-Path -Leaf $choices[$i])) }
    $choice = Read-Host '请选择你平时使用的启动入口编号'
    if ($choice -notmatch '^\d+$' -or [int]$choice -lt 1 -or [int]$choice -gt $choices.Count) { throw '编号无效。' }
    $StartupPath = $choices[[int]$choice-1]
  } else { $StartupPath = (Read-Host '请将你原来的平台启动脚本拖入窗口，按回车').Trim().Trim('"') }
}
$StartupPath = (Resolve-Path -LiteralPath $StartupPath).Path
if ([IO.Path]::GetExtension($StartupPath) -notin @('.bat','.cmd','.ps1')) { throw '请选择原平台 .bat、.cmd 或 .ps1 启动脚本。' }
if ((Split-Path -Parent $StartupPath) -ne $platformFolder) { throw '启动脚本应位于当前平台根目录。' }
$nodeRuntime = Join-Path $platformFolder 'runtimes/node/node.exe'
if (-not (Test-Path -LiteralPath $nodeRuntime)) { throw '未找到随平台提供的 Node 运行时。' }
& $nodeRuntime -e 'if(parseInt(process.versions.node)<22)process.exit(1)'
if ($LASTEXITCODE -ne 0) { throw '此工具需要 Node.js 22 或更新版本。' }
$runDirectory = Join-Path $diagnosticFolder ('results/run-'+(Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -ItemType Directory -Path $runDirectory -Force | Out-Null
$oldOptions = $env:NODE_OPTIONS
$oldDirectory = $env:PATENT_MODEL_DIAG_DIR
$oldProbe = $env:PATENT_MODEL_DIAG_PROBE
try {
  $preloadFile = (Join-Path $diagnosticFolder 'preload.cjs').Replace('\','/')
  $env:NODE_OPTIONS = ($oldOptions + ' --require="' + $preloadFile + '"').Trim()
  $env:PATENT_MODEL_DIAG_DIR = $runDirectory
  $env:PATENT_MODEL_DIAG_PROBE = '1'
  Write-Host '请先停止旧平台。诊断沿用所选原启动脚本，不替换模型或改写.env。' -ForegroundColor Yellow
  Write-Host '本次404后会对同一接口自动发送一句固定测试文字，最多3次、每次最多20秒；不重发业务材料。'
  Write-Host '请依次测试：正常多篇对比汇总 → 问题检测 → 内容优化 → 报告特征提取。'
  Write-Host ('记录仅保存在测试电脑：'+$runDirectory)
  Push-Location $platformFolder
  try { & $StartupPath } finally { Pop-Location }
} finally {
  $env:NODE_OPTIONS = $oldOptions
  $env:PATENT_MODEL_DIAG_DIR = $oldDirectory
  $env:PATENT_MODEL_DIAG_PROBE = $oldProbe
}
Write-Host '操作完成后，运行诊断文件夹中的02生成诊断结论.cmd。'
