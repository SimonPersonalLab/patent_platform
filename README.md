# 专利智能助手

基于 Next.js 的专利问答、专利检索、交底书撰写和检索报告平台。

## 目录与职责

```text
app/                    Next.js 页面、布局、API 路由及开发调试入口
src/
  modules/
    workspace/          工作台布局、导航、功能切换和响应流消费
    conversations/      会话、消息记录、历史侧栏及匿名会话归属
    qa/                 智能问答、知识库召回、专利证据和引文
    patent-search/      关键词、IPC、检索式、策略确认和检索执行
    patents/            专利资料、附图、上传解析、技术分析和文档导出
    disclosure/         交底书材料、章节规则、生成、检查和版本管理
    report/             方案评估、文献比对、结论和检索报告导出
    feedback/           反馈提交、校验和保存
  shared/               基础 UI、公共 Hook、Markdown 和通用工具
  infrastructure/       数据库、模型、对象存储和日志追踪适配
  bootstrap/            Mastra 注册及跨智能体响应流编排
tests/                  按功能模块分组的回归测试与架构检查
tools/                  独立向量化/索引工具和反馈管理工具
docs/                   功能、结构和部署说明
public/                 浏览器资源与文档模板
assets/                 服务端导出字体等资源
output/                 本地生成的交付包与验证结果
```

模块根据实际需要使用 `components`、`client`、`contracts`、`domain` 和 `server` 子目录。查找某项功能时，先进入对应模块；Agent、工具和工作流也归属对应业务模块。

`@/*` 指向 `src/*`。`@app/*` 指向 `app/*`，仅供入口层内部使用，业务模块不能引用路由实现。

## 运行与验证

使用 `package.json` 指定的 pnpm 版本安装依赖，并根据 `.env.example` 配置本地 `.env`：

```bash
pnpm install --frozen-lockfile
pnpm dev
pnpm typecheck
pnpm test
pnpm build
pnpm start
```

### 发布前验证

独立包验收会报告展开后的文件总量，也可通过 `PATENT_STANDALONE_MAX_MIB` 指定以 MiB 为单位的体积上限。

在装好 Chromium 并配置本机 PostgreSQL、专利样本库、Redis IPC 字典、OpenSearch 和 MinIO 后，运行 `pnpm verify:release`。请使用允许创建临时数据库的本机账号。该命令执行类型检查、ESLint、标准测试、数据库工作流、隔离验收、生产构建和浏览器测试，分阶段结果写入 `output/release-checks.json`。各组测试可能重叠，具体跳过项见测试输出。

已有默认生产构建时，可以运行 `pnpm test:standalone` 单独检查发布文件、TXT、DOCX、PDF 和图片上传以及交底书接口。加上 `--browser` 会在独立发布包上运行全部浏览器用例。脚本在临时目录使用独立数据库和本机模拟视觉服务，PDF 页面会实际渲染。`pnpm lint` 和发布验收均要求零错误、零警告。

#### 真实模型与跨平台验收

- `pnpm test:model:e2e` 使用本次 `pnpm build` 的独立发布包和临时 PostgreSQL 库。请配置 `OPENAI_BASE_URL`、`OPENAI_CHAT_MODEL`、`OPENAI_API_KEY`、`OPENAI_VISION_URL`、`OPENAI_VISION_MODEL` 和 `OPENAI_VISION_API_KEY`。此命令通过本机转发器把合成材料和应用提示词发送至配置的 HTTPS 服务，每次最多转发 24 个请求，可能产生费用。验收覆盖 PDF 传图、关键词分组、检索式、交底书生成、图片保存和版本导出。普通回归与 CI 不启动这项验收。
- `pnpm test:docker` 使用当前 Docker 上下文构建 Linux 镜像，启动独立 PostgreSQL 和本地视觉模拟服务，检查首页、材料解析、会话隔离和导出。仅向本机开放随机应用端口，结束后清理测试容器、数据库卷、临时镜像标签和网络。构建与现有容器共享 Docker 虚拟机内存。如果同一环境还运行 Redis 或 OpenSearch，建议通过 `DOCKER_CONTEXT` 选择独立测试环境。
- Windows 运行更新包可在完成 `RuntimeUpdate` 构建并解压后，将 `PATENT_QA_RUNTIME` 设为解压目录，执行 `pnpm test:standalone --runtime`。验收核对当前构建编号和依赖锁，复用本机安装的依赖并在临时目录启动服务。切换操作系统时需要重新安装依赖和构建。
- `.github/workflows/verify.yml` 在向 main 提交 PR 或手动触发时执行 macOS、Linux 和 Windows 回归，不发布镜像。Windows 作业实际运行 PowerShell 打包、校验、解压和启动测试。

在本机 3000 端口运行 `pnpm dev` 后，可另开终端执行 `pnpm test:hydration`，检查各工作台首次加载和刷新时的水合错误及菜单关联。首次运行前用 `pnpm exec playwright install chromium` 安装测试浏览器。

完整测试包含本地 HTTP 测试服务，需要允许连接本机临时端口。部分数据库集成测试需要显式提供对应测试配置；未提供时跳过，不使用生产数据执行集成检查。

本地配置、依赖目录和新增 `output/` 产物不纳入 Git；此前已经跟踪的产物仍保留原有记录。数据库和本地配置不属于代码版本恢复范围。

详细模块边界、文件迁移和维护约定见 [模块结构说明](docs/project-structure.md)。
