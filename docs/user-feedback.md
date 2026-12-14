# 测试用户意见收集

首页右上角「意见反馈」使用醒目的主题色按钮；各工作空间顶部也保留同样入口。侧栏不再放置反馈入口。

支持反馈类型、问题描述（5—5000 字）和测试截图，不再收集联系方式。每条最多 3 张 PNG、JPG、WebP，每张最多 5 MB；可选择文件或在表单中 Ctrl+V 粘贴截图，支持预览和移除。失败保留输入，成功显示反馈编号。

## 保存位置

文字和图片均存入现有 PostgreSQL **业务数据库**，优先使用 `MASTRA_DATABASE_URL` 指定的库，否则使用 `POSTGRES_*` 配置：

- `mastra_agent.user_feedback`：编号、类型、描述、功能模块、页面路径、匿名会话标识及提交时间。
- `mastra_agent.user_feedback_images`：图片原文件名、类型、字节数、二进制图片数据（`image_data BYTEA`），通过 `feedback_id` 关联反馈。

图片不存放在浏览器、项目 public 目录、F 盘或 MinIO；文字与图片在一个数据库语句中原子保存，任一写入失败都不会留下半条反馈。备份该业务数据库时，应同时包含这两张表。反馈不会随匿名对话自动过期清理，图片会占用数据库磁盘空间。

首次提交自动建表，业务数据库账号需要建表权限。旧版表中若已有 contact 列则保留历史列，但新功能不提交或写入联系方式。无需新增服务或外网，也不依赖 WeKnora、OpenSearch 和对象存储。

## 查看及导出

管理员用数据库工具查询（未开放匿名读取所有反馈的接口）：

```sql
SELECT f.id, f.category, f.content, f.module, f.page, f.created_at,
       (SELECT count(*) FROM mastra_agent.user_feedback_images i WHERE i.feedback_id=f.id) AS image_count
FROM mastra_agent.user_feedback f
ORDER BY f.created_at DESC;
```

查看某条反馈关联的图片及其 Base64 内容：

```sql
SELECT id, filename, mime_type, byte_size, encode(image_data, 'base64') AS image_base64
FROM mastra_agent.user_feedback_images
WHERE feedback_id = '替换为反馈编号';
```

将 Base64 解码为二进制并按对应图片扩展名保存，即可查看原图。部分数据库客户端也支持直接导出 BYTEA 字段为二进制文件。

也可以使用独立的[反馈管理工具](../tools/feedback-admin/README.md)，在单独端口登录查看图文反馈、下载截图及导出 CSV。离线包位于 `output/feedback-admin-offline`；该工具与主平台分别启动，主平台中没有管理入口。

在连接业务数据库的 psql 中导出文字 CSV（保存至执行 psql 的电脑）：

```text
\copy (SELECT id, category, content, module, page, created_at FROM mastra_agent.user_feedback ORDER BY created_at DESC) TO 'user-feedback.csv' WITH (FORMAT CSV, HEADER, ENCODING 'UTF8')
```

CSV 不包含图片；完整迁移请备份两张表。导出内容包含用户输入，在电子表格中打开时应按文本导入。

## 更新测试电脑

源码修改不会自动更新已部署的构建包。开发电脑重新构建离线运行包后，停止测试电脑主平台、备份旧应用、替换应用构建文件及依赖，保留测试电脑原有 `.env`，再启动。无需重新恢复专利库、OpenSearch 或 WeKnora。
