# 文字任务统一使用 DeepSeek

2026-11-28 按任务职责调整模型入口，当前实际配置如下：

| 任务 | 当前模型 | 入口 |
| --- | --- | --- |
| 专利检索、检索式、关键词、IPC、同义分组 | deepseek-v4-flash | structured / agent |
| 技术单元、L1/L2 分层、X/Y/A 判断及复核 | deepseek-v4-flash | structured |
| 报告结论、交底书优化、问题检测、术语解释、问答与会话摘要 | deepseek-v4-flash | text / structured / agent |
| 文件正文和交底书栏目解析、单篇专利全文解析 | qwen3.8-flash | parser |
| 页面转录、图片分析、附图识别 | qwen3.8-flash | vision |
| 附件材料整理 | deepseek-v4-flash（保持原配置） | material |

业务文字任务的 `OPENAI_STRUCTURED_*` 和 `OPENAI_AGENT_*` 留空时继承 `OPENAI_CHAT_MODEL / OPENAI_BASE_URL / OPENAI_API_KEY`。本机没有独立覆盖，实际使用 DeepSeek；其他电脑若残留 Qwen 覆盖项，需清空或改为目标 DeepSeek 服务。

文件解析使用新增的 `OPENAI_PARSER_*`，默认继承 `OPENAI_VISION_*`，以保留原解析服务。解析协议仍使用视觉侧的独立设置；文字任务改用文本侧的 JSON 与工具协议。原有 Schema、原文核验、审批和取消规则保留。Embedding、重排和 OpenSearch 不属于文字生成模型，继续使用各自专用服务。

检查点身份加入路由版本及解析、材料模型配置，模型切换后不会复用旧路由的阶段结果。开发服务会重新加载代码；生产/standalone 部署需要重新构建并重启。

## 本次验证

- 当前加载配置：structured、agent、material、会话记忆为 DeepSeek；parser、vision 为 Qwen。
- 56 项针对性回归全部通过，覆盖真实 SDK 请求、协议隔离、文件解析到关键词的边界、分类取消续接及报告后台生命周期；TypeScript 类型检查通过。
- 合成材料的真实接口测试：关键词、IPC、检索式、Mastra 文字生成、X/Y/A 分类与独立复核，共 7 次请求均为 `deepseek-v4-flash`，全部通过业务检查。
- 本地 3001 检索报告准备 HTTP 接口：合成文本约 7.5 秒返回 200，输出 5 项技术特征。
- 扩展模块回归：855 项中 838 通过、15 失败、2 跳过。失败涉及旧测试依赖未模拟、严格 Schema/旧汇总契约、方案结构样例、检索恢复和页面文案断言；不能据此宣称整套项目全部测试通过。本次未通过改变业务校验来迁就旧断言。

诊断记录位于 `output/diagnostics/deepseek-task-routing-*-20261128.*`；真实测试未发送用户文件或创建业务报告。
