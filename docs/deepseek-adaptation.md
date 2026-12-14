# DeepSeek 模型适配

## 生效与部署

更新项目源码后，需要重新构建、部署并重启业务服务；桌面诊断程序独立于业务服务。

系统默认使用 `AI_STRUCTURED_OUTPUT_MODE=auto`：识别到 DeepSeek 或 Qwen 时，结构化任务改用 `response_format: {"type":"json_object"}`，通过提示词提供 Schema，并由原 Zod 契约校验输出。其他模型保留原来的默认方式，不修改已有模型地址或密钥。文件解析及视觉模型读取独立的 `AI_VISION_STRUCTURED_OUTPUT_MODE`，其余文字任务使用文本协议配置。

2026-11-28 任务路由更新：专利检索、检索式、检索报告、X/Y/A 分类、技术特征、关键词、IPC、交底书优化与问答的文字任务统一继承 DeepSeek Chat；文件正文/栏目解析通过独立 `OPENAI_PARSER_*` 保留原解析模型，图片仍使用 `OPENAI_VISION_*`。附件材料整理的 `OPENAI_MATERIAL_*` 配置保持独立。结构化和智能体覆盖项通常留空，防止旧的 Qwen 覆盖配置继续生效。路由版本加入检查点身份，避免模型切换后复用旧模型的阶段结果。

2026-11-28：适配覆盖共用 LangChain 结构化链、手动 `jsonResponseFormat` 调用及 Mastra/AI SDK 传输层，包括交底书、技术特征、关键词、IPC、专利解析、报告分类及智能体结构化输出。Qwen 自动 JSON 模式不连带降级原生工具协议；思考参数仍按各模型配置分别处理。

显式选择 `json_schema` 时，含可选字段或自由对象的契约使用非严格 Schema，并向 SDK 传入普通 JSON Schema，避免其将 Zod `.optional()` 当作严格字段处理。业务字段不强行填值或改为 null，最终仍使用原 Zod 校验；全部必填的封闭对象继续保留严格 Schema。`prompt_json` 仍可用于不支持 response_format 的部署。显式模式需要所部署服务支持，适配不会通过自动重复调用猜测服务能力。

通用 JSON 模式只保证格式约束，不能视为语义和原文依据已经通过核验。必填字段缺失、错误类型、截断及非法 JSON 仍必须报错；不增加模型调用轮次，不更换已选模型或服务地址。

内网网关使用不含 DeepSeek 名称的自定义模型别名时，可明确设置：

```dotenv
AI_STRUCTURED_OUTPUT_MODE=json_object
DEEPSEEK_JSON_THINKING=auto
```

`DEEPSEEK_JSON_THINKING=auto` 只对官方 `api.deepseek.com` 的 JSON 整理任务发送 `thinking.type=disabled`，减少默认深度思考导致的等待。内网默认不发送额外参数，避免部署框架拒绝；确认该服务支持后可设置为 `disabled`，需要保留思考可设为 `enabled`。一般对话不因 JSON 整理设置而统一关闭思考。

## 公司内网截图实测后的部署配置（2026-10-27）

公司 `deepseek:671b` 两轮测试中，普通文本、文本内容块和流式文本均通过，图片请求均返回400；JSON对象和严格Schema请求虽然返回200，但最终正文不是合法JSON。严格指定工具两轮均通过，其他工具模式部分出现未调用工具或答案字段/原文编号不匹配。公司 `qwen3.6-27b` 的12项短样例全部通过。

这些结果支持按部署选择协议，不能按模型品牌统一判定。200但答案不合规属于输出校验未通过，不等同于接口拒绝工具协议；短样例通过也不能保证业务长材料不会超时。

本次补齐了对 `deepseek:671b`、`deepseek-r1:671b` 和带仓库前缀名称的自动识别，并新增两个独立配置：

