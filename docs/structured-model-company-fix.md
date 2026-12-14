# 公司千问结构化任务调用修正（2026-12-01）

单篇专利解析使用 parser/vision 入口；特征提取、问题检测、章节优化、多篇对比汇总使用 structured 入口。现在可用 `AI_STRUCTURED_MODEL_SOURCE=parser` 让 structured 显式复用已通过验证的单篇解析服务，包括模型、地址、密钥以及对应的视觉侧 JSON/工具协议。默认仍为 `chat`，保留开发环境文字任务配置。

测试电脑使用千问时，在已部署新构建的 `app/.env` 添加或修改：

```dotenv
AI_STRUCTURED_MODEL_SOURCE=parser
```

不需要提供内网地址。`OPENAI_PARSER_*` 未配置时，parser 继承 `OPENAI_VISION_MODEL / OPENAI_VISION_URL / OPENAI_VISION_API_KEY`；`OPENAI_STRUCTURED_*` 显式配置仍优先，若要完全继承解析服务，须将这些独立覆盖项留空。不修改通用聊天、智能体、附件整理、数据库、索引配置。

统一模型工厂同时清理模型名前后空格，并将完整的 `…/chat/completions` 地址转换为 SDK 所需的基础地址，保留自定义网关前缀，不猜测 `/v1`、不重写密钥、不在404后偷偷换模型。检查点身份包含新路由选择，避免复用旧模型路由的阶段结果。来源参数拼错时明确报错。

这些是源码修改。测试电脑的 standalone 运行包必须重新构建并更新应用代码，再完全停止并重启平台；只替换 source 下的 TypeScript 文件不会改变正在运行的生产代码。已有诊断报告尚未提供，不能声称已经确认公司404的唯一根因或已经在公司电脑修复。部署后应复测单篇解析、多篇汇总、问题检测、章节优化与报告特征提取。
