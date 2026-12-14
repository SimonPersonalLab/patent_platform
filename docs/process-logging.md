# 正常网页操作的运行记录

现在直接启动项目并在网页操作，就会自动记录流程。无需另外上传到测试程序，也不会为诊断重复调用模型。

本次接入的入口：

- 五步交底书的材料/图片上传：`POST /api/agent/disclosures/{id}/upload`。
- 五步交底书的保存、下一步、优化和检查：`POST /api/agent/disclosures/{id}`。
- 检索报告、检索式生成共用的策略准备：`POST /api/agent/patent-search-strategy`。

通用问答流式回答、其他检索接口及完整报告各次审批请求尚未接入这套本地流程日志，不要将它理解为已经覆盖全部项目接口。原有 Langfuse 追踪配置独立保留。

## 使用方法

1. 保持项目正常启动，在网页上传出现问题的材料或点击下一步。
2. 服务端终端会实时输出 `[process]` 开头的记录。
3. 操作结束后，在项目根目录打开另一个 PowerShell，运行：

```powershell
npm run logs:process
```

该命令只读取已有日志，按中文步骤显示最近一次请求，不会调用模型。注意自动保存也有独立请求，最近一次可能是保存请求；需要定位指定操作时，使用终端记录或浏览器网络面板响应头 `X-Process-Trace-Id` 中的请求编号：

```powershell
npm run logs:process -- --trace "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
```

默认文件目录为 `logs/process/`，按北京时间日期保存为 `YYYY-MM-DD.jsonl`。查看命令读取最近三个日志文件的末尾，各最多 1 MB；更早记录可以直接打开相应日期文件搜索请求编号。

实时观察当天文件也可以使用 PowerShell：

```powershell
Get-Content ".\logs\process\2026-10-25.jsonl" -Wait
```

将日期替换为当天日期；需先产生一次记录才能打开文件。

## 记录内容和判断方法

每个请求有独立 `traceId`。阶段开始与完成分别追加，包含时间、步骤名、毫秒耗时、成功/失败状态和可用的数量信息。并发请求和并行阶段仍保持各自编号。

- `request.start` / `request.end`：整个 HTTP 请求的开始、结果、HTTP 状态及总耗时。
- `stage.start` / `stage.end`：具体阶段，如文档解析、模型分段提取、关键词提取、分类号推荐、策略生成、工具执行、文稿保存。
- `stage.error`：业务主动捕获的异常。
- `passed`：此阶段成功。它不代表用户已审查，也不会自动推进撰写步骤。
- `failed`：阶段失败或 HTTP 返回错误。
- `degraded`：HTTP 成功，但内部有失败阶段，例如模型提取保留了部分结果、IPC 推荐失败后继续生成策略。需查看具体阶段。

只有开始没有结束的阶段，可能仍在执行；若进程已经重启或退出，则可能是中断。日志不会凭空把未完成阶段标为成功。

没有记录成功响应内容、材料正文、联系人、原文件名、模型输入输出、密钥或异常堆栈。错误保留类别（如 `timeout`、`authentication`、`rate_limit`、`invalid_format`）和异常类型，避免服务提供商的原始异常携带私密内容。日志目录已经由 `.gitignore` 排除。

日志文件按天分开，不自动删除历史文件；生产环境应将目录挂载到持久化磁盘，并按自己的保留期限归档。只有终端可写但磁盘目录不可写时仍保留终端输出，不阻断业务。

## 配置

默认开启。需要修改时在 `.env.local` 或部署环境中配置，并按项目原有方式重启/重新部署服务：

```dotenv
PROCESS_TRACE_ENABLED=true
PROCESS_TRACE_DIR=logs/process
```

`PROCESS_TRACE_ENABLED=false` 可关闭。部署到只读文件系统时，将 `PROCESS_TRACE_DIR` 指向可写目录；查看日志时可指定目录：

```powershell
npm run logs:process -- --dir "D:\平台日志\process"
```

日志写入失败会提示一次并让请求继续。请求结束时只有限等待日志队列，避免日志系统异常导致页面长期转圈。
