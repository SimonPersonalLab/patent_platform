# 独立反馈管理工具

与主平台分别启动、使用单独端口，不向主平台添加管理路由或管理入口。无需主平台进程运行，也不依赖 Next.js、模型、MinIO、OpenSearch；只需访问保存反馈的 PostgreSQL 业务库。默认地址 `http://127.0.0.1:3101`，仅本机可访问。

功能：管理员密码登录、按类型和关键词搜索（意见内容、功能模块、反馈编号）、分页、截图预览与原图下载、筛选结果文字 CSV 导出。没有删除、修改和状态标记功能。数据库连接会话设置为只读。

## 开发电脑运行

要求 Node.js 22.16+ 或 24+，以及 pg 依赖。当前仓库已包含依赖，无需再次安装。

1. 将 `config.env.example` 复制为 `config.env`。
2. 修改 `FEEDBACK_DATABASE_URL`，填写与主平台 `MASTRA_DATABASE_URL` 相同的业务库连接字符串（通常为 `patent_agent`，不是专利全文库 `patent_etl`）。连接字符串有特殊字符时应做 URL 编码。
3. `ADMIN_PASSWORD` 可自行填写；留空则首次启动自动生成随机密码，打印到启动窗口并写入本目录 `config.env`。该文件不要分享给测试用户。
4. 双击 `启动反馈管理.cmd`，或执行 `node server.mjs`。
5. 在浏览器打开 `http://127.0.0.1:3101`，输入管理员密码。

修改密码或端口后重启生效。登录 8 小时后过期；退出或重启工具会使对应登录失效。工具没有默认通用密码。

## 离线迁移至测试电脑

在开发电脑项目根目录执行：

```text
node tools/feedback-admin/package.mjs
```

将生成的 `output/feedback-admin-offline` **整个文件夹**复制到测试电脑独立目录，例如 `D:\FeedbackAdmin`。其中包含 Node、pg 及全部必需依赖、页面和启动文件，无需安装软件、npm install、管理员权限或外网。打包不包含实际 `config.env`、管理员密码或数据库数据。

在测试电脑按上面的步骤创建、编辑 `config.env` 后双击启动。关闭此工具不会停止主平台；关闭主平台也不会停止此工具。PostgreSQL 必须保持运行。

工具和平台共用反馈数据，所谓隔离是程序、端口和访问入口独立，并非将数据库复制为两个副本。建议单独创建仅有反馈两表 SELECT 权限的数据库用户，连接串只给管理工具使用（由数据库管理员操作）：

```sql
CREATE ROLE feedback_reader LOGIN PASSWORD '替换为独立强密码';
GRANT CONNECT ON DATABASE patent_agent TO feedback_reader;
GRANT USAGE ON SCHEMA mastra_agent TO feedback_reader;
GRANT SELECT ON mastra_agent.user_feedback,
                mastra_agent.user_feedback_images TO feedback_reader;
```

执行授权前，主平台必须已成功提交反馈并初始化两张表。若实际业务库名称不同，修改上述库名。工具不会自行创建或修改业务表；尚未初始化会显示说明。

## 存储和导出

数据仍在业务库 `mastra_agent.user_feedback` 和 `mastra_agent.user_feedback_images` 中；此工具没有本地反馈副本。密码在独立目录的 `config.env` 中，登录会话只保存在工具进程内存中。

CSV 为 UTF-8，包含编号、类型、模块、内容、页面、时间、截图数；**不包含图片**。每次最多导出 10000 条，超过时需缩小筛选范围。截图通过每条反馈下的下载入口导出，完整备份请备份两张数据库表。

## 验证

```text
node --test tools/feedback-admin/server.test.mjs
```

自动测试使用模拟数据库，覆盖登录、未授权图片访问、筛选参数、分页、CSV 和退出，不需要真实反馈数据。
