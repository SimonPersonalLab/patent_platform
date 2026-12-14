# 上传交底书后的检索策略诊断

## 公司内部模型兼容性验证

### 测试电脑没有Node.js或不能访问互联网

可直接使用新版 `output/diagnostics/windows-model-test-v2/ModelInterfaceTest.exe`，或将 `output/diagnostics/ModelInterfaceTest-Windows-v2.zip` 复制到公司电脑后解压。双击即可填写模型地址、名称和密钥，也可导入项目.env配置，默认检测下文列出的全部12种模式并导出报告。程序使用Windows的.NET Framework 4.5+，不依赖Node、Python或PowerShell；测试电脑需要能访问公司模型API。源码位于 `tools/strategy-diagnostics/windows-model-test/ModelTest.cs`。

桌面v2包含 `minimal-json` 控制组：不发送temperature、max_tokens等可选参数，用于排查所有模式HTTP400的共同原因；另有文本内容块、图片和流式工具测试。选中失败结果后可查看本机错误详情；详情屏蔽已知密钥和地址且不写入报告，报告只保留参数名称等分类。JSON Schema或严格工具调用失败不代表普通工具调用一定不支持。默认45秒期限、2048输出token、5秒间隔，可单独选择一种模式复测。

复制独立脚本 `tools/strategy-diagnostics/model-compatibility.ps1` 到公司电脑即可，不需要复制Node依赖或安装模块。脚本带UTF-8 BOM，兼容Windows PowerShell 5.1及PowerShell 7。电脑仍需能通过公司内网访问模型API，完全隔离模型服务的电脑无法执行在线探测。

在脚本所在目录打开PowerShell，运行：

```powershell
.\model-compatibility.ps1 -Live
```

脚本优先读取当前目录的项目环境配置及进程环境变量；没有配置文件时会提示输入API根地址和实际模型名称。如果服务需要密钥且未读取到配置，使用隐藏输入：

```powershell
.\model-compatibility.ps1 -Live -AskApiKey
```

也可指定公司项目目录或仅测试一种模式：

```powershell
.\model-compatibility.ps1 -Live -ConfigDirectory 'D:\公司项目\patent-platform'
.\model-compatibility.ps1 -Live -Mode plain-json -MaxTokens 2048 -TimeoutSeconds 60
```

结果写入脚本旁的 `model-diagnostic-results/model-compatibility-时间.json`。不在命令行填写密钥，不保存响应正文或配置原文。`request_rejected` 表示HTTP 4xx，需要结合模式判断参数兼容性，不能直接断定模型不支持；`connection_or_tls_error` 需要排查内网连通、代理或证书。离线自检（不访问模型）：`.\model-compatibility.ps1 -SelfTest`。

### 已有Node.js的项目电脑

将 `tools/strategy-diagnostics/model-compatibility.cjs` 同步到公司测试电脑的同一路径，在公司项目根目录运行：

```powershell
node tools/strategy-diagnostics/model-compatibility.cjs --live
```

读取项目现有的 `OPENAI_BASE_URL`、`OPENAI_CHAT_MODEL`、`OPENAI_API_KEY`；遵循Next环境文件优先级，系统已有环境变量也可能覆盖文件值。不需要在命令行粘贴密钥。地址应是项目使用的API根地址（如内部 `/v1`），工具会追加 `/chat/completions`。不自动添加模型名称或切换地址。

Node及Windows桌面v2默认测试12种模式，各一次、依次执行、间隔5秒、单次最多45秒、不自动重试。只发送程序内固定虚构句段及一张蓝、红、绿色块PNG，不读取用户材料，不访问业务数据库，不修改业务配置或开启特殊推理参数。最慢约10分钟。独立PowerShell脚本仍使用其原有模式，新增输入和流式检测请使用桌面v2或本节Node命令。

| 检测维度 | 模式 |
|---|---|
| 最小文本请求 | `minimal-json`，只发送模型名和一条用户消息 |
| 文本字符串、文本内容块 | `plain-json`、`text-content` |
| 图片输入 | `image-input`，通过标准 `image_url` 数据URL发送固定PNG，核验颜色顺序 |
| JSON对象、严格Schema | `json-object`、`json-schema` |
| 严格指定工具、普通自动工具 | `tool-calling`、`tool-auto` |
| 流式文本 | `stream-json` |
| 流式自动、强制、指定工具 | `stream-tool-auto`、`stream-tool-required`、`stream-tool-named` |

