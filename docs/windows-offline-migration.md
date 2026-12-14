# 公司测试电脑离线迁移与 Windows 原生部署方案

编制日期：2026-10-19。依据当前仓库代码设计；尚未在公司电脑执行部署。命令中的源端地址、数据库名称、版本及账号须按盘点结果替换。默认目标为 Windows x64，安装目录为 `D:\PatentPlatform`；如果目标是 ARM64，必须重新选择运行时及原生依赖。

已确认条件：目标是 Windows 11，无管理员权限，可访问公司内网模型；数据库和对象存储需要从开发电脑迁移。因此主路线为“普通用户进程运行 Windows 原生应用 + 原生 PostgreSQL + 原生 OpenSearch + 内网模型 + 迁移后的对象存储”。本地模型下载与 GPU 部署仅作为备选，不列入必需交付包。CPU、内存、磁盘和架构尚待盘点。

### 无管理员权限部署规则（优先于后文通用选项）

- 所有程序使用完整 ZIP/便携发行包，直接以当前普通用户运行，不使用 MSI 安装器、Windows 服务注册、系统 PATH 修改或系统环境变量设置。
- 默认部署到 `$env:LOCALAPPDATA\PatentPlatform`；只有实际验证 D 盘目录可写时才使用后文的 `D:\PatentPlatform`。替换命令和配置中的所有绝对路径，包括 PostgreSQL、OpenSearch 的 data/logs/path.repo。不要放在 Program Files、Windows 或其他受保护目录。
- PostgreSQL 以 `initdb` + `pg_ctl` 初始化、启动用户实例。完整发行包和 pgvector 必须提前在联网准备机组装；扩展文件放入该便携 PostgreSQL 自己的 lib/share/extension 目录。数据库里的 postgres 角色不等于 Windows 管理员，普通用户启动的实例仍可使用其数据库管理角色。
- Node.js 和 OpenSearch 使用 ZIP 和随包运行时，OpenSearch 设置当前进程的 OPENSEARCH_JAVA_HOME。所有环境变量仅在启动进程中设置，避免依赖机器级配置。
- 5432、9200、3000、对象存储端口先检查占用；冲突就选择空闲端口并同步修改连接配置。高端口不代表会自动获得公司安全策略许可。
- 第一阶段仅绑定 127.0.0.1，在本机浏览器测试。普通用户不能保证能创建防火墙入站规则，因此不能默认承诺其他公司电脑可以访问。多人访问若被策略阻断，需由公司 IT 提供已允许的网络入口或承载环境。
- 采用“用户登录后手动启动”作为必需方案；用户级登录启动项或任务计划仅在公司策略允许且实测可用时配置，不勾选最高权限，不以开机无人登录运行作为交付承诺。注销会结束用户进程，锁屏通常不会，但休眠和公司策略会影响可用性。
- 不默认安装 VC++ 运行库、驱动、补丁或服务包装器。准备机必须先验证目标已有运行库足够；若缺少，只有发行方支持的应用本地运行库部署才可尝试，否则由 IT 安装必要前置依赖。不能通过便携化绕过 AppLocker、WDAC 或终端安全策略。
- 存储服务也必须满足普通用户进程运行、目录可写、无需安装服务及内核驱动；若不可满足，改用公司提供的内网存储，或先实现本地文件存储适配。

到公司电脑后的第一项操作是验证目录与程序运行权限：

```powershell
$deployRoot = Join-Path $env:LOCALAPPDATA 'PatentPlatform'
New-Item -ItemType Directory -Force $deployRoot | Out-Null
$probeFile = Join-Path $deployRoot 'write-check.tmp'
'ok' | Set-Content -LiteralPath $probeFile
Get-Content -LiteralPath $probeFile
Remove-Item -LiteralPath $probeFile
```

随后分别运行便携 node.exe --version、postgres.exe --version、随包 java.exe -version，并启动小样本实例。目录可写不代表 EXE 一定被公司策略允许运行；任何执行拦截应记录并交 IT 处理。先通过这一步，再传输、恢复全量数据。

执行前优先向公司确认模型 API 的 base URL、鉴权、chat/vision/embedding 模型名称，以及工具调用、流式响应与 json_schema 支持情况。内网只有聊天模型时，仍需解决 IPC 与专利向量使用的 embedding，以及图像处理需求。对象存储需要迁移数据，但其目标承载方式尚未确定：公司可提供内网存储时优先导入；否则先在联网 Windows 准备机验证可用的原生 S3 服务，或实施本地文件存储适配。该项必须在搬运全量数据之前确定。

