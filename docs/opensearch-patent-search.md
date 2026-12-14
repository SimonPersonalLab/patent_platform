# 专利 OpenSearch 检索接入

## 当前方案

PostgreSQL 保存权威元数据和全文，OpenSearch 使用一个文本索引，每篇文献一条记录，分别索引标题、摘要、权利要求、说明书。权利要求、说明书完整参与倒排，但从 `_source` 排除；详情及长正文通过 PostgreSQL 按专利 ID 读取。

标题摘要向量使用独立语义索引，查询流程保留；没有索引、字段或向量数据时返回空向量结果，不调用 Embedding。权利要求、说明书不向量化。

方案依据为 [10 万篇对照测试报告](../output/search-benchmark-20261015/report.md)。测试共 520 次请求，OpenSearch 260 次均在 5 秒内完成，重复首屏 P95 为 29.21 ms。测试不保证百万或千万篇全库仍满足 5 秒，也没有验证外接盘全库时的延迟。

## 本机部署

`compose.opensearch.yml` 固定 OpenSearch 3.9.0，单节点、JVM 堆 1 GiB、容器内存上限 4 GiB，只绑定 `127.0.0.1:9200`。本机开发实例关闭认证与 TLS，不用于公网。没有部署 Dashboards。

默认使用 `patent-platform-opensearch-data` 命名卷。本机目前通过 `.env` 设置：

```dotenv
OPENSEARCH_DATA_PATH=F:/patent-platform-opensearch/data
```

F 盘为 NTFS，开始迁移时约有 668 GiB 可用空间。旧命名卷保留了之前的两个 1,000 篇联调索引，没有删除。容器日志轮转最多保留约 30 MiB，避免长时间导入日志填满系统盘。

```text
docker compose -f compose.opensearch.yml config --quiet
docker compose -f compose.opensearch.yml up -d
docker compose -f compose.opensearch.yml ps
curl.exe http://127.0.0.1:9200/
curl.exe http://127.0.0.1:9200/_cluster/health
```

Windows / WSL 使用 `wsl -d docker-desktop -u root -- sysctl vm.max_map_count` 检查内存映射上限，至少应为 `262144`。停止本项目服务使用 `docker compose -f compose.opensearch.yml stop`，重新启动使用 `up -d`。`down` 默认保留命名卷；不要用 `down -v` 删除已有索引。回滚挂载只需恢复原目录配置，不应删除 F 盘新数据。

部署容器不会自动复制 PostgreSQL。全量回填和核对完成后，再启用业务连接：

```dotenv
OPENSEARCH_URL=http://127.0.0.1:9200
OPENSEARCH_TEXT_INDEX=patents_text
OPENSEARCH_SEMANTIC_INDEX=patents_semantic
```

重启项目服务使连接配置生效。在此之前，日常检索继续使用原 PostgreSQL，不能把只有样本的物理索引当作完整业务库。

## 配置与查询

| 配置                             | 默认值                  | 作用                                     |
| -------------------------------- | ----------------------- | ---------------------------------------- |
| `OPENSEARCH_TEXT_INDEX`          | `patents_text`          | 统一文本索引或业务别名                   |
| `OPENSEARCH_SEMANTIC_INDEX`      | `patents_semantic`      | 标题摘要向量索引或别名                   |
| `OPENSEARCH_TIMEOUT_MS`          | `10000`                 | 每次请求上限，回填可用独立进程配置 60000 |
| `PATENT_SEARCH_CANDIDATES`       | `200`                   | 融合排序候选窗口                         |
| `PATENT_VECTOR_SEARCH_ENABLED`   | `true`                  | 向量查询开关                             |
| `PATENT_VECTOR_FIELD`            | `title_abstract_vector` | 向量字段                                 |
| `PATENT_VECTOR_TOP_K`            | `100`                   | 语义候选上限                             |
| `PATENT_VECTOR_READINESS_TTL_MS` | `30000`                 | 向量数据可用性短期缓存                   |

旧 `OPENSEARCH_CORE_INDEX`、`OPENSEARCH_DESCRIPTION_INDEX` 已停止使用。只提供旧配置会明确提示迁移。应创建新的轻量物理索引，完成回填后设置 `OPENSEARCH_TEXT_INDEX`；不能直接将旧核心索引当作完整全文库。文本和语义索引不能同名。

支持 Basic 或 API Key 认证；HTTPS 使用系统信任链，不关闭证书验证。Embedding 使用 OpenAI Compatible `/embeddings` 协议，优先 `PATENT_EMBEDDING_*`，再复用 `OPENAI_EMBEDDING_*`，地址和密钥最后可复用通用 OpenAI 配置。模型版本和文献向量维度须一致，不同版本不混用。

`searchPatents` 是普通检索、报告和问答共用入口：

