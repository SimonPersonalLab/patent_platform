# 专利全文导出

专利详情页顶部提供“导出 PDF”和“导出 Word”。接口为 `GET /api/patents/{id}/export?format=pdf|docx`，省略格式时导出 PDF。

文档参考标准专利全文的 A4 结构：著录信息与摘要、权利要求书、说明书、说明书附图。封面列出申请号、申请日、公开（公告）日、申请人、地址、发明人及 IPC。正文使用数据库收录的原文，恢复化学式上下标，说明书保留已有段落编号或补充顺序编号。PDF 正文可复制，Word 正文可编辑。

导出文件根据系统收录数据排版生成，不是原始公开文本的扫描复刻。缺失正文会标记“数据库未提供”，读取失败或超出处理限制的图片会显示占位说明，界面同时提示缺图数量。导出不依赖 AI，也不需要在服务器安装 Word 或浏览器。

## 部署

- 安装 `package.json` / `pnpm-lock.yaml` 中的依赖，包括 `pdf-lib`、`@pdf-lib/fontkit`、`sharp`。
- 保留 `assets/fonts/NotoSerifSC-Regular.ttf` 和字体授权文件；`next.config.mjs` 已为导出接口添加字体文件追踪配置，支持 standalone 打包。
- 使用现有 PostgreSQL 和 MinIO 配置读取专利全文及附图，不需要新建索引或修改数据库。
- 图片逐张读取并规范化，单张请求最多 8 秒，总读取预算 30 秒；超过预算的图片标明缺失，正文仍然可以导出。

## 验证

运行 `node --test tests/patents/patent-export.test.cjs tests/patents/patent-display-text.test.cjs` 和 `node node_modules/typescript/bin/tsc --noEmit`。

本次真实专利下载、桌面和手机端截图、PDF 与 Word 分页检查结果保存在 `output/patent-export-20261022/`。Word 预览 PDF 仅用于本地验证，产品导出不调用本机 Word。