## 1. 推荐架构与迁移边界

采用“联网 Windows 上构建并演练 → 硬盘传输 → 公司电脑解压运行”。目标机不运行 npm/pnpm 在线安装，不编译依赖，不使用 WSL、Docker，也不需要安装开发 IDE。

| 组件 | 目标部署方式 | 必须迁移的内容 |
| --- | --- | --- |
| Next.js 16.2.12 / React 19 | Windows Node.js + standalone 包 | server.js、追踪依赖、public、.next/static |
| 业务/IPC/会话数据库 | Windows 原生 PostgreSQL，或公司现有内网 PostgreSQL | 每个数据库的逻辑备份、schema、扩展、必要角色和权限 |
| 专利权威数据 | PostgreSQL 的 cnipa.patent | 元数据、摘要、权利要求、说明书、附图引用 |
| 关键词与语义索引 | OpenSearch 3.9.0 Windows ZIP | 快照、业务索引及别名、mapping、必要插件 |
| 大模型 | 优先公司内网兼容 API；其次本机 Windows 推理服务 | 聊天、工具调用、结构化输出、视觉和 embedding 能力 |
| 文件及专利附图 | 公司内网 S3 兼容存储，或已验证的 Windows 原生存储服务 | 两套存储配置对应的对象、目录 key、元信息、浏览器 CORS |
| WeKnora | 仅在当前启用时迁移 | 需独立准备其原生部署及数据库/向量/文件依赖 |
| Langfuse / Vercel Analytics | 首轮离线部署关闭外发采集 | 代码开关；如必须保留，接公司内网服务 |

完整迁移包含数据、文件、模型与运行环境。只复制项目目录或 Docker 镜像，不能完成本项目离线部署。关闭可选能力可以作为分阶段交付，但必须在验收表中注明，不能称为全功能迁移。

## 2. 出发前盘点（决定能否一次成功）

目标机收集：Windows 版本和架构、CPU、物理内存、GPU 与显存、驱动版本、可用 SSD 空间、是否有管理员权限、公司内网 API/数据库/对象存储可达性、是否允许程序及服务运行。没有管理员权限时可先用用户进程启动，但不能承诺服务注册与防火墙修改可用。

源端记录：Node 精确版本、pnpm 10.32.1、锁文件、源码版本或打包时间、所有 PostgreSQL 数据库与扩展版本、OpenSearch 实际版本与插件、实际业务索引/别名、对象总量及大小、模型完整标识和 embedding 维度。不要把密钥写入普通盘点文档。

在每个源数据库执行：

```sql
SELECT version();
SELECT current_database(), pg_size_pretty(pg_database_size(current_database()));
SELECT extname, extversion FROM pg_extension ORDER BY extname;
SELECT table_schema, table_name FROM information_schema.tables
WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1,2;
```

代码中 `POSTGRES_*` 与 `CNIPA_PG_*` 是两组连接，Mastra 还可使用独立的 `MASTRA_DATABASE_URL`，必须逐一核对。`.env.example` 没有完整列出 CNIPA 数据库配置，不能仅照模板迁移。

资源预算以实际数据大小为准。当前仓库历史记录曾涉及约 343 万篇源文献，但历史输出不代表当前在线数据量或导入完成状态。不得拿旧样本估算作为本次容量验收。

- 无本机模型：32 GB 内存、SSD 可作为测试起点；全库并发测试应单独测量。
- 本机模型：建议先按 64 GB 内存规划，GPU 需求取决于模型参数量、量化、上下文和并发；没有硬件信息不能保证体验。
- 目标磁盘至少覆盖：PG 恢复后大小 + OpenSearch 恢复后大小 + 文件对象 + 模型 + 临时恢复空间 + 运行增长空间。按实测汇总后预留约 30% 余量；硬盘还需容纳离线备份与发布包。
- 运行数据优先放目标机本地 SSD；移动硬盘用于传输与备份。使用 NTFS，避免 FAT32 的单文件 4 GB 限制。

## 3. 必须提前处理的代码与兼容问题

以下为待实施清单，本方案没有改动业务代码。