流式检测包含项目AI SDK使用的 `stream_options.include_usage`，解析SSE中的正文、工具名及参数片段，检查结束状态。图片返回HTTP200只说明接口接受了请求，颜色核验通过才记为成功。当前图片检测不涵盖PDF/Word原生输入、外部图片URL、视频或音频。

单测一种模式，或将输出预算从512提高到2048 token以排查推理输出耗尽：

```powershell
node tools/strategy-diagnostics/model-compatibility.cjs --live --mode plain-json
node tools/strategy-diagnostics/model-compatibility.cjs --live --mode json-schema
node tools/strategy-diagnostics/model-compatibility.cjs --live --mode tool-calling
node tools/strategy-diagnostics/model-compatibility.cjs --live --mode image-input
node tools/strategy-diagnostics/model-compatibility.cjs --live --mode stream-tool-auto
node tools/strategy-diagnostics/model-compatibility.cjs --live --mode stream-tool-named
node tools/strategy-diagnostics/model-compatibility.cjs --live --mode plain-json --max-tokens 2048 --timeout-ms 60000
```

结果保存到 `output/diagnostics/model-compatibility-时间.json`。只保存模式、状态、HTTP状态、耗时、字符数、受限的token用量和配置指纹，以及基于模式对比生成的 `findings`；不保存地址原文、模型名称原文、密钥、回答或错误原文。`headersMs` 是响应头到达时间，不是首token时间；流式模式另记 `firstTokenMs`，推理或工具调用片段也计入首token。

- 普通JSON成功，Schema或工具调用失败：检查结构化协议兼容性及被拒绝参数。
- 返回HTML：检查API地址、代理和鉴权网关。
- `empty_answer` 或 `token_limit_no_answer`：查看 `reasoningCharacters`、`finishReason`，可能只有推理内容而缺少最终答案，不能直接归因于网络。
- 45秒内成功但耗时超过25秒：说明短样例已超过当前业务调用截止时间，需结合公司服务排队、负载和推理设置排查。
- 429：降低测试频率，确认公司服务配额，不能算作响应超时。
- 普通自动工具成功、严格或强制工具失败：说明工具选择或严格参数存在兼容差异，不能直接认为完全不支持工具调用。
- 非流式成功、流式失败：检查SSE格式、流式用量参数和代理转发。
- 全部所选模式都成功：仅证明短样例的兼容性，不保证长文提取正常，再运行既有的 `diagnose:strategy -- --sample --live` 做业务链验证。

网页智能体现已保留流式错误的原始原因，并将常见的工具调用拒绝、参数拒绝、超时、鉴权、限流、上下文过长及返回格式异常显示为具体中文提示。未知故障仍保留通用提示；诊断信息不等于已经确认公司部署的根因。

退出码0表示所选探测全部通过，1表示至少一项未通过或配置不符合要求。工具探测的直接HTTP协议不包含LangChain、智能体封装及数据库环节。

固定模板采用逐栏目兜底：所有正文栏目本地识别成功时不调用语义分类模型；任一栏目为空或只有占位文字时，AI只从原文查找该缺失栏目，不覆盖本地成功结果。原文未记载的内容保持空白。即使名称和技术方案已经提取成功，也不能跳过其他空栏目。

在项目根目录打开 PowerShell，使用 Node.js 22 或更新版本。程序复用项目的文件解析、栏目解析、关键词提取、分类号推荐、策略智能体和检索式构建服务；不执行实际专利检索，也不创建或修改业务会话、交底书和报告记录。诊断时不启用智能体的会话记忆。

## 测试命令

先测试本地文件读取与报告输出，不调用模型：

```powershell
npm run diagnose:strategy -- --sample
```

用内置虚构材料测试完整模型链路：

```powershell
npm run diagnose:strategy -- --sample --live
```

换成出现问题的 DOCX 或 UTF-8 TXT 文件：

```powershell
npm run diagnose:strategy -- --file "D:\测试材料\专利交底书.docx" --live
```

`--live` 表示允许将该材料发送给项目配置的模型服务，会使用模型额度。默认只做本地检查。环境配置与 Next 网页一致，读取 `.env.local`、`.env` 等文件；生产配置可先设置 `$env:NODE_ENV="production"`。模型密钥和材料正文不会写入诊断报告。