- 设置 `OPENSEARCH_URL` 后，主题检索使用 OpenSearch。检索工作台在未配置 OpenSearch 或连接不可用时使用 PostgreSQL 标题摘要检索，并明确标注不包含全文和语义匹配；认证、索引和查询错误不会自动降级。其他需要全文的接口仍按各自的范围要求处理。
- PostgreSQL 完整排序与统计在 3 秒内未完成时，工作台会尝试返回最多 10 条未排序候选，不统计总数、不提供翻页，并提示结果不完整；如候选查询仍超时则显示错误。大规模完整检索需配置合适的索引或 OpenSearch。
- `id`、文献号精确读取及正文读取仍访问 PostgreSQL。
- 默认关键词查标题、摘要和全部权利要求；`searchScope=title_abstract` 只查标题摘要，`all` 额外查说明书。改变范围只改变字段，不切换索引。
- 每个关键词采用短语匹配，条目之间 `any` 为 OR、`all` 为 AND。CJK 分词与旧 `ILIKE '%词%'` 不保证逐字符等价。
- 布尔式严格遵守原式，跳过向量通道。支持 `TIAB`、`TI`、`AB`、`CL`、`DESC`、`IPC`、`CPC`、`PA`、`PN` 及 AND/OR/NOT。跨权利要求、说明书的条件在同一文献求值。
- 文本字段不支持星号；IPC/CPC 支持前缀和星号，申请人与文献号支持显式星号。

## 创建索引和批量写入

`src/modules/patent-search/server/search/indexing.ts` 提供：

- `buildPatentIndexDefinitions(config)`：一个轻量文本索引的 mapping，长正文的 `_source` 排除规则在创建时确定。
- `buildPatentIndexDefinitions(config, dimension)`：额外生成标题摘要语义索引，实际维度由模型决定。
- `buildPatentIndexDocument(row)`：转换一篇完整文献，提取 JSON 正文值，规范 IPC/CPC，独立保留申请日、公开日和授权日，不混用日期。
- `indexPatentBatch(rows, config)`：每篇只写一个 `_id`，单批最多 500 篇，按 ID 幂等覆盖并检查部分失败。常规请求按约 8 MiB 拆分，大单文档单独发送，超过 95 MiB 明确报错，不能截断原文或静默跳过。

输入包含 `id`/`patent_id`、文献号、类型、标题、摘要、权利要求、说明书、申请人数组、IPC 数组、可选 CPC、三类日期、`updated_at`/`content_version`。版本须与 PostgreSQL 一致，用于排除过期向量。申请人及 IPC/CPC 推荐传数组，正文可传原 JSON。

```ts
const config = getPatentSearchConfig();
if (!config) throw new Error("尚未配置 OpenSearch");
const request = createSearchRequest(config);
for (const [index, definition] of Object.entries(
  buildPatentIndexDefinitions(config),
)) {
  await request(index, definition, "PUT"); // 仅首次创建，不覆盖已有索引。
}
await indexPatentBatch(rowsFromEtl, config);
```

全文只在倒排中保存，首屏仅返回元数据和标题摘要高亮。`matchedSnippets` 不再包含权利要求、说明书高亮，避免对缺少 `_source` 原文的字段做高亮。需要完整证据时，使用已有 `getPatentComparisonMaterials` 或详情读取按 ID 回 PostgreSQL，不在首屏自动读取数百篇正文。

## 受控回填与发布

`src/modules/patent-search/server/search/backfill.ts` 的 `backfillPatentTextIndex` 接受 PostgreSQL `pool`、物理索引配置、进度文件路径和可选容量检查、任务信号、进度回调。

1. 加进程锁，核对集群 UUID、数据库指纹、物理索引名和轻量 mapping。拒绝向业务别名回填，拒绝无进度续写非空索引。
2. 按 UUID 主键游标读取，最多 4 批并发，最多预读一个窗口。窗口全部成功后才原子保存游标，部分成功时不推进，续写按 ID 安全覆盖。每个请求都有超时，传入任务信号也不会取消请求时限。
3. 基础扫描后根据 `created_at` / `updated_at` 追补构建期间新增或更新的文献。它不是持续 CDC，不自动处理删除；持续同步需要后续接入 ETL。
4. refresh 后核对当前源表和索引数量，不一致时继续追补，最多三轮。仍不一致就保存错误停止，不能发布别名。
5. 完成后恢复 1 秒刷新、flush，保存 `complete`。`src/modules/patent-search/server/search/activation.ts` 再次核对完成状态、集群和数量，使用一次 `_aliases` 请求原子切换业务别名。

数量一致不能证明每个版本绝对同步；在线更新、删除、CDC 和版本审计仍需单独处理。重建始终使用新物理索引，保留旧索引作为回滚来源。没有公开可匿名调用的管理、初始化或回填 API。

`maxDocuments` 可用于有限联调，保存同一游标供全量继续，不会标记成已完成。当前物理索引为 `patents_text_v1_20261015`，目标业务别名为 `patents_text`。