1. `app/layout.tsx` 使用 `next/font/google`：联网构建时会准备字体。推荐改为随包本地字体或系统字体，确保将来离线重建不依赖 Google。
2. 同文件无条件加载 Vercel Analytics：离线版去掉或增加构建开关。
3. 已增加 `LANGFUSE_TRACING_ENABLED` 开关：默认关闭；仅设为 `true` 且地址、密钥有效时初始化 Langfuse。测试电脑保持 `false`。占位配置或 SDK 初始化失败会跳过追踪，不影响应用启动。旧版无此开关，需要更新 app 才生效。
4. `src/infrastructure/object-storage/oss-client.ts` 未启用 `forcePathStyle`：接入通常需要路径风格的 S3 服务时添加可配置开关并实测。OSS_* 未配置会在模块加载时报错，不能简单留空。
5. 旧数据库可能存有公网文件 URL：修改 endpoint 不会重写这些 URL。保留对象 key 并重新签名，或执行有备份的 URL 迁移；新旧上传都要测试。
6. Next 配置明确外置 `pdf-parse`、`pdfjs-dist`、`@napi-rs/canvas`：Windows 构建后核对 worker 与对应 Windows 原生二进制确实进入交付包，用 PDF 实测，不能只检查首页。
7. `next.config.mjs` 设置 `ignoreBuildErrors: true`：构建成功不代表类型检查通过；出包前单独运行类型检查并记录遗留问题。
8. API 兼容不仅是改 URL。项目会请求流式响应、工具调用、`json_schema` 结构化输出及视觉输入，需逐项测通。

## 4. 离线交付包结构

```text
PatentPlatform-Release/
  manifest/                 # 组件版本、功能范围、SHA256、验收基线
  runtimes/node/            # 完整 Windows x64 Node ZIP 解压内容
  runtimes/postgresql/      # 对应大版本的完整 Windows 原生发行包
  runtimes/opensearch/      # 3.9.0 Windows ZIP，包含 JDK
  runtimes/storage/         # 确需本机存储时的已验证发行包
  runtimes/model/           # 确需本机模型时的推理程序和依赖
  app/                     # standalone 根目录及静态资源
  source/                  # 源码、package.json、pnpm-lock.yaml，供维护
  config/                  # 无真实密钥的目标配置模板
  backup/postgresql/       # 每个数据库单独备份
  backup/opensearch/       # 完整快照仓库
  backup/objects/           # 原始对象及元信息清单
  models/                  # 已下载模型、tokenizer、配置等全部文件
  docs/                    # 本方案、验收结果、版本和恢复说明
```

准备兼容的 VC++ 运行库离线安装程序、GPU 驱动离线安装包（如需）、必要 Windows 补丁；是否需要安装由断网演练结果确定。不要带只有在线下载功能的安装引导器。所有发行包都冻结精确版本，不在迁移中顺便升级。

## 5. 联网 Windows 构建应用包

在与目标同架构的干净 Windows 工作副本中构建。Node 版本以实测通过版本为准，并把同一 Node 发行包带到目标；不要沿用 Dockerfile 的 Alpine/Linux 产物。

```powershell
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm exec tsc --noEmit
pnpm run build
```

如果类型检查失败先确认原因；不得利用构建忽略开关宣称检查通过。构建中若模块需要数据库/存储环境变量，使用测试配置并检查输出，不能将个人公网密钥作为发布默认值。

下面假设 `$release` 是一个新建、空的交付目录，当前路径是项目根目录：

```powershell
$release = 'D:\PatentPlatform-Release'
New-Item -ItemType Directory -Force "$release\app" | Out-Null
robocopy '.next\standalone' "$release\app" /E /R:1 /W:1
if ($LASTEXITCODE -ge 8) { throw 'standalone 复制失败' }
robocopy 'public' "$release\app\public" /E /R:1 /W:1
if ($LASTEXITCODE -ge 8) { throw 'public 复制失败' }
robocopy '.next\static' "$release\app\.next\static" /E /R:1 /W:1
if ($LASTEXITCODE -ge 8) { throw 'static 复制失败' }
Test-Path "$release\app\server.js"
Test-Path "$release\app\.next\static"
```

复制后检查目录层级，避免生成 `app\.next\.next` 或 `static\static`；上述命令仅对新目录执行一次。standalone 默认不附带 public 和 .next/static，需要补齐。目标执行 `node server.js`，不用 `next start`。

