[CmdletBinding()]
param(
    [ValidateSet('start', 'status', 'stop')]
    [string]$Action = 'start',
    [string]$DataPath = '',
    [int]$TimeoutSeconds = 180
)

$ErrorActionPreference = 'Stop'
$project = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$compose = Join-Path $project 'compose.opensearch.yml'
if (-not $DataPath) { $DataPath = $env:OPENSEARCH_DATA_PATH }
if (-not $DataPath) {
    $envFile = Join-Path $project '.env'
    if (Test-Path -LiteralPath $envFile) {
        $match = [regex]::Match([IO.File]::ReadAllText($envFile), '(?m)^\s*OPENSEARCH_DATA_PATH\s*=\s*([^\r\n]*)')
        if ($match.Success) { $DataPath = $match.Groups[1].Value.Trim().Trim('"', "'") }
    }
}
if (-not $DataPath) { $DataPath = Join-Path $project 'output/opensearch-local-data' }
if (-not [IO.Path]::IsPathRooted($DataPath)) { throw '数据目录必须是绝对路径。' }
$DataPath = [IO.Path]::GetFullPath($DataPath)
if ($DataPath.TrimEnd('\') -eq ([IO.Path]::GetPathRoot($DataPath)).TrimEnd('\')) { throw '数据目录不能直接使用盘符根目录。' }
if ($Action -eq 'start' -and -not (Test-Path -LiteralPath $DataPath -PathType Container)) {
    throw ('数据目录不存在或数据盘尚未连接：' + $DataPath + '。为避免误建空库，已停止启动；请连接原数据盘并核对目录。')
}
if ($TimeoutSeconds -lt 1) { throw 'TimeoutSeconds 必须大于 0。' }
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw '未找到 Docker，请先安装并启动 Docker Desktop。' }
$previousPreference = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
& docker info --format '{{.ServerVersion}}' 2>$null | Out-Null
$dockerResult = $LASTEXITCODE
$ErrorActionPreference = $previousPreference
if ($dockerResult -ne 0) { throw '无法连接 Docker 引擎。请启动 Docker Desktop，并确认当前用户有访问权限。' }
& docker compose version 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) { throw '未找到 Docker Compose 插件。' }

# 进程级变量优先于项目 .env；不改写用户的配置文件。
$env:OPENSEARCH_DATA_PATH = $DataPath.Replace('\', '/')
$composeArgs = @('compose', '--project-directory', $project, '-f', $compose)
if ($Action -eq 'stop') {
    & docker @composeArgs stop opensearch
    if ($LASTEXITCODE -ne 0) { throw '停止失败。' }
    Write-Host '已停止服务，数据目录和索引均保留。'
    exit 0
}
if ($Action -eq 'status') {
    & docker @composeArgs ps -a
    if ($LASTEXITCODE -ne 0) { throw '无法读取服务状态。' }
    Write-Host '指定的数据目录：' $DataPath
    try {
        $health = Invoke-RestMethod -Uri 'http://127.0.0.1:9200/_cluster/health' -TimeoutSec 5
        Write-Host ('集群状态：{0}；节点数：{1}' -f $health.status, $health.number_of_nodes)
    } catch { Write-Host '9200 端口上的 OpenSearch 当前不可访问。' }
    exit 0
}

# Compose 可能已有 F 盘或命名卷实例；不能静默重建并切换数据源。
$containerIds = @(& docker @composeArgs ps -a -q opensearch)
if ($LASTEXITCODE -ne 0) { throw '无法检查现有容器。' }
foreach ($containerId in $containerIds) {
    if (-not $containerId) { continue }
    $raw = & docker inspect $containerId
    if ($LASTEXITCODE -ne 0) { throw '无法检查现有容器的挂载。' }
    $container = ($raw | ConvertFrom-Json)[0]
    $mount = @($container.Mounts | Where-Object { $_.Destination -eq '/usr/share/opensearch/data' })
    $samePath = $mount.Count -eq 1 -and $mount[0].Type -eq 'bind' -and
        ([string]$mount[0].Source).Replace('\', '/').TrimEnd('/') -ieq $DataPath.Replace('\', '/').TrimEnd('/')
    if (-not $samePath) {
        throw '已有本项目 OpenSearch 容器使用其他数据目录或 Docker 卷。为保护现有数据，脚本不会自动切换；请先核实并制定迁移方案。'
    }
}

& docker @composeArgs config --quiet
if ($LASTEXITCODE -ne 0) { throw 'Compose 配置检查失败。' }
& docker @composeArgs up -d opensearch
if ($LASTEXITCODE -ne 0) { throw 'OpenSearch 启动失败，请查看 Docker Desktop 和容器日志。' }
$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
do {
    try {
        $health = Invoke-RestMethod -Uri 'http://127.0.0.1:9200/_cluster/health' -TimeoutSec 5
        if ($health.status -in @('yellow', 'green')) {
            Write-Host ('OpenSearch 已就绪，集群状态：{0}' -f $health.status)
            Write-Host ('数据目录：{0}' -f $DataPath)
            Write-Host '这只是空服务或现有数据的启动；全文索引回填、向量生成及业务启用请按说明手动执行。'
            exit 0
        }
    } catch { }
    Start-Sleep -Seconds 3
} while ((Get-Date) -lt $deadline)
throw '等待 OpenSearch 就绪超时。请执行 status 并查看 docker compose 日志。'
