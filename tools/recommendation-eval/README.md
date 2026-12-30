# 关键词与 IPC 推荐评测

**Windows 一键调优**　双击 `tune-all.cmd` 自动执行 RUN、扩展词与 IPC 权重搜索、FLOW，并打开完整报告。正式模式将向已配置的模型服务提交评测材料，可能计费。详见 [V4 一键调优](ALL.md)。原工具参数的应用和回滚仍然独立。

新增 [技术特征拆解、核心词权重与检索价值联合评测](PIPELINE.md)。Windows 双击 `compare-associations.cmd`，输入 DRY 联调，EXPORT 导出标注模板，FLOW 正式评测。新模块独立出报告，不能通过旧权重入口应用。

验收机 PostgreSQL 全量技术关联知识库请运行 `compare-associations.cmd`。建库、八部分类测试及同题对比详见[全库评测说明](ASSOCIATION.md)。原权重调优入口仍可独立使用。

## 腾讯 TokenHub 4096 维模型

使用 `kinfra-vl-embedding-8b` 时，API 根地址填 `https://tokenhub.tencentmaas.com/v1`，单独设置向量密钥。平台与离线工具会按[腾讯多模态向量接口](https://cloud.tencent.cn/document/product/1823/133515)逐条请求文本。每次请求只有一个结果，多条输入会融合到同一向量中。全库重建前请核对账号限额及费用。

关键词聚类使用 `OPENAI_EMBEDDING_*`。如果同时配置了 `PATENT_EMBEDDING_*`，请确认其模型、地址与密钥一致。为新模型设置独立的 `PATENT_EMBEDDING_VERSION`、`IPC_REDIS_VECTOR_KEY` 和专利语义索引，全部验证后再切换平台配置。保留原字典键、文本索引和回退配置。

新版读取端同时接受 JSON 数组和紧凑格式。内存有限时，可在新键上设置 `IPC_REDIS_VECTOR_FORMAT=f32le`，按小端 Float32 保存已归一化的向量，以 Base64 编码写入 Redis。80,005 条 4,096 维向量的编码内容约 1.63 GiB，还需为 Redis 管理开销、备份及其他服务预留空间。旧版读取端只能识别 JSON，请避免让它指向新格式的键。

## 验收机使用公司内部向量模型

如果验收机显示 `IPC_VECTOR_INCOMPLETE` 且 Redis 中的旧向量由其他模型生成，保留本机现有的模型配置。只需要重建 IPC 字典向量，专利全文索引和专利语义索引都不会改动。

1. 双击 `check-recommendations.cmd` 可只读核对文本索引、Redis 库号、向量键的字段总数和匹配条数。诊断在 `output/recommendation-eval/ipc-check.txt`，不含原始服务地址、Redis 密码和 API 密钥。仅检查时不会请求模型。
2. 在验收机项目目录双击 **`rebuild-ipc-vectors.cmd`**。它和平台使用相同的模型读取顺序，优先取 `PATENT_EMBEDDING_MODEL` 和 `PATENT_EMBEDDING_BASE_URL`，各自为空时取对应的 `OPENAI_EMBEDDING_*`。版本取 `PATENT_EMBEDDING_VERSION`。核对窗口中的公司内网服务、模型名、Redis 主机、库号和 IPC 向量键。错误时直接按回车退出。切换会影响所有共用该键的服务。校验期间当前向量、历史备份和新建临时向量会同时占用内存，请预留空间并避免与其他建库任务并行。
3. 输入 **BUILD** 回车。脚本只向当前配置的向量服务发送 IPC 字典文本，按服务商规则可能产生费用。先分批保存到本机 `output/recommendation-eval/ipc-cache`，再写入 Redis 临时键，分批回读校验。80,005 条、2,560 维时，本机 Float32 数据约 782 MiB，Redis 的 JSON 格式另需数 GB。实际用量取决于模型维度和服务端配置。中断后可重新双击并输入 BUILD，已完成的批次会复用。若同一地址和模型名下更换了模型，请相应更新版本标识并核对专利向量检索配置。
4. 脚本校验字典和临时键后切换 `IPC_REDIS_VECTOR_KEY` 指向的 Redis 数据。旧键会改名备份，位置记录在 `output/recommendation-eval/ipc-redis-backup.json`。切换后再次校验全部向量。**校验通过后**，脚本保留刚换下的这一份旧向量，清理该键下由重建工具生成的更早备份，并移除本轮使用的 `ipc-cache` 断点批次。评测报告和其他任务的文件会保留。中断或校验失败时不执行这两项清理。若 Redis 拒绝 SCAN，脚本仅清理本机切换记录能识别的旧备份。清理受限时窗口会提示。
5. 等待显示“重建成功”和完整匹配数，重启平台，双击 `tune-recommendations.cmd`。如仅为回传评测报告，询问应用权重时直接按回车。仅压缩 `output/recommendation-eval` 中本轮日期目录，按公司要求分享。不要传 `.env`、缓存、备份或含内网地址的截图。
6. 若需恢复旧 Redis 向量且有备份，在项目目录运行 `rebuild-ipc-vectors.cmd --rollback`，核实目标后输入 ROLLBACK。恢复后，刚换下的向量成为最近一份备份。请核对原模型配置并重启平台。推荐权重回退另用 `tune-recommendations.cmd --rollback`。

Redis 需支持 HSCAN、HMGET、HLEN、HMSET、EXPIRE、WATCH、MULTI、EVAL、RENAME 和 PERSIST 等读写命令。历史备份清理使用 SCAN、TYPE 和 UNLINK，旧版 Redis 可使用 DEL。只读账号无法完成重建。

## Windows 全库复测

使用项目源码或带源码和新版生产构建的 Windows 更新包。已有便携版可沿用原来的 Node.js 24、依赖和 `.env`。只有 `.next` 运行产物的精简包无法独立运行此工具。开发环境也可在装好依赖的项目根目录运行，无需启动网页或 3000 端口。

1. 核对目标机的 `.env` 和 `.env.local`。确认 `OPENSEARCH_URL`、`OPENSEARCH_TEXT_INDEX` 指向完整文本索引，例如 `patents_text`。请与实际全库篇数对照，避免继续使用 `patents_text_sample`。脚本读取系统环境变量、`.env.local`、`.env`，前者优先。
2. 确保 Redis 中的 IPC 字典与向量已建好，核对 `REDIS_URL`、`IPC_REDIS_KEY`、`IPC_REDIS_VECTOR_KEY` 及建库所用的向量地址、模型和版本。文字模型沿用平台结构化任务配置。可先在命令提示符运行 `tune-recommendations.cmd --check`，检查索引篇数、匹配的 IPC 向量数和当前权重。此操作不调用收费模型，也不检查模型服务是否在线。
3. **双击项目根目录的 `tune-recommendations.cmd`**。脚本读取专利库、Redis 并调用已配置的模型服务，按服务商规则可能收费。默认 48 道扩展词题会请求文字模型，扩展词和 IPC 题会请求向量服务。IPC 只使用公开专利标题构造查询。自备题的输入会交给配置的模型，请使用适合该环境的数据。
4. 等待完成，浏览器会打开本地中文报告。请先查看验证集、失败原因和退步项。仅在有通过验证的建议时，输入 **Y** 并按回车才会应用。直接回车保留当前权重。应用或回退后，重启已更新的专利平台服务。线上每个进程首次读取权重后缓存，文件无效时回退到内置值。
5. 结果保存在 `output/recommendation-eval`。最近报告为 `latest.html`，每轮单独保存 `report.html`、`report.json`、`proposed.json`。默认模式还会保存 `cases.json`，可用相同题目复测。报告含题目、专利编号、推荐与参考答案，请按业务需要保管。评测命令不写回专利索引、Redis、模型或环境配置。

### 常用命令

在项目根目录打开 CMD 运行。带参数运行时只做指定操作，不弹出确认，普通评测只保存建议。

| 命令 | 用途 |
| --- | --- |
| `tune-recommendations.cmd --check` | 只读检查，无模型费用 |
| `tune-recommendations.cmd --count 200 --seed 42` | 保留 48 道关键词题，另抽 200 道 IPC 题，固定抽样种子 |
| `tune-recommendations.cmd --cases "D:\评测\review.json"` | 只复测自备题，可使用旧报告目录下的 cases.json |
| `tune-recommendations.cmd --apply` | 备份并采用最近一次通过验证的权重 |
| `tune-recommendations.cmd --rollback` | 恢复上一次应用前的权重，单步回退 |
| `tune-recommendations.cmd --allow-sample --count 10` | 小库联调，也会调用模型，样本库结果不可应用 |

Windows 脚本会查找项目目录的 `node.exe`、上一级的 `runtimes\node\node.exe` 和系统 Node。macOS 或 Linux 可运行 `node --experimental-transform-types tools/recommendation-eval/tune.cjs --check`，去掉 `--check` 即运行评测。若需交互确认，可以指定 `--interactive`。

### 如何决定采用哪套参数

- **关键词**使用 `keywords.json` 里的 48 组示例，包括机械、能源、电子、材料、环保、农业和建筑。每题含核心词、语境、可接受的扩展词。候选来自模型、相似专利和 IPC 字典。专利标题、摘要、权利要求及说明书中的重复短语在本地提取，只有用户查询和模型候选参与在线向量计算。参考答案只用于打分。按归一化后的词精确匹配，未列入词表的有效同义词也可能失分。综合分为 60% nDCG@5 加 40% Precision@5。前五的空位计为未命中。
- **IPC**默认从实际文本索引随机抽候选，按 IPC 小类轮流选取最多 100 篇。用标题生成技术主题，用登记的完整分类号作为参考。排除题目自身和可识别的同族，缺少同族号时可能高估成绩。综合分为 65% Recall@5 加 35% MRR@5，每个明确标出的误荐再扣 0.1 分。字典无候选时按空结果计分，避免把备用大模型的分类当作权重调优效果。
- 同主题、同族、同文献和指定的同一组不会跨训练与验证集。约四分之三用于挑选权重，剩余约四分之一用于验证。每道题只计算一轮候选和统计，所有权重复用。各评分维度两两转移 5 或 10 个百分点，包含当前和出厂参数，同分时保留当前值。每次运行有模型波动，跨版本比较建议固定题目、模型、种子和数据快照。
- 每种推荐单独判定。训练集至少 20 个独立有效组，验证集至少 10 个。两边的有效率均须达到 90%。训练分须提高，验证综合分至少提高 0.005，且至少两个独立验证组有改善。关键词 Precision@5 或 IPC Recall@5 不得下降，已标明的误荐不得增加。IPC 还要求至少一半有效题有相似专利证据。样本或测试索引、总数不超过 150 篇时只允许联调。
- 自动抽题使用登记分类作弱标签，内置词表也只覆盖部分业务。请用工程师核过的独立题库再确认，不宜在同一份验证集上反复选参。报告分数不能代表正式检索最终召回率。工具只调整关键词扩展和 IPC 评分，不更改生成模型、核心词抽取、候选数量或检索公式。

### 自备题库

文件为 UTF-8 JSON 数组。关键词题填一个核心词和 `expected.expansions`，IPC 题填 `expected.ipc`，可加 `negativeIpc`。同一题可以同时评估两项。无需填写 `actual`，脚本会实时请求。库内题应提供 `reference.patentId` 和已知的 `familyId`，也可指定 `group` 归并相似题。以下单题仅演示格式。

```json
[
  {
    "id": "动力电池散热",
    "group": "电池热管理",
    "input": { "keywords": ["液冷板"], "featureText": "动力电池模组散热" },
    "expected": { "expansions": ["水冷板", "冷板", "冷却板"], "ipc": ["H01M10/613"] }
  }
]
```

### 运行异常

- 检查数为 150 或仍指向样本别名时，先核实目标电脑的全库索引和配置优先级。
- IPC 向量不完整时，检查模型地址、名称、版本及 Redis 键是否与建库时一致。仅做检查可执行 `node --experimental-transform-types tools/portable-runtime/vectorize-ipc.cjs --check-vectors`。调优工具不会补建或替换向量。
- 全库词频或相似文献查不到统计时，核查 OpenSearch 字段、分片和耗时。在线统计查询限时约 2 秒，超时题会标记失败。连续 4 道题失败会停止该组，另一组仍可评测。退出码 0 表示流程完成，1 表示检查或运行出错，2 表示至少一项评测中断。
- 应用前会比对本机模型、索引配置和基准权重。新参数在 `output/recommendation-eval/active.json`，上一版本在同目录的 `previous.json`。保留该目录以便后续回退。直接替换源码不会改变旧版预编译服务，请使用包含最新构建的更新包或重新构建。

## 回放与标注

在项目根目录运行以下命令。第一条读取改动前的四个通用词样例。第二条请求运行在本机 3000 端口的推荐接口，会使用该服务配置的模型。计时排除首次预热。第三条只读访问配置的专利文本索引，从前 500 条有摘要和分类的记录中轮流抽取不同 IPC 小类，最多 50 条。

```sh
node tools/recommendation-eval/evaluate.cjs tools/recommendation-eval/smoke.json
node tools/recommendation-eval/evaluate.cjs tools/recommendation-eval/smoke.json --live-ipc
node --env-file=.env tools/recommendation-eval/seed.cjs > review.json
```

四个样例的目标分类是开发回归检查，不能代替工程师标注。抽样文件中 reference.recordedIpc 仅供人工核对。标注前请改写摘要，去掉答案和公开号线索，按同族划分训练集和验证集。用已入库的专利作为题目时，核对召回结果并排除题目自身及同族，防止高估召回率。

每行样本具有以下字段。

| 字段 | 含义 |
| --- | --- |
| input.keywords、input.featureText | 提交给推荐接口的关键词和技术背景 |
| expected.core、expected.expansions | 人工确认的核心词、可接受的扩展词 |
| expected.ipc、expected.negativeIpc | 可接受的分类号及明确无关的分类号，按完整编号精确比较 |
| expected.patents、expected.irrelevantPatents | 已知相关、已判定无关的公开号 |
| actual.keywords、actual.ipc、actual.patents | 待评版本的词、分类号、按实际检索顺序排列的文献 |
| actual.offered、actual.accepted、actual.ms | 展示的新候选、接受的候选、请求耗时毫秒 |

保存为 JSON 数组后运行 `node tools/recommendation-eval/evaluate.cjs review.json`。默认对每项指标分别计算有效样本数和算术平均，耗时取最近秩 P95。缺少标注时输出 null。前 20 条中存在未判文献时不计算该题精度。已知相关文献按前 50 篇计算召回。加 `--live-ipc` 只重跑 IPC，其他指标需提供对应实际结果，避免混用旧版结果。

推荐依据面板支持主动下载本次选择记录。记录只包含候选和当前选择，不含交底书原文。导出前已存在的条件不参与采纳率计算。采纳率不能单独证明专利相关性，未勾选也不能自动算作负例。

## 运行与核对

- 配置 REDIS_URL、IPC_REDIS_KEY、IPC_REDIS_VECTOR_KEY 以及与建库一致的向量模型和地址。服务启动后异步预读 Redis，每次 100 条，最多并发 3 批。同进程复用，同一台机器上的多个进程各自占用内存。80,005 条 1,024 维 Float32 向量本体约 313 MiB，另需预留字典、分词及 Node 运行空间。
- GET /api/report/ipc-recommendations 返回本进程状态、已加载数和总数。加载中前端只查询状态，就绪后重取一次候选。缺失项不会在启动阶段调用付费模型补建。失败后间隔 60 秒可由下一次推荐重试。IPC_PRELOAD=false 可停用启动预读。
- 使用固定版本键时可设 IPC_DICTIONARY_VERSION。修改不可变字典后需更新该版本并重启。未设置时每五分钟由下次请求重读，内容一致则复用原索引。
- IPC 默认权重为特征语义 25%、相似专利 30%、字典 10%、领域及层级 15%、核心词语义 20%。相似文献少于 10 条时按比例降低统计权重。文字、向量两路按各自的分数和顺序融合，双路命中和同族文献只计一票。没有同族号时按文献去重。技术对象和手段同时匹配时额外加分，推荐分不是概率。
- 相似专利统计复用特征向量。语义候选先回查文本版本，排除评测原文和已知同族。当前 Lucene 余弦索引采用初始分数下限（腾讯 0.80，其他模型 0.75），并保留不低于最佳有效分数 94% 的文献。更换索引引擎或距离度量后需复核阈值。该阈值只用于推荐的辅助统计。正式检索仍遵守用户选择。
- 关键词排序分别比较核心词和上下文语义。共现权重用于关系类型和关联词共现，原词与同义词无须同时出现。至少两篇不同样本支持同一 IPC 小类后才统计该领域新增量。新增同领域篇数仅供参考，不能代替逐篇相关性判断。腾讯查询向量在当前进程按配置和文本摘要缓存 120 秒，最多 256 条，收到限流响应后暂停新请求并暂时降低并发。
- 独立试查针对标题、摘要和权利要求。前五篇的词组覆盖只是相关性线索。正式检索仍按工程师确认的检索式和筛选条件运行。语料服务失败时统计显示不可用，不能把它记为零命中。
