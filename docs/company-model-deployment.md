# 测试电脑：DeepSeek 文本 + Qwen3.6 多模态

将 `config/company-models.env.example` 中的模型和运行参数合并到测试电脑实际加载的环境文件。保留测试电脑的数据库、OpenSearch、Redis、Embedding 和对象存储配置；填写公司接口地址、真实模型名和密钥后重启 Node 服务。项目不会修改开发电脑现有密钥，也不会自动向公司模型发送材料。

Next.js 中 `.env.local`、`.env.production.local` 或进程环境变量可能覆盖 `.env`。如果改了 `.env` 仍未生效，检查实际启动方式和这些覆盖项。

## 两种模型独立配置

| 用途 | 模型、地址、密钥 | 协议与模型族 |
|---|---|---|
| 普通文本生成、结论、直接润色、问句改写 | `OPENAI_CHAT_MODEL`、`OPENAI_BASE_URL`、`OPENAI_API_KEY` | `AI_STRUCTURED_OUTPUT_MODE`、`AI_TEXT_MODEL_FAMILY` |
| DOC/DOCX/PDF 页面读取、附图检查 | `OPENAI_VISION_MODEL`、`OPENAI_VISION_URL`、`OPENAI_VISION_API_KEY` | `AI_VISION_STRUCTURED_OUTPUT_MODE`、`AI_VISION_MODEL_FAMILY` |

模型名必须使用管理员提供的部署名称，不要把示例中的 deepseek / qwen3.6 当成服务必然支持的名称。自定义别名也可通过 `AI_TEXT_MODEL_FAMILY=deepseek` 和 `AI_VISION_MODEL_FAMILY=qwen` 正确适配。

公司早期探针结果仅反映当时部署的协议能力。2026-11-28 按当前任务分工调整：文件正文解析和图片处理保留独立模型，其余文字提取、判断、生成及智能体任务使用 DeepSeek。业务代码按任务角色直接创建请求：

- 普通文本、报告结论、直接润色：`OPENAI_CHAT_MODEL`（DeepSeek）。
- 文档图片读取：`OPENAI_VISION_MODEL`（Qwen）。
- 文件正文/栏目解析：`OPENAI_PARSER_MODEL`；留空复用独立的 `OPENAI_VISION_*`。
- JSON、关键词、IPC、技术特征、文献比对及其他结构化提取：`OPENAI_STRUCTURED_MODEL`；留空复用 DeepSeek Chat。
- 所有智能体工具调用：`OPENAI_AGENT_MODEL`；留空复用 DeepSeek Chat。

结构化和智能体的地址、密钥分别通过 `OPENAI_STRUCTURED_BASE_URL/API_KEY`、`OPENAI_AGENT_BASE_URL/API_KEY` 配置，通常留空，继承 `OPENAI_BASE_URL/API_KEY`；已有 Qwen 覆盖项需清空或改为实际 DeepSeek 服务。文件解析与图片服务独立，缺配置时报错，不静默切换到文字生成模型。模型实例、日志中的 modelId 和发出的请求名称一致。

`compatibleModelFetch` 只整理选定模型的消息和参数，不根据 JSON/工具内容更换模型、地址或鉴权。旧的 `AI_STRUCTURED_REQUEST_MODEL`、`AI_AGENT_REQUEST_MODEL` 已不参与模型选择。不使用 `company-model-compat.cjs`、`--require` 或全局 fetch 预加载补丁。

若接口报不支持 `response_format`，只将对应的结构化协议改为 `prompt_json`；此时不发送该字段，依靠提示词约束和本地 Zod 校验。不要因为文本接口不支持 JSON Schema 就同时改掉视觉接口。

Qwen3.6 的思考模式不能依赖 `/nothink` 提示词。公司若使用支持相应参数的 vLLM/SGLang，可设置：

```dotenv
QWEN_THINKING_MODE=disabled
QWEN_THINKING_PARAMETER=chat_template_kwargs
```

