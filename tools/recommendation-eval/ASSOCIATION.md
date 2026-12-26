# PostgreSQL 技术关联知识库 · Windows 验收说明

V4 可双击 **tune-all.cmd** 完成 [一键调优](ALL.md)，统一运行 RUN、扩展词和 IPC 权重搜索、FLOW。启动即调用已配置的模型服务，可能计费。仅本地联调可在 compare-associations.cmd 输入 DRYALL。

v3 新增 [三项联合评测](PIPELINE.md)。输入 DRY 本地联调，EXPORT 导出人工标注模板，FLOW 评测拆解策略、核心词权重和检索价值。FLOW 会将留出题标题、摘要、特征、原文词对和候选词提交至配置的模型服务，可能计费。原有 RUN 和 LOCAL 保持原用途。文中重新建库的说明针对更早的本地文件版，v2 PostgreSQL 同版本可直接续用。

本包只更新调优工具。建库直接读取 PostgreSQL，正式对比使用现有 OpenSearch、Redis、文字模型与 4096 维向量服务。不会重建索引、修改原始专利表或切换线上推荐。

## 现在更新哪些文件

将压缩包解压至原应用目录，使以下两项与现有的 `.env`、`node_modules` 同级。便携版通常为 `app` 目录。

- **compare-associations.cmd** 为新版入口。同名旧脚本可先备份再替换。
- **association-pg-kit** 为本包独立目录，整个目录一起复制。旧版 `association-kit` 和历史报告可以保留。新版从 PostgreSQL 重建，不导入旧文件里的统计或进度。

保留现有 `.env`、`.env.local`、`.next`、`node_modules`、Node、`src`、`start.cmd`、权重与数据。无需停平台。使用原有 Node.js 24 或更新版本及项目依赖，不需要额外安装数据库。

## 推荐操作

1. 在应用目录的 CMD 中执行 `compare-associations.cmd --check`。它只读取数据库结构、版本、文献总量和模式权限，不写库、不调用模型。检查篇数是否与验收全库一致。若不一致，先核对 `CNIPA_PG_HOST`、`CNIPA_PG_PORT`、`CNIPA_PG_DB`、`CNIPA_PG_USER`、`CNIPA_PG_PASSWORD`。已有平台配置无须重复填写。
2. 双击 **compare-associations.cmd**。建库只连接 PostgreSQL，第一次运行会在同一数据库创建 `recommendation` 模式和表。按专利 UUID 每 300 篇分批，数据和进度同时提交。中断后重新双击可续跑。建立词频时可能长时间没有输出，建议安排在空闲时段，保持专利数据和索引稳定，预留数据库磁盘与临时空间。
3. 核对扫描篇数、权利要求和同族号覆盖量、IPC 大类数量。仅建库时直接回车即可。需要正式评测时输入 **RUN**。输入 **LOCAL** 仅用词典与语料跑通流程，也需要 OpenSearch 和 Redis，不调用文字或向量模型。
4. RUN 先核查文本索引、4096 维向量字段与版本记录、Redis 的 IPC 字典和向量。题目标题、核心词、固定题语境与候选词会发往当前配置的模型服务，可能计费，请确认适合使用这些数据。不会将全库正文提交模型。连续四道题失败时暂停请求，修复服务后重新运行。相同条件下复用已成功题，补算失败或未完成题。
5. 查看 `output\recommendation-eval\association\latest-live.html`。LOCAL 报告为 `latest-offline.html`。按知识库版本分目录保存 HTML 与 JSON 明细。评测题目、断点、成功题结果及完整报告同时保存在 PostgreSQL。导出文件内含专利标题和查询内容，请按业务范围保管。

## 数据库权限与结构

工具通过项目原有 `pg` 驱动连接。账号需能访问 `cnipa`，读取 `cnipa.patent` 与 `cnipa.patent_ipc`。专利编号和分类表的 patent_id 使用 UUID。建议确认 patent_ipc.patent_id 已有索引。工具不修改这些表，也不向这些表增建索引。

若账号有建模式权限，首次运行可自动初始化。若无权限，数据库管理员可先在目标数据库创建 `recommendation` 模式，在该模式存在时执行包内 `association-pg-kit\tools\recommendation-eval\association-schema.sql`，再为调优账号授予该模式的 USAGE 和这 8 张表的 SELECT、INSERT、UPDATE。预建完毕后调优账号可无需 CREATE 权限。工具不会自动提权。