交付前逐个检查 app 下 `.env*`，移走源环境配置，仅放入公司测试配置。不要带源码中的真实密钥。保留完整文件夹结构以免破坏 pnpm 依赖链接；通过压缩包转移后再解压实测。

备选维护包可额外保留 pnpm 离线 store，并在联网准备机执行 `pnpm fetch --frozen-lockfile`；但必须在隔离的新目录实测 `pnpm install --offline --frozen-lockfile` 和构建成功后才可称为可离线重建。生产运行不依赖此维护包。

## 6. PostgreSQL 迁移

采用逻辑备份恢复，目标使用源库相同大版本及匹配 Windows 扩展。不能把 Linux 容器 PGDATA 复制到 Windows 数据目录。完整备份每个相关数据库，不能只导出 cnipa.patent 而遗漏 IPC、用户、历史、会话、Mastra 数据。

pgvector 是本项目 IPC 向量查询的实际依赖。若源库装有 pgvector，提前准备与目标 PostgreSQL 大版本、架构、运行库匹配的 DLL、extension SQL 和 control 文件，并在干净 Windows 上验证。Linux `.so` 无法使用。官方 Windows 源码编译需 Visual Studio C++，建议联网准备机提前编译，不把编译任务留给公司电脑。其他源扩展也按同样方式核对；若存在无 Windows 等价实现的扩展，应在迁移前解决或改用公司内网数据库。

源端使用匹配大版本工具，密码交互输入，不写进命令：

```powershell
pg_dump.exe -h SOURCE_HOST -p 5432 -U SOURCE_USER -d SOURCE_DB -Fc -f 'E:\PatentPlatform-Release\backup\postgresql\SOURCE_DB.dump'
```

数据库较大且希望并行导出时选目录格式 `-Fd -j 4 -f 目录`，与上面自定义格式二选一。保存 `pg_restore --list` 清单；另行整理所需角色和授权，不盲目恢复源超级用户及全部角色密码。冻结数据写入窗口后依次备份 PG、搜索索引和文件，以免得到不一致时间点的数据；无法停写时需要增量同步及切换方案。

目标可使用已安装的 PG 服务；免安装发行包可在普通用户可写目录下初始化独立实例：

```powershell
$pgbin = 'D:\PatentPlatform\runtimes\postgresql\bin'
& "$pgbin\initdb.exe" -D 'D:\PatentPlatform\data\postgresql' -U postgres -W --encoding=UTF8
& "$pgbin\pg_ctl.exe" -D 'D:\PatentPlatform\data\postgresql' -l 'D:\PatentPlatform\logs\postgresql.log' -o '-p 5432' start
& "$pgbin\createdb.exe" -h 127.0.0.1 -U postgres -O postgres TARGET_DB
& "$pgbin\pg_restore.exe" -h 127.0.0.1 -U postgres -d TARGET_DB --no-owner --no-privileges --exit-on-error 'D:\PatentPlatform\backup\postgresql\SOURCE_DB.dump'
```

先创建 data、logs 父目录。恢复前安装扩展二进制；本地 locale/collation 若与源不兼容，创建目标库时明确调整并验证排序行为。初次恢复仅针对新建空库，恢复失败应停止排查，不能忽略错误继续验收。示例使用管理员完成恢复，随后创建独立业务账号并授权数据库/schema/表/序列；包括运行期自动建表所需权限，验证后收紧。连接仅监听本机并设置密码认证。

恢复后对照源库核对关键表精确行数、样本 ID、全文长度、日期、IPC 与会话记录，运行 ANALYZE。不同目标库重复上述流程，并修改各组连接配置。

## 7. OpenSearch 原生部署与索引迁移

下载与当前 compose 相同的 OpenSearch 3.9.0 Windows x64 ZIP，解压到 runtimes/opensearch，使用内置 JDK。新建 data/opensearch、logs/opensearch、backup/opensearch。

单机测试的 `config/opensearch.yml`：

```yaml
cluster.name: patent-platform-company-test
node.name: patent-search-win-01
discovery.type: single-node
network.host: 127.0.0.1
http.port: 9200
plugins.security.disabled: true
path.data: D:/PatentPlatform/data/opensearch
path.logs: D:/PatentPlatform/logs/opensearch
path.repo: ["D:/PatentPlatform/backup/opensearch"]
```

