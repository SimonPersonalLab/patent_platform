# 项目模块结构

此次整理以 Git 提交 `a3e66b3` 为重构前基准，保持已有页面地址、API 地址、数据库表和用户流程。

## 模块归属

| 模块 | 主要内容 |
| --- | --- |
| `workspace` | 原首页工作台、导航、功能切换、会话与结果呈现的协调；`client/agent-stream.ts` 处理流式响应 |
| `conversations` | 会话类型、会话数据服务、匿名资源归属、消息去重及历史侧栏 |
| `qa` | 问答 Agent 与工具、RAG、证据回查、回答策略和来源展示 |
| `patent-search` | 检索策略与检索式 Agent/工具/工作流、IPC、OpenSearch 与 PostgreSQL 检索、索引回填 |
| `patents` | 专利详情、正文与附图数据库读取、图片存储、上传解析、分析和 Word/PDF 导出 |
| `disclosure` | 交底书材料解析、章节政策、来源核验、质量检查、撰写工作流、任务与版本存储、导出 |
| `report` | 方案评级、对比文献分类、授权依据、报告工作流与恢复、参考文献重新分析、结论和导出 |
| `feedback` | 反馈表单、参数和附件校验、提交处理及存储 |

关键词推荐、检索式生成、检索计划与专利检索的服务原位于报告 API 目录，现统一归入 `patent-search`，供问答、交底书和报告使用。交底书解析归入 `disclosure`，上传专利解析归入 `patents`。

## 模块内部结构

- `components/`：该功能的 React 界面。专利详情组件为服务端组件，工作台等交互组件带有 `use client`。
- `client/`：浏览器请求、导航、结果快照和流式消费逻辑。
- `contracts.ts` 或 `contracts/`：前后端共用的类型与校验结构，不加载模型或数据库实现。
- `domain/`：章节依赖、检索规则、文献分类依据、报告数据转换等业务规则。
- `server/`：业务服务、数据访问、Agent、工具、工作流、任务执行与导出实现。

小模块只建立实际使用的目录。`server/services/` 保留原功能名称，方便对照既有接口。仍有兼容用途的旧交底书分步界面集中在 `disclosure/components/legacy-workflow/`，没有在本次迁移中擅自删除其功能代码。

## 依赖与维护约定

1. `app/` 接受请求或装配页面，业务模块不能反向导入 `app/`。新增业务逻辑应进入所属模块。
2. 通用 UI 与 Hook 在 `shared`；通用数据库连接、模型客户端、对象存储和追踪在 `infrastructure`。两者不能依赖具体业务模块。
3. 业务契约和规则不能加载服务端实现或界面组件。跨端共享类型使用 `import type`，校验 Schema 在契约层定义。
4. 模块之间通过明确的服务、契约或组件文件调用，避免创建同时导出浏览器代码和数据库实现的总入口。
5. Agent、工具和工作流跟随业务模块。`bootstrap/mastra.ts` 负责统一注册；`bootstrap/agent-runtime.ts` 保留问答与检索共用的流事件编排。报告和交底书的任务运行入口继续调用统一 Mastra 实例，以保留既有执行与恢复行为。
6. IPC 推荐、专利附图管理等包含业务含义的适配仍放在所属模块，通用连接能力才归入基础设施。
7. 路由中的 `runtime`、`dynamic` 等 Next.js 配置继续由路由文件声明；文件目录重组不改变外部 URL。

## 测试与配置

测试按业务模块分组，`tests/architecture/` 防止反向路由依赖和公共层依赖业务模块，`tests/helpers/register.cjs` 为直接加载 TypeScript 的 Node 测试提供与应用一致的别名解析。

`pnpm typecheck` 单独检查类型；生产构建也执行类型检查，不再跳过类型错误。TypeScript 检查范围为应用源码和 Next.js 生成类型，排除独立工具与离线产物中的第三方源码。

`components.json` 中的组件生成目录已更新为 `shared/ui` 和 `shared/hooks`。`app/globals.css` 作为全局样式入口，未使用的旧样式副本与重复 Hook 已移除。字体与文档模板继续保持原路径，导出文件追踪配置保持有效。

新增 `output/` 产物及本地运行包已加入忽略规则，并从 Docker 构建上下文排除；既有交付物保留在磁盘。