- `AI_STRUCTURED_OUTPUT_MODE=prompt_json`：不发送 `response_format`，通过提示词描述JSON结构，继续执行本地JSON解析、Schema及来源核验。LangChain的结构化调用不再依赖强制工具；AI SDK的结构化输出也会移除格式参数并保留Schema指引。该模式不会把非法输出当作成功。
- `AI_TOOL_CALLING_MODE=native`：保留原始工具定义、strict标志和强制/指定工具选择。`compatible` 则移除strict并将强制/指定工具改为auto；默认 `auto` 保持原有按模型识别的兼容策略。工具审批和业务参数校验继续保留。

依据现有截图，公司的DeepSeek可优先在新版代码部署后验证以下组合，原有接口地址和密钥保持各自实际配置：

```dotenv
OPENAI_CHAT_MODEL=deepseek:671b
AI_STRUCTURED_OUTPUT_MODE=prompt_json
AI_TOOL_CALLING_MODE=native
DEEPSEEK_JSON_THINKING=auto
```

公司的千问可优先验证原生协议，清除遗留的DeepSeek专用设置影响：

```dotenv
OPENAI_CHAT_MODEL=qwen3.6-27b
AI_STRUCTURED_OUTPUT_MODE=auto
AI_TOOL_CALLING_MODE=native
DEEPSEEK_JSON_THINKING=auto
```

部分公司千问服务只允许系统消息出现在消息列表开头。新版会在 AI SDK 请求发送前，将千问模型多条系统消息合并到首位，并保持用户、助手及工具消息的相对顺序。`System message must be at the beginning` 是消息顺序错误，需要部署含此修复的新版应用；仅修改以上环境变量不能修复。若网关使用不含 `qwen` 的模型别名，需先核对实际发送的模型名。

新增配置需要同步新版源码、重新构建并重启服务后生效，不能仅向旧版本填入 `prompt_json`。千问短样例已证明基础JSON、图片和流式工具请求能完成；业务问答/检索仍失败时，应读取网页具体错误或服务端原始错误，检查实际上下文、工具Schema、输出预算、`QA_MEMORY_MODEL`及服务是否加载了新配置，不能继续直接认定“不支持工具”。

### 关键词提取超时

关键词提取同时受单次业务时限、LangChain客户端超时和整个检索准备流程的共享预算约束。针对识别为DeepSeek且使用 `prompt_json` 的部署，新版默认单次关键词调用60秒、整体准备180秒；客户端等待时间会随关键词时限上调。其他默认模式分别保持20秒和90秒。需要调整时可在服务环境中配置：

```dotenv
SEARCH_KEYWORD_TIMEOUT_MS=90000
SEARCH_PREPARATION_TIMEOUT_MS=240000
```

值为100至600000毫秒的整数。整体预算从请求开始计算，包含前面的文件/栏目解析，不会在进入关键词阶段重置；因此整体时限应为前序处理、关键词处理和后续步骤留出足够时间。栏目分类、IPC推荐和关键词分组仍有各自的时限和降级策略。

部署后重新构建并重启应用，以公司实际交底书验证；仅放宽时间不能保证模型一定完成，反向代理或模型服务也可能先超时。实际请求的 `strategy.keyword_model_request` 日志会记录调用时限、输入字符数、是否启用 `prompt_json` 及耗时；本应用计时器触发时，`deadlineScope` 为 `stage`（单次）或 `overall`（整体）。HTTP 408/504或SDK超时可能没有该字段，应结合HTTP状态和服务端日志判断。日志不包含材料正文或密钥。

默认开启处理日志时，在运行应用的公司项目目录执行 `node tools/strategy-diagnostics/logs.cjs`，可查看最新请求的阶段和耗时；也可使用 `--trace` 指定响应头中的请求编号。若日志显示非提示词JSON或旧的20秒时限，应核查实际运行版本、进程环境变量优先级及重启是否完成。

## 覆盖范围