以上关闭认证仅适用于本机回环测试，不向内网开放 9200。编辑配置时避免同一键重复。`config/jvm.options` 保留一组 Xms/Xmx，例如初始各 2g；与 PG、本机模型共享内存时按总量调整，不能把一半总内存分别分配给多个服务。

```powershell
$env:OPENSEARCH_JAVA_HOME = 'D:\PatentPlatform\runtimes\opensearch\jdk'
& 'D:\PatentPlatform\runtimes\opensearch\bin\opensearch.bat'
```

首次配置还应按官方 Windows 安装文档完成对应发行包初始化，并在干净 Windows 断网演练。启动后检查版本、插件、集群健康。

迁移采用官方 snapshot/restore，不复制运行中的 Lucene data 目录；尤其不将原 Linux 容器 data 目录直接当 Windows 数据目录使用。

源端需要一次性配置文件系统快照仓库：将硬盘或源本机目录挂载进容器，例如 `/mnt/offline-snapshots`，在源 OpenSearch 设置 `path.repo` 允许该路径并重启。先记录原 volume 和配置，保留原数据卷。然后通过 HTTP 注册 fs 仓库（路径是容器内路径）：

```json
PUT /_snapshot/offline_transfer
{"type":"fs","settings":{"location":"/mnt/offline-snapshots"}}
```

停写后，先 `GET /_cat/indices?v` 和 `GET /_alias` 确认真实业务索引。用实际物理索引名称替换下面示例，不要把旧样本索引当作完整库：

```json
PUT /_snapshot/offline_transfer/release_20261019?wait_for_completion=true
{"indices":"ACTUAL_TEXT_INDEX,ACTUAL_SEMANTIC_INDEX","include_global_state":false}
```

若不存在语义索引，则仅填写文本索引。大库 HTTP 请求可能超时，随后用 GET 快照接口确认最终 `SUCCESS`、零失败分片；超时不等于失败或成功。快照完成且仓库无写入后复制整个仓库目录，不能只复制某个快照子目录或部分文件。

目标在同版本、插件匹配的新空集群注册只读仓库并恢复：

```json
PUT /_snapshot/offline_transfer
{"type":"fs","settings":{"location":"D:/PatentPlatform/backup/opensearch","readonly":true}}

GET /_snapshot/offline_transfer/release_20261019

POST /_snapshot/offline_transfer/release_20261019/_restore
{"include_global_state":false,"include_aliases":true}
```

这些为 HTTP 请求示例，可在 PowerShell 使用 `Invoke-RestMethod -Method Put/Post -ContentType 'application/json' -Body '对应JSON' -Uri 'http://127.0.0.1:9200/对应路径'`。恢复前确认目标无同名业务索引，避免覆盖误操作。检查 `_cat/recovery`、`_cluster/health`、每个索引 `_count`、别名和 mapping；单节点副本未分配造成 yellow 可接受，主分片不可用造成 red 不可接受。快照仓库保持完整，供回退。

当前文本索引从 `_source` 排除了权利要求和说明书，不能假定 `_search` 导出 JSON 能完整重建全文索引。没有可用快照时，要从 PostgreSQL 原文重新回填。仓库已有回填函数，但没有已核实的正式 CLI，需先制作并验证迁移工具，不能虚构现成命令。

## 8. 模型：优先内网服务，本地部署先做兼容验收

路线 A：公司有内网模型 API。取得 base URL、模型名、鉴权、并发限制和上下文限制，分别测试聊天/视觉/embedding；公司电脑不能访问外网不代表不能访问内网，此路线能明显减少本地硬件要求。

路线 B：完全单机。选择支持 Windows 的本地推理服务，例如 Ollama 的 Windows 版本；联网准备机下载精确模型及全部依赖，离线机导入并启动。只有 API 形状兼容还不够，必须用本项目真实调用测试。不要先承诺某个小模型可等价替换原云模型。

Ollama 离线转移可采用相同版本运行时 + 完整模型目录（manifests 和 blobs 一起复制），源端先设置并确认 `OLLAMA_MODELS` 指向专用目录，下载模型并实测；目标在启动服务的同一用户/环境中设置该变量。备份模型许可证和版本/摘要。`ollama list` 后实际断网调用；仅有模型清单而缺 blobs 不可用。GGUF 导入是另一条路线，需要完整 Modelfile、模板与 tokenizer 兼容验证。

