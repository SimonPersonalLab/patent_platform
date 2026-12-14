import http from "node:http";
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { Pool } from "pg";

const root = path.dirname(fileURLToPath(import.meta.url));
const types = { bug: "功能异常", result: "结果不准确", suggestion: "改进建议", other: "其他意见" };
const digest = value => createHash("sha256").update(value).digest();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function filters(params) {
  const values = [], clauses = [];
  const add = (sql, value) => { values.push(value); clauses.push(sql.replace("?", `$${values.length}`)); };
  if (params.get("category")) {
    if (!Object.hasOwn(types, params.get("category"))) throw new Error("反馈类型无效");
    add("f.category = ?", params.get("category"));
  }
  if (params.get("q")) {
    const q = params.get("q").trim();
    if (q.length > 200) throw new Error("搜索词过长");
    add("(f.content ILIKE ? OR f.module ILIKE PLACEHOLDER OR f.id::text ILIKE PLACEHOLDER)", `%${q.replace(/[\\%_]/g, "\\$&")}%`);
    clauses[clauses.length - 1] = clauses.at(-1).replaceAll("PLACEHOLDER", `$${values.length}`);
  }
  return { where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", values };
}

export function csvCell(value) {
  let text = String(value ?? "");
  if (/^[\s]*[=+@-]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function createAdminServer({ pool, password, port = 3101, now = Date.now }) {
  const sessions = new Map();
  let attempts = [];
  const expectedPassword = digest(password);
  const cookieName = `feedback_admin_${port}`;
  function send(res, status, data, headers = {}) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...headers });
    res.end(JSON.stringify(data));
  }
  async function body(req) {
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 4096) throw new Error("请求过大"); chunks.push(chunk); }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
  return http.createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const host = req.headers.host;
    if (![ `127.0.0.1:${port}`, `localhost:${port}` ].includes(host)) return send(res, 403, { error: "仅允许本机访问" });
    const url = new URL(req.url, `http://${host}`);
    if (req.method !== "GET" && req.headers.origin !== `http://${host}`) return send(res, 403, { error: "请求来源无效" });
    try {
      for (const [key, expires] of sessions) if (expires < now()) sessions.delete(key);
      const token = (req.headers.cookie || "").split(";").map(v => v.trim()).find(v => v.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
      const signedIn = token && sessions.has(token);
      if (url.pathname === "/api/login" && req.method === "POST") {
        attempts = attempts.filter(t => now() - t < 60000);
        if (attempts.length >= 10) return send(res, 429, { error: "尝试次数过多，请一分钟后重试" });
        attempts.push(now());
        const input = await body(req);
        if (typeof input.password !== "string" || !timingSafeEqual(expectedPassword, digest(input.password))) return send(res, 401, { error: "管理员密码不正确" });
        if (token) sessions.delete(token);
        const session = randomBytes(32).toString("hex");
        sessions.set(session, now() + 8 * 3600000);
        return send(res, 200, { ok: true }, { "Set-Cookie": `${cookieName}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800` });
      }
      if (url.pathname.startsWith("/api/")) {
        if (!signedIn) return send(res, 401, { error: "请先登录反馈管理" });
        if (url.pathname === "/api/logout" && req.method === "POST") {
          sessions.delete(token);
          return send(res, 200, { ok: true }, { "Set-Cookie": `${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` });
        }
        if (req.method !== "GET") return send(res, 405, { error: "不支持的操作" });
        if (url.pathname === "/api/session") return send(res, 200, { ok: true });
        if (url.pathname === "/api/feedback" || url.pathname === "/api/export") {
          const { where, values } = filters(url.searchParams);
          const count = await pool.query(`SELECT count(*)::int AS total FROM mastra_agent.user_feedback f ${where}`, values);
          if (url.pathname === "/api/export") {
            if (count.rows[0].total > 10000) return send(res, 400, { error: "导出最多 10000 条，请先缩小筛选范围" });
            const { rows } = await pool.query(`SELECT f.id,f.category,f.module,f.content,f.page,f.created_at,
              (SELECT count(*)::int FROM mastra_agent.user_feedback_images i WHERE i.feedback_id=f.id) AS image_count
              FROM mastra_agent.user_feedback f ${where} ORDER BY f.created_at DESC,f.id LIMIT 10000`, values);
            const lines = [["反馈编号","类型","功能模块","意见内容","页面","提交时间","截图数量"], ...rows.map(r => [r.id, types[r.category] || r.category, r.module, r.content, r.page, new Date(r.created_at).toISOString(), r.image_count])];
            res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="feedback.csv"' });
            return res.end("\ufeff" + lines.map(line => line.map(csvCell).join(",")).join("\r\n"));
          }
          const page = Number(url.searchParams.get("page") || 1);
          if (!Number.isSafeInteger(page) || page < 1 || page > 100000) return send(res, 400, { error: "页码无效" });
          const { rows } = await pool.query(`SELECT f.id,f.category,f.module,f.content,f.page,f.created_at,
            COALESCE((SELECT json_agg(json_build_object('id',i.id,'filename',i.filename,'size',i.byte_size) ORDER BY i.id)
              FROM mastra_agent.user_feedback_images i WHERE i.feedback_id=f.id),'[]'::json) AS images
            FROM mastra_agent.user_feedback f ${where} ORDER BY f.created_at DESC,f.id LIMIT 20 OFFSET $${values.length + 1}`, [...values, (page - 1) * 20]);
          return send(res, 200, { items: rows, total: count.rows[0].total, page, pageSize: 20 });
        }
        const match = url.pathname.match(/^\/api\/images\/([^/]+)$/);
        if (match) {
          if (!uuid.test(match[1])) return send(res, 400, { error: "图片编号无效" });
          const { rows } = await pool.query("SELECT filename,mime_type,image_data FROM mastra_agent.user_feedback_images WHERE id=$1", [match[1]]);
          const image = rows[0];
          if (!image) return send(res, 404, { error: "图片不存在" });
          if (!["image/png","image/jpeg","image/webp"].includes(image.mime_type)) return send(res, 415, { error: "不支持的图片格式" });
          const disposition = url.searchParams.has("download") ? "attachment" : "inline";
          res.writeHead(200, { "Content-Type": image.mime_type, "Content-Disposition": `${disposition}; filename="screenshot"; filename*=UTF-8''${encodeURIComponent(image.filename).replace(/'/g,"%27")}` });
          return res.end(image.image_data);
        }
        return send(res, 404, { error: "接口不存在" });
      }
      const assets = { "/": ["index.html", "text/html; charset=utf-8"], "/app.js": ["app.js", "text/javascript; charset=utf-8"], "/style.css": ["style.css", "text/css; charset=utf-8"] };
      const asset = assets[url.pathname];
      if (!asset || req.method !== "GET") return send(res, 404, { error: "页面不存在" });
      res.writeHead(200, { "Content-Type": asset[1] });
      res.end(readFileSync(path.join(root,"public",asset[0])));
    } catch (error) {
      if (error.code === "42P01" || error.code === "3F000") return send(res, 409, { error: "反馈表尚未初始化，请先更新主平台并成功提交一条反馈" });
      if (error.message === "反馈类型无效" || error.message === "搜索词过长" || error instanceof SyntaxError) return send(res, 400, { error: "请求参数不正确" });
      console.error("反馈管理请求失败：", error.code || error.name);
      send(res, 503, { error: "读取失败，请检查 config.env 中的业务数据库连接和查询权限" });
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = path.join(root,"config.env");
  if (!existsSync(config)) writeFileSync(config, readFileSync(path.join(root,"config.env.example")), { mode: 0o600 });
  process.loadEnvFile(config);
  if (!process.env.ADMIN_PASSWORD) {
    const password = randomBytes(18).toString("base64url");
    writeFileSync(config, readFileSync(config,"utf8").replace(/^ADMIN_PASSWORD=.*$/m,`ADMIN_PASSWORD=${password}`), { mode: 0o600 });
    process.env.ADMIN_PASSWORD = password;
    console.log(`首次生成管理员密码：${password}\n密码已保存在本工具的 config.env 中。`);
  }
  const port = Number(process.env.ADMIN_PORT || 3101);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("ADMIN_PORT 应为 1024—65535 的端口");
  const connectionString = process.env.FEEDBACK_DATABASE_URL;
  if (!connectionString || connectionString.includes("CHANGE_ME")) { console.error("请先在 config.env 中填写 FEEDBACK_DATABASE_URL（与主平台业务库一致），再重新启动。"); process.exitCode=1; }
  else {
    const pool = new Pool({ connectionString, max: 3, connectionTimeoutMillis: 5000, statement_timeout: 15000, options: "-c default_transaction_read_only=on" });
    pool.on("error", error => console.error("数据库连接异常：", error.code || error.name));
    const server = createAdminServer({ pool, password: process.env.ADMIN_PASSWORD, port });
    server.on("error", error => { console.error("启动失败：", error.code); process.exitCode=1; void pool.end(); });
    server.listen(port,"127.0.0.1", () => console.log(`反馈管理：http://127.0.0.1:${port}\n仅本机访问；独立于主平台运行。`));
    for (const signal of ["SIGINT","SIGTERM"]) process.on(signal, () => { server.close(); void pool.end(); });
  }
}
