# 关键词与 IPC 推荐评测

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
- IPC 初始权重为特征语义 30%、相似专利 30%、字典 20%、领域及层级 15%、核心词语义 5%。相似文献少于 10 条时按比例降低统计权重。没有同族号时按文献去重。词扩展权重为语义 30%、区分度 25%、共现 20%、领域 15%、来源 10%。指标不可用时按剩余权重归一化。
- 独立试查针对标题、摘要和权利要求。前五篇的词组覆盖只是相关性线索。正式检索仍按工程师确认的检索式和筛选条件运行。语料服务失败时统计显示不可用，不能把它记为零命中。
