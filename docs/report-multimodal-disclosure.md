# 文档统一多模态解析

专利检索、检索报告、专利解析、交底书撰写以及报告参考文献上传中的 DOC、DOCX、PDF 均使用整页多模态读取。`parseDisclosureFile` 保留旧 `multimodal` 参数供调用兼容，但不再允许它关闭文档视觉识别。TXT 和直接粘贴文本没有页面视觉信息，继续按纯文本输入处理。

## 读取流程

1. DOC/DOCX 使用 LibreOffice 或 Microsoft Word 转为 PDF，PDF 直接处理。
2. 渲染全部页面，每页都交给 `OPENAI_VISION_MODEL`，包含纯文字页、表格、矢量图和扫描页。
3. 原生文字层作为参考交给模型核对。只有模型确认可用才保留；缺失、乱码或不完整时由模型转录页面。文字层不可用且模型没有转录时，对该页补做一次完整识别。
4. 按页序合并文字、Markdown 表格与图示描述，保留页码和来源。图示描述明确标注“非原文逐字转录”。交底书撰写将可识别的表格转成可编辑表格；独立附图资产仍由文档库提取以供编辑和导出。
5. 后续章节整理、特征提取、文献比对、问答与写作继续使用文本大模型；文档读取本身不再走纯文本解析分支。

识别失败时返回失败页码，不静默回退为本地文字层。专利图片分析失败也不再丢弃图片后转为文本分析。超过页数上限时拒绝处理，不能只取前几页伪装全文完成。模糊内容标为 `[无法辨认]`，并返回警告。

## 配置

- `OPENAI_VISION_MODEL`：支持图片输入的模型。未设置时模型名默认 `qwen3.6-27b`；接口地址必须独立配置，不回退文本模型。
- `OPENAI_VISION_URL`、`OPENAI_VISION_API_KEY`：独立视觉服务地址和密钥；地址必填，不鉴权时密钥可填 `not-required`。
- `DISCLOSURE_OFFICE_CONVERTER`：`auto`、`libreoffice`、`word`。默认 `auto`，优先 LibreOffice，Windows 可使用 Word。
- `LIBREOFFICE_PATH`：可选，填写 `soffice` 绝对路径。Linux 部署需安装 LibreOffice。
- `DISCLOSURE_VISION_MAX_PAGES`：默认 40，允许 1–200。
- `DISCLOSURE_VISION_CONCURRENCY`：标准模式默认 2，慢速模式默认 1，允许 1–8。

### Windows 的 LibreOffice 配置

从 [LibreOffice 官方下载页](https://www.libreoffice.org/download/) 选择与测试机架构匹配的 Windows 安装包。开发工作区也可以将 MSI 管理解包到项目的 `output/local-runtimes/`，再指向解包后的 `program/soffice.com` 或 `program/soffice.exe`。

Next.js 开发环境可在项目根目录的 `.env.local` 中配置。离线测试机使用启动脚本读取的 `app/.env`，路径填写该机器上的实际可执行文件。修改环境配置后重启项目进程。

```dotenv
DISCLOSURE_OFFICE_CONVERTER=auto
LIBREOFFICE_PATH="C:/Program Files/LibreOffice/program/soffice.com"
```

验收时上传一份带分页和表格的 DOCX，确认每一页都能渲染。需要单独验证 LibreOffice 时，可临时将 `DISCLOSURE_OFFICE_CONVERTER` 设为 `libreoffice`。

旧的 `DISCLOSURE_DOC_PARSE_MODE`、`DISCLOSURE_DOC_MAX_IMAGES` 和 `DISCLOSURE_DOCX_MAX_IMAGES` 不再影响文档上传读取。Word 转换失败时明确报错，提示安装转换程序或先导出 PDF。

转换使用隐藏窗口、只读打开、禁用宏和链接更新。本次转换生成的临时文档、PDF 和配置目录在结束后清理。

页面识别标准模式默认最多 45 秒，重试使用同一时限；公司慢速模式默认每次 240 秒。可重试的格式或临时故障最多补做一次，慢速模式超时不立即重发，所有等待仍受整体时间预算和取消信号约束。配置与代理迁移见 [公司模型部署说明](company-model-deployment.md)。成功且清晰的页面按用户范围和模型配置缓存 10 分钟，最多 100 页。新缓存版本不复用此前跳过视觉识别的页面结果。

## 2026-11-28 页面超时修复

日志中第 3 页首次及补做识别分别触及 45 秒，总计约 90 秒，其他页面已经成功。此次未延长单次或整体预算，也没有跳过页面、附图或表格。

页面转录通过任务级 `qwenThinkingMode: disabled` 默认减少额外思考，保留 6000 token 输出上限及完整转录要求。显式 `QWEN_THINKING_MODE=enabled/disabled/omit` 始终优先；普通图片分析、结构化分析和智能体保持原有默认。Qwen 云服务使用 `enable_thinking`，内网模板参数由既有 `QWEN_THINKING_PARAMETER` 选择；不支持参数的部署可以显式选择 `omit`。API 参数依据见 [Qwen 思考模式说明](https://www.alibabacloud.com/help/en/model-studio/deep-thinking)。

失败信息追加可复用的成功页数量；同一用户重新提交同一文件时优先读取成功页缓存，仅在缓存失效、输入变化或对应页面未完成时重新调用模型。无法识别的页继续阻止完整结果输出，避免把缺失的技术条件当作完整原文。此处不保证外部服务永不超时，也不将合成测试视为用户原文件第 3 页已经复测通过。

验证：61 项关联回归及类型检查通过。同一合成三页 PDF 的真实对照中，旧 auto 请求在第 3 页两次超时，约 98.2 秒后失败；新转录默认模式约 8.5 秒完成三页，无警告，页序和参数检查通过。具体范围与边界见 `output/diagnostics/visual-page-timeout-fix-20261128.txt`。