| recommendation 下的表 | 用途 |
| --- | --- |
| build_progress | 建库版本、游标与扫描进度 |
| patent_keywords | 逐篇特征词、IPC、留出标志、倒排索引 |
| class_pool | 三位大类抽样池 |
| keyword_stats | 全量和排除测试集后的词频与分类频次 |
| ipc_keyword_stats | 双向 IPC 与技术词关联缓存 |
| keyword_relations | 技术词之间的关联缓存 |
| evaluation_cases | 冻结的真实题和固定对照题 |
| evaluation_results | 各轮成功题、评分与报告 |

全库保留每篇专利的特征和分类关系。查询或评测时再按需从倒排索引计算关联程度，保存支持数至少 2 的高频关联项，避免预先展开所有词对。两张关联缓存表在第一次查询之前可以为空。源表增删改、抽样种子、每类题量或建库字段变化会创建独立版本。请保持参数一致以复用断点。旧版本不会自动清除。

## 验收后如何上线

**本包只做建库与对比。确认报告后，不要把 HTML、JSON 或本包目录复制到平台代码中，也不要运行旧权重工具的 --apply 来启用知识库。** 报告里的知识库版本和评测编号用于确认采用哪一次结果。未通过时保持现有服务。

若确认采用，保留验收库的 `recommendation` 数据。上线需另行接入 PostgreSQL 关联查询和已验收的排序逻辑，指定已验证的知识库版本，使用包含 IPC 推荐与关键词推荐两条路径的新平台生产构建。当前便携版需用匹配的应用更新包发布，备份旧版、停服务、整套更新 `.next` 和配套运行文件并重启。只换单个源码文件、调优脚本或 `active.json` 无法让现有预编译服务使用知识库。生产构建不在此验收工具包内。

线上读取使用全量统计，独立测试使用排除测试文献的统计。部署后复查典型查询、响应速度、异常回退及实际读取版本。保留原配置和上一版服务，以便回退。若用同一数据库，无需搬运专利或知识库；也无需因这次变更重建 OpenSearch、Redis 或 4096 维向量。

## 评测口径

- 标题前 160 字、摘要前 800 字及可用的权利要求前 600 字参与提词，每篇保留最多 18 项和全部有效 IPC。未识别到权利要求时使用标题和摘要。可用 `CNIPA_PATENT_CLAIMS_COLUMN` 指定已有字段。无有效 IPC、缺少术语和缺少同族号的数量单列。
- 默认每个三位大类选取 3 道不重复的真实专利题，少样本大类优先。多标签题分组可以重叠，总分只计一次。真实 IPC 题用登记号评估，真实关联词题用标题外的正文词作弱标签。另有按 A 至 H 八部覆盖的 8 道 IPC 示范题、52 道固定关键词题，分别统计。共现不等于同义。缺失大类单列，不记零分。
- 关联评估排除所有留出文献、可识别的同族和同标题文献。原检索和词频查询会排除当题及已知同族。缺少同族号时可能存在近重复。每题只采集一次模型候选。新侧在原排序上叠加由共同文献数与频率计算的证据，至少 3 篇共同支持且关联分达到 0.18 才新增候选。没有用测试成绩反复调整参数。
- 先核对源表、文本索引、向量记录数量、失败题、空结果、退步题和各领域覆盖。记录数相等不能证明逐篇索引一致。数据版本在评测期间变化时报告无效。退出码 0 表示完成，1 表示中断，2 表示有未计入的题、文献总量不一致或评测期间数据变化。

## 非交互命令

| 命令 | 用途 |
| --- | --- |
| `compare-associations.cmd --check` | 只读核对 PostgreSQL 数据源 |
| `compare-associations.cmd --per-class 3` | 仅建库，不请求模型 |
| `compare-associations.cmd --compare` | 正式对比，使用模型 |
| `compare-associations.cmd --offline` | 词典和语料对比 |
| `compare-associations.cmd --lookup 焊缝跟踪` | 用全量视图查询相关分类和技术词 |
| `compare-associations.cmd --lookup B23K9/127` | 查询这一分类的相关词 |
| `compare-associations.cmd --per-class 10 --seed 42 --compare` | 指定抽样规模和种子 |
| `compare-associations.cmd --without-claims --per-class 3` | 建库时不读权利要求 |
| `compare-associations.cmd --allow-sample --per-class 1 --offline` | 仅限样本联调 |

完整新版源码也可使用 `tune-recommendations.cmd --associations --compare`。独立包请使用 `compare-associations.cmd`。macOS 或 Linux 可在项目根目录执行 `node --experimental-transform-types tools/recommendation-eval/association.cjs --check`。