必须通过：普通中文问答、SSE 流式响应、工具调用、连续多步 Agent、JSON schema、带图像输入、长文/PDF 分析、超时和取消处理。公司内网网关未必同时路由 chat 与 vision 模型；必要时改代码提供独立视觉 endpoint。

embedding 特别要求：专利索引向量和 IPC 表向量均须使用与原数据一致的模型、版本、维度及预处理。维度相同也不代表向量空间相同。若原模型仅能云调用：优先内网部署同模型；否则全量重新生成所有受影响向量并重建相关索引/表。不能只替换查询模型。`PATENT_VECTOR_SEARCH_ENABLED=false` 仅关闭专利向量通道，不会自动关闭 IPC 的 embedding 依赖。

图片 embedding 当前包含厂商多模态协议，不能直接指向普通 OpenAI 文本 embedding 接口。完整迁移须准备兼容服务或做协议适配；否则明确暂停对应图片语义功能。模型更换后同步调低 QA_CONTEXT_TOKENS 等预算，并重新评估输出质量。

## 9. 文件存储与可选服务

通用 `OSS_*` 与专利附图 `MINIO_*` / `CNIPA_OSS_*` 分别迁移。完整导出所有 bucket 对象，保存 key、Content-Type、必要 metadata、对象大小及校验信息；新目标 bucket 配置浏览器上传所需 CORS。多段上传 ETag 不必等于 MD5，不能把 ETag 一律当文件哈希。

首选公司已有内网 S3 兼容服务。若要单机原生部署，必须先拿到允许使用、版本冻结且在 Windows 实测通过的服务程序和许可证，不能假定某个 MinIO 版本始终提供可直接下载的 Windows 二进制。尚未确定存储程序时，这是全功能离线交付的待决条件。改为本地文件存储同样需要实现上传、读取、删除、元信息及 URL 路由，不能只把文件复制到 public。

测试浏览器能访问预签名 URL 的 hostname。单机用 127.0.0.1 可以；如果其他公司电脑访问系统，URL 中的 localhost 会指向访问者电脑，应改为公司内网可达地址并配置相应访问控制和 CORS。

WeKnora 当前默认关闭；若实际启用，则单列原生部署项目，连同其模型、数据库、向量索引和对象存储一起演练。不能假定有 Docker 镜像就能在 Windows 原生运行。Langfuse 若要求保留历史和分析，同样需内网部署及迁移，不纳入默认单机简化链路。

## 10. 目标配置示例

在 `D:\PatentPlatform\app\.env` 写入目标值，所有占位符必须替换。不要把以下示例原样作为可用配置：

```dotenv
NODE_ENV=production
NEXT_TELEMETRY_DISABLED=1
OPENAI_BASE_URL=http://REPLACE_COMPANY_MODEL_HOST/v1
OPENAI_API_KEY=REPLACE_COMPANY_MODEL_KEY
OPENAI_CHAT_MODEL=REPLACE_WITH_VALIDATED_CHAT_MODEL
OPENAI_VISION_MODEL=REPLACE_WITH_VALIDATED_VISION_MODEL
OPENAI_EMBEDDING_BASE_URL=http://REPLACE_COMPANY_EMBEDDING_HOST/v1
OPENAI_EMBEDDING_API_KEY=REPLACE_COMPANY_EMBEDDING_KEY
OPENAI_EMBEDDING_MODEL=REPLACE_WITH_ORIGINAL_OR_REBUILT_MODEL
POSTGRES_HOST=127.0.0.1
POSTGRES_PORT=5432
POSTGRES_USER=patent_app
POSTGRES_PASSWORD=REPLACE
POSTGRES_DB=REPLACE_BUSINESS_DB
POSTGRES_SCHEMA=REPLACE_SOURCE_SCHEMA
POSTGRES_SSL=false
CNIPA_PG_HOST=127.0.0.1
CNIPA_PG_PORT=5432
CNIPA_PG_USER=patent_app
CNIPA_PG_PASSWORD=REPLACE
CNIPA_PG_DB=REPLACE_PATENT_DB
OPENSEARCH_URL=http://127.0.0.1:9200
OPENSEARCH_TEXT_INDEX=REPLACE_RESTORED_ALIAS_OR_INDEX
OPENSEARCH_SEMANTIC_INDEX=REPLACE_RESTORED_SEMANTIC_ALIAS_OR_INDEX
PATENT_VECTOR_SEARCH_ENABLED=true
PATENT_EMBEDDING_MODEL=REPLACE_MATCHING_MODEL
PATENT_EMBEDDING_VERSION=REPLACE_MATCHING_VERSION
QA_RAG_ENABLED=false
OSS_ENDPOINT=http://REPLACE_STORAGE_HOST:9000
OSS_BUCKET=REPLACE
OSS_ACCESS_KEY=REPLACE
OSS_SECRET_KEY=REPLACE
```