| 本机结果文件（`output/opensearch/`） | 内容                                                         |
| ------------------------------------ | ------------------------------------------------------------ |
| `full-backfill-progress.json`        | 游标、基础处理数、增量处理数、源表和索引核对数量、阶段及错误 |
| `backfill-runtime.json`              | 当前或最近进程 PID、模式、开始时间和状态                     |
| `backfill-events.jsonl`              | 阶段事件与定期进度                                           |
| `activation-result.json`             | 全量完成后的别名发布结果；是否更新业务环境另行记录           |
| `f-drive-smoke-check.json`           | F 盘首批 1,000 篇真实检索和空向量验证结果                    |

`processed` 是基础扫描数；`deltaProcessed` 可包含更新重写；最终篇数以核对后的 `indexedCount` 为准。未 refresh 的数据可能尚未计入 `_count`，不能据此判断写入丢失。当前入口逐窗口核对 F 盘身份文件；F 盘低于 40 GiB、系统盘低于 2 GiB 就停止并保存进度。外接盘需要保持连接。

## 空向量、融合与分页

向量预检查在 Embedding 前执行：

| 情况                           | `retrieval.vector.status` | 行为                                 |
| ------------------------------ | ------------------------- | ------------------------------------ |
| 索引不存在                     | `missing_index`           | 空向量结果，不调用 Embedding         |
| 索引没有向量字段               | `missing_field`           | 同上                                 |
| 没有当前模型版本的已填充向量   | `empty`                   | 同上                                 |
| 字段和数据可用                 | `ready`                   | 生成查询向量并执行 k-NN              |
| 功能关闭                       | `disabled`                | 不检查索引，不调用 Embedding         |
| 布尔式或无查询文本             | `skipped`                 | 只查关键词                           |
| 认证、网络、维度、候选校验失败 | `error`                   | 保留关键词结果，记录警告和服务端错误 |

只有明确 `index_not_found_exception` 的 404 视为缺少向量索引，普通代理 404 和认证失败不能伪装成空数据。可用性检查使用 `size:1`、不精确计数，默认缓存 30 秒；新数据 refresh 可见且缓存过期后自动参与检索。别名只查询有映射的具体索引，维度不一致则报错降级。

每篇标题摘要向量至少需要专利 ID、版本、模型版本、向量及元数据过滤字段。使用支持过滤的 Lucene HNSW，过滤 IPC、申请人、公开日和类型。向量候选回查同一个文本索引，重新验证元数据、文献版本和“全部关键词”，排除孤立或过期记录。

- 只有关键词时保留关键词排序和计数；语义候选按 ID 去重后与关键词做 RRF。
- 明确公开日排序仍按公开日，空值最后；卡片显示申请日。
- 相关性融合返回有限候选，默认窗口 200，不把候选数称为全库精确命中数。
- 关键词精确统计上限 10000，`totalIsExact:false` 表示下界或有限候选数量。
- 普通分页最多浏览前 10000 条；相关性融合不能越过候选窗口。海量导出应另用 PIT/search_after，不能调大窗口当作导出。
- `matchSources` 区分 `keyword` / `semantic`，片段按纯文本呈现。

## 验证与历史结果

```text
node --test tests/patent-search/opensearch-patent-search.test.cjs tests/patent-search/patent-backfill.test.cjs tests/patent-search/search-strategy.test.cjs
node node_modules/typescript/bin/tsc --noEmit --incremental false
```

回填测试包含文件原子替换；Windows 沙箱若限制临时文件替换，应在正常文件权限环境运行测试，不应改成不安全的直接覆盖进度。

- 原双索引的 1,000 篇结果保存在 `output/opensearch/index-build-status.json`，是历史记录，不代表新库已完成。
- 10 万篇对照测试及清理记录保存在 `output/search-benchmark-20261015/`，报告与校验值保留，不改写历史测量。
- F 盘首批验证确认 `_source` 没有长正文，但权利要求与说明书仍可查询，申请日正确，缺少向量时无 Embedding 调用。全量进度以实时结果文件为准，不能把这 1,000 篇当作全库。

Docker Desktop 曾因 `dockerInference`、`engine.sock` 遗留通信文件启动失败。本机退出相关进程，核实临时目录内容后将其改名备份并重建，未重置 Docker 或删除数据盘。备份仍在原目录同级，不应对任意目录批量执行此恢复操作。[问题记录](https://github.com/docker/desktop-feedback/issues/625)。

参考：[Docker 部署与 WSL 要求](https://docs.opensearch.org/latest/install-and-configure/install-opensearch/docker/)、[向量索引](https://docs.opensearch.org/latest/vector-search/creating-vector-index/)、[多字段查询](https://docs.opensearch.org/latest/query-dsl/full-text/multi-match/)。
