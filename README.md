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

在本机 3000 端口运行 `pnpm dev` 后，可另开终端执行 `pnpm test:hydration`，检查各工作台首次加载和刷新时的水合错误及菜单关联。首次运行前用 `pnpm exec playwright install chromium` 安装测试浏览器。

完整测试包含本地 HTTP 测试服务，需要允许连接本机临时端口。部分数据库集成测试需要显式提供对应测试配置；未提供时跳过，不使用生产数据执行集成检查。

本地配置、依赖目录和新增 `output/` 产物不纳入 Git；此前已经跟踪的产物仍保留原有记录。数据库和本地配置不属于代码版本恢复范围。

详细模块边界、文件迁移和维护约定见 [模块结构说明](docs/project-structure.md)。