以上只展示核心项。按实际情况补充 MASTRA_DATABASE_URL、附图存储、图片 embedding、RAG 和上下文预算。Langfuse/Analytics 的关闭依赖第 3 节代码改造，不存在本方案已实现的专用开关。`.env.local`、`.env.production*` 和系统环境变量可能覆盖 `.env`，必须排除源配置残留。

## 11. 硬盘传输、启动与日常运维

先将应用、运行时等大量小文件压缩，PG 备份/搜索快照/模型按独立包管理。完成包后计算 SHA256：

```powershell
Get-FileHash -Algorithm SHA256 'E:\transfer\app-runtime.zip'
Get-FileHash -Algorithm SHA256 'E:\transfer\postgresql.dump'
```

对每个交付包都保存相对路径、大小和 SHA256 到 manifest，目标重新计算逐项比对；快照多文件目录应保存逐文件清单或封装后对整个包校验。传输文件与运行数据分开放置，目标解压后再次核对关键文件。硬盘物理保管按公司数据管理要求执行。

启动顺序：PostgreSQL → OpenSearch → 文件服务 → 模型服务 → Next.js。先用独立 PowerShell 窗口启动，便于定位；每步健康检查通过再启动下一个。

```powershell
Set-Location 'D:\PatentPlatform\app'
$env:NODE_ENV = 'production'
$env:NEXT_TELEMETRY_DISABLED = '1'
$env:HOSTNAME = '127.0.0.1'
$env:PORT = '3000'
& 'D:\PatentPlatform\runtimes\node\node.exe' '.\server.js'
```

浏览器访问 `http://127.0.0.1:3000`。应用目录内的环境文件需在正式包演练中确认被读取；也可使用受控环境变量启动。不在目标执行 pnpm dev 或联网安装。

检查命令（新窗口执行）：

```powershell
Test-NetConnection 127.0.0.1 -Port 5432
Invoke-RestMethod 'http://127.0.0.1:9200/'
Invoke-RestMethod 'http://127.0.0.1:9200/_cluster/health'
Invoke-WebRequest 'http://127.0.0.1:3000/' -UseBasicParsing
```

需要内网多人访问时，应用 HOSTNAME 改为公司允许的监听地址，按需仅开放 3000 或通过内网反向代理开放 HTTPS；数据库、搜索不直接向客户端开放。现有认证、上传权限和测试数据范围需一起验证。

验收通过后再用任务计划程序或公司认可的服务包装器配置开机启动、固定工作目录、正确运行账号、崩溃重启、日志输出和依赖健康检查。无管理员权限可以采用登录触发的用户任务，但与真正开机无人登录服务不同。配置日志轮换，避免 stdout/搜索日志填满磁盘。

停止顺序：应用 → 模型/文件服务 → OpenSearch → PostgreSQL；前台程序用 Ctrl+C，PG 用 `pg_ctl -D ... stop -m fast`。不要强拔运行盘，不要对数据库执行立即强制终止作为日常关闭方式。

## 12. 出发前必须完成断网演练

使用另一台干净 Windows 或独立测试目录，仅使用最终交付包，阻断外网且保留必要内网/本机通信，完成从解压、恢复到重启的全过程。不能依赖开发机已有 node_modules、pnpm cache、用户模型缓存或隐藏环境变量。演练通过后冻结包，任何改动重新生成校验清单。