指定报告文件和总时限：

```powershell
npm run diagnose:strategy -- --file "D:\测试材料\专利交底书.docx" --live --out "output\diagnostics\我的诊断.json" --timeout-ms 180000
```

默认总时限为 180 秒；超时会把正在执行的步骤写入报告，然后结束本诊断进程，不影响网页服务。允许设置 1 秒至 10 分钟。

## 如何看结果

终端显示每个阶段的开始、成功或失败、耗时，以及可用的结果数量。示例：

```text
[成功] AI 解析交底书栏目 · 3500 ms
[成功] 提取检索关键词 · 1400 ms · 4 项
[成功] 推荐 IPC/CPC 分类号（允许降级） · 0 ms · 2 项
[失败] AI 生成关键词分组策略 · 90000 ms · 请求超时 (TimeoutError)
失败位置：AI 生成关键词分组策略
```

- `parse_sections`：从文档中识别交底书栏目；报告附带标题、方案、保护点的字符数，便于判断是否漏提。
- `extract_keywords`：从允许的栏目提取有效关键词；数量为 0 时后续策略不能正常生成。
- `recommend_ipc`：推荐分类号。若已有分类号，会直接复用，所以可能显示 0 ms。本步失败允许继续，最终标为 `degraded`，不误报为整个策略失败。
- `strategy_agent`：AI 组织关键词关系。失败通常涉及模型连接、超时或结构化输出。
- `validate_strategy`、`validate_result`：检查策略字段和最终接口返回结构。
- `build_formula`：本地构建检索式。

JSON 报告默认放在 `output/diagnostics/search-strategy-时间.json`。重点查看 `summary`、`primaryFailure`、`stages` 和 `notExecuted`。未执行的阶段不代表成功；`local-only` 也不代表 AI 链路成功。退出码 0 表示核心链路完成（可能存在 IPC 降级），1 表示失败，2 表示诊断总超时。

报告只记录阶段、耗时、字符数/数量、文件 SHA-256 和错误类别、校验字段路径，不记录材料正文、模型回答、密钥或错误堆栈。可将报告发给开发人员定位。保留了原始异常类型和 HTTP 状态；服务异常按类别显示，避免依赖库错误把材料内容或凭证打印出来。

本程序定位的是服务链路，不模拟浏览器上传、用户 Cookie、业务数据库保存或工作流调度。如果此处全部通过而网页仍失败，应继续检查网页对应请求及工作流/数据库日志。它也不等同于“五步撰写”界面的材料提取接口。

## 五步交底书材料提取性能测试

`benchmark-material.cjs` 专门测试五步撰写使用的材料提取服务，使用内置短材料、完整模板和约一万字长材料，同时核对技术内容覆盖率：

```powershell
node tools/strategy-diagnostics/benchmark-material.cjs --live --method indexed --rounds 1 --out output/diagnostics/material-check.json
```

它会调用项目配置的模型服务，不读用户材料，不写业务数据库。长材料逐条检查完整步骤及参数，报告保留耗时、调用数量、输出字符数、超时次数和覆盖率。HTTP 429 等失败会独立记录，不能将快速失败当成提速。有限次数没有超时不代表永远不会超时。

旧版对照需提供此前服务源码文件：`--live --baseline 旧版.ts --rounds 2`；本次生成的临时基线文件在测试后删除，正式测试报告保留在 `output/diagnostics/`。
# 检索报告与检索式上传准备对照

两者共用解析与策略服务。使用内置虚构电池材料，不查询专利库、不写业务数据库：

```powershell
node tools/strategy-diagnostics/benchmark-search-preparation.cjs --live --pause-ms 45000 --out output/diagnostics/search-preparation-check.json
```

对比旧版时增加 `--method both --baseline-parse 旧解析服务.ts --baseline-strategy 旧策略服务.ts`，源码需保留相对导入的目录关系。支持 `--rounds 1` 至 `3`，`--samples headed-template,unheaded-short,unheaded-long`。测试会调用项目配置的模型服务，`--pause-ms` 控制样本间隔，默认30秒，遇到429可进一步降低频率。

报告分别记录栏目提取、关键词、IPC、分组和总耗时，以及原文覆盖率、背景混入、关键词原文依据、降级和超时。失败或待确认结果不能作为成功提速样本；基线智能体在测试中关闭记忆。新版不启用分组智能体，仅返回短JSON分组。