这会发送 `chat_template_kwargs: { enable_thinking: false }`。百炼兼容接口改为 `QWEN_THINKING_PARAMETER=enable_thinking`。公司网关不支持非标准参数或尚未确认时，保留示例的 `omit`，由模型服务器控制模式。`auto` 默认不强行改变思考开关。依据：[Qwen3.6 官方模型说明](https://huggingface.co/Qwen/Qwen3.6-35B-A3B-FP8)、[Qwen vLLM 部署文档](https://qwen.readthedocs.io/en/stable/deployment/vllm.html)、[百炼 OpenAI 兼容接口](https://help.aliyun.com/en/model-studio/qwen-api-via-openai-chat-completions)。

结构化和智能体请求继承文本服务及 `AI_STRUCTURED_OUTPUT_MODE / AI_TOOL_CALLING_MODE`；文件正文解析和图片读取使用独立的视觉协议配置，不向 DeepSeek 发送图片。

## 慢速运行参数

`AI_RUNTIME_PROFILE=slow` 使用以下默认值；显式的环境变量优先，因此应同时覆盖原环境文件中较短的 REPORT/SEARCH 时限，完整值已列在配置示例中。

| 调用范围 | 慢速等待上限 |
|---|---|
| 文本单次调用 | 300 秒 |
| 单页视觉识别 | 240 秒 |
| 关键词提取 | 180 秒 |
| IPC 推荐、关键词分组 | 120 秒 |
| 报告栏目、技术单元、层级构建、修复各阶段 | 每阶段 300 秒 |
| 文档读取、检索准备、报告准备 | 共用各自的 1800 秒总预算 |
| 智能体整轮及单步 | 1800 秒；底层模型仍受单次上限约束 |
| 交底书材料整理 | 900 秒总预算 |

阶段执行、重试和排队共享外层截止时间，不能通过重试重置总预算。慢速模式关闭 SDK 隐式重试；视觉超时不会立即重发整页，JSON 格式错误仍最多补做一次。超时会中止网络请求；即使模型 SDK 没有及时结束 Promise，也按阶段预算停止等待，取消后不接纳晚到结果。

`AI_VISION_MAX_CONCURRENT=2` 限制同一 Node 进程内所有文档和附图检查的视觉请求。`DISCLOSURE_VISION_CONCURRENCY=2` 控制单份文档的并发页数。多进程部署时容量按进程累加，应根据公司推理服务容量降低每进程上限。排队任务可取消，避免取消后仍发送请求。

页面结果按用户和模型配置隔离，成功清晰的页面可通过检查点复用；重试失败页面时不用重做其他成功页面。配置了缓存作用域的专利上传、报告、交底书入口均可使用此机制。模糊或失败结果不作为完整成功缓存。所有文档仍逐页由多模态模型读取，不因变慢跳过视觉内容或丢弃材料。

## 测试电脑及反向代理

DOC/DOCX 需要安装 Microsoft Word（Windows）或 LibreOffice。服务账号必须有调用转换器的权限；Windows 服务账号与桌面登录账号不一定具有相同 COM 权限。转换临时目录会在结束后清理。

如果浏览器恰好在 60/120 秒收到 504，而应用的模型超时配置更长，应检查 Nginx、网关、负载均衡器或托管平台的请求时限。应用无法覆盖外层代理限制。Nginx 的长任务路径可参考：

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_connect_timeout 30s;
    proxy_buffering off;
    client_max_body_size 25m;
}
```

这些值是迁移参考，需与公司部署策略匹配。API 上传路由声明最长 3600 秒，但平台实际允许的执行时间仍以部署环境为准。

## 检查顺序

1. 在测试电脑确认文本、视觉两个地址均可达，模型名称与服务一致，先分别使用无业务信息的短文本和简单测试图片验证。
2. 合并公司配置示例，重启 Node 服务；避免旧 REPORT/SEARCH 短时限覆盖 slow 配置。
3. 上传短文档，再上传含扫描页、表格和流程图的文档，检查页码、图表关系与警告。
4. 使用进程日志区分模型单次超时、整条流程耗尽预算和外层 HTTP 504。成功页面和已校验阶段可在同用户重试时复用。

本次本地兼容测试使用模拟 OpenAI 接口，不访问公司模型、不发送业务材料。测试电脑上的实际首字响应时间、生成速度及服务器并发容量仍需要在该环境验证。

## 使用新代码迁移

1. 在构建电脑使用本次源码重新构建完整 standalone 包。只复制源码或更新环境文件不会更新旧包的已编译 chunk。
2. 测试电脑备份原公司环境文件及应用，替换新应用产物，合并 `config/company-models.env.example`。保留数据库、Redis、OpenSearch 和存储配置。
3. 使用原有 Node 可执行文件启动 `server.js`；删除此前启动命令中的 `--require ./company-model-compat.cjs`。如果 Node 不在 PATH 中，继续使用原启动文件的 Node 完整路径。
4. 检查实际加载的 `.env.local`、`.env.production.local` 和进程环境变量；智能体、专利检索、报告分类等文字任务的 modelId 应为 DeepSeek，文件正文解析及图片任务仍为独立模型。
5. 本地验证使用模拟 OpenAI 接口检查实际构造的请求与真实 IPC、Mastra 调用，不访问公司内网，不发送用户材料。公司依赖和真实业务仍需在测试电脑验证。