| 模块 | 调整 |
|---|---|
| 专利解析 | 单份专利解析、分析汇总的结构化请求使用兼容协议，返回后继续本地 Schema 校验 |
| 专利检索式 | 上传栏目分类、原文关键词、IPC 推荐、同义词分组使用 JSON 对象模式 |
| 专利检索报告 | 共用上传解析与策略链；报告摘要筛选、文献比对等 JSON 任务接入兼容格式 |
| 专利交底书 | 材料整理保留 JSON 与本地校验；章节优化及独立复核支持文本/JSON双格式，走普通聊天接口 |
| 共用 AI SDK / 智能体 | DeepSeek 下转换不兼容的 Schema 返回格式，移除严格工具标志，强制工具选择改为 auto 并补充调用指引；保留工具定义、参数校验、后端审批及执行边界 |

共用实现：`src/infrastructure/ai/structured-output.ts`。

协议兼容不代表返回内容已通过验证。无效 JSON、空正文、被截断输出、Schema 不合规及无法回查原文的内容都不能直接填充。材料中的缺失字段仍留空，AI 不得编造核心方案；进入流程和保存不自动生成内容。

### 章节 AI 优化：文本与 JSON 兼容（2026-11-30）

技术背景、有益效果、技术关键点及欲保护点所共用的章节优化服务，现使用普通聊天请求，不发送 `response_format`、原生 Schema 或结构化工具调用。无需添加新的环境变量；本流程即使全局使用 `auto`、`json_object` 或 `json_schema`，也不强制网关支持该参数。原有模型地址、模型名和密钥配置继续生效。

生成阶段可返回完整章节纯文本，或原有 `approved/issues/paragraphs/optimizationBasis` JSON。两种输出均进入同一独立事实复核和数值核验流程。纯文本不包含变更依据时，依据留空，不能伪造引文。与方案无关时允许模型输出明确的 `【不通过】` 理由。

独立复核可返回原有 JSON，也可返回提示词中指定的文本记录协议：`【复核完成】` 块内包含 `onlyCosmetic`、问题数量、数值数量，以及逐条问题、数值核验和可选改进块。程序校验字段、枚举、布尔值、记录数量、逐字引文及数值来源。普通的“审核通过”、缺少数量核验的复核、空响应、截断或损坏的 JSON 均不放行，保留用户原稿。文本协议失败最多按原有逻辑复核一次，不新增自动 JSON 修复调用。

此项兼容仅用于明确实现文本解码和后续核验的章节优化；IPC、检索条件、材料提取等结构化业务不会把任意文本当作合法字段。测试电脑需同步新代码、重新构建并重启运行服务；公司内网模型仍需部署后实测。模拟测试不能证明其实际响应质量或排队耗时。

## 错误及重试

- HTTP 400/422 记录为参数问题，不能一概称为模型返回格式异常；交底书不再把这类错误当作材料问题集中重试。
- 400/401/403/422/429 等配置或服务错误出现后，停止继续请求排队中的交底书分批；已启动的最多两路请求可能仍返回。
- 单分批超时不再自动切成多个子段串行重试，避免一份约一万字材料连续等待三次25秒。
- 已成功分批仍保留；错误摘要去重后合并，不再只显示最后一个错误而掩盖之前的超时。
- 运行日志记录受控的空正文、截断、非法JSON、Schema不合规分类及字符数，不记录模型正文或密钥。

## 验证与范围

2026-10-26 完整回归：523项，518通过、5跳过、0失败；TypeScript检查通过。

已使用当前配置的DeepSeek服务及内置虚构灌溉材料验证：栏目解析938ms，关键词834ms，IPC推荐1313ms，分组732ms。关键词与IPC并行，解析至检索式构建约2984ms，不含工具加载；此次所有阶段通过，无HTTP400或超时。

在线测试不包含用户实际文件、真实专利检索、数据库写入、完整报告出具或公司内网部署。专利解析、报告初筛、交底书整理、章节复核及真实SDK请求另有自动化模拟回归。长材料和不同内网服务仍需部署后验证，不能承诺所有模型请求永不超时。

报告：`output/diagnostics/deepseek-live-strategy-final.json`、`output/diagnostics/deepseek-full-regression.txt`。

官方协议参考：
- https://api-docs.deepseek.com/api/create-chat-completion/
- https://api-docs.deepseek.com/guides/tool_calls/
- https://api-docs.deepseek.com/guides/thinking_mode/