| 验收项 | 通过标准 |
| --- | --- |
| 包完整性 | 每个包大小、SHA256 与清单一致 |
| 数据库 | 扩展可用、关键表数量和样本一致、业务账号可读写 |
| 搜索 | 索引数量/别名/mapping 一致，主分片全可用，词检索与布尔式结果可解释 |
| 全文证据 | 已知专利详情、权利要求和说明书完整，来源 ID 一致 |
| 向量与 IPC | 模型版本/维度匹配，专利语义检索和 IPC 推荐均通过 |
| 问答与 Agent | 中文流式输出、多步工具调用、引用来源、历史保存和新会话均通过 |
| 报告与交底书 | 从输入到生成、预览、导出的整条流程通过 |
| 文档处理 | 文本 PDF、扫描 PDF、DOCX、图片以及边界大小文件实测 |
| 文件 | 新上传/旧文件下载/附图读取成功，签名 URL 与 CORS 正常 |
| 可选知识库 | 启用时检索可用；禁用时记录范围及界面行为 |
| 外网隔离 | 阻断外网后无功能依赖失败；检查浏览器 Network 与服务日志 |
| 运维 | 重启电脑后按预期启动，日志可查，数据持久化，停止后可恢复 |
| 性能 | 使用约定数据量与并发，记录延迟、错误率、内存/显存、磁盘占用 |

至少准备一组固定样本：普通关键词、布尔检索、已知专利号、含全文证据问答、IPC 推荐、含图文档和报告导出；源目标对照。模型更换允许生成文字不同，但不得破坏引用、字段结构、工具流程和证据正确性。

## 13. 失败定位与回退

| 现象 | 优先检查 |
| --- | --- |
| 首页正常，PDF 解析失败 | Windows 原生模块、pdf.worker.mjs、文件权限 |
| 搜索无结果/报错 | CNIPA 连接、索引别名、数据是否只是样本、认证和主分片 |
| 文字检索成功，IPC 推荐失败 | PG vector 扩展、IPC 数据、embedding 模型与维度 |
| 问答一直等待/工具失败 | 内网模型可达性、工具协议、JSON schema、上下文、超时 |
| 附件打不开 | 公网旧 URL、bucket/key、浏览器可达地址、路径风格与 CORS |
| 启动缺少 OSS 变量 | 目标配置加载与 `.env*` 优先级，不能靠留空绕过 |
| 模型能列出但无法推理 | 模型 blobs 完整性、运行账号、模型路径、GPU 运行库 |
| Java 无法启动/内存不足 | 内置 JDK 路径、重复 JVM 参数、总内存分配 |

原电脑及原数据库、原索引、原 bucket 保持不删除。新版本应用按独立目录发布，配置和数据单独保管；应用回退切换上一版本目录。涉及数据库结构变更时先备份，不保证仅回退应用即可兼容。目标恢复试验只对新空实例操作，确认通过前不覆盖已有公司数据库或索引。

## 14. 实施顺序与完成条件

1. 确认目标硬件、内网能力和权限，冻结数据范围与验收目标。
2. 完成离线代码改造，验证模型、PG 扩展、对象存储三个关键依赖。
3. 联网 Windows 构建；原生启动基础组件，先用小样本打通全部业务链路。
4. 冻结写入并制作全量 PG 备份、搜索快照、对象副本和模型包。
5. 使用最终交付包完成一次断网全流程演练，记录耗时与磁盘峰值。
6. 硬盘传输、校验、目标恢复，执行验收矩阵，最后配置自动启动。

完成条件是公司电脑断外网后业务链路验收通过，并具有可执行恢复方案。当前交付仅为设计文档；没有下载大型运行包、导出数据库、创建搜索快照或修改业务代码，最终版本和硬件配置待实际盘点确定。

## 官方核验资料

- [OpenSearch Windows 原生安装](https://docs.opensearch.org/latest/install-and-configure/install-opensearch/windows/)：Windows ZIP、内置 JDK、启动及插件说明。
- [Next.js standalone 输出](https://nextjs.org/docs/app/api-reference/config/next-config-js/output)：server.js 与静态资源补齐方式。
- [PostgreSQL pg_restore](https://www.postgresql.org/docs/current/app-pgrestore.html)：逻辑归档恢复。
- [pgvector 官方仓库](https://github.com/pgvector/pgvector)：Windows 扩展构建要求。
- [Ollama OpenAI 兼容说明](https://github.com/ollama/ollama/blob/main/docs/api/openai-compatibility.mdx)：兼容能力边界；需结合本项目调用测试。
