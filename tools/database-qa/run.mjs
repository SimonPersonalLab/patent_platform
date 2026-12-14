import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { Client } from "pg";
import { Redis } from "ioredis";
import AdmZip from "adm-zip";
import { DOMParser } from "@xmldom/xmldom";
import { PDFDocument } from "pdf-lib";

if (existsSync(".env")) process.loadEnvFile(".env");
const env = process.env;
const deployedApp = new URL(env.PATENT_QA_APP_URL || "http://127.0.0.1:3000");
const loopback = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const missingId = "00000000-0000-4000-8000-000000000000";
const paging = "/api/agent/patent-search/page";
const conversations = "/api/agent/conversations";
const cases = [];
const coverage = {};
const isolationUrl = env.PATENT_QA_ISOLATED_APP_URL;
const isolationDatabase = env.PATENT_QA_AGENT_DATABASE_URL;
const file = process.argv.find((arg) => arg.startsWith("--json="))?.slice(7);
const writeMode = process.argv.includes("--isolated-writes");
const app =
  writeMode && isolationUrl && process.argv.includes("--use-isolated-for-reads")
    ? new URL(isolationUrl)
    : deployedApp;

function local(url) {
  assert(loopback.has(url.hostname), "数据驱动测试仅连接本机服务");
  return url;
}

function database(prefix, connectionString) {
  const host = connectionString
    ? local(new URL(connectionString)).hostname
    : env[prefix + "_HOST"];
  assert(loopback.has(host), prefix + " 主机必须为本机");
  return new Client(
    connectionString
      ? {
          connectionString,
          connectionTimeoutMillis: 5000,
          query_timeout: 15000,
        }
      : {
          host,
          port: Number(env[prefix + "_PORT"] || 5432),
          user: env[prefix + "_USER"],
          password: env[prefix + "_PASSWORD"],
          database: env[prefix + "_DB"],
          connectionTimeoutMillis: 5000,
          query_timeout: 15000,
          ssl:
            env[prefix + "_SSL"] === "true"
              ? { rejectUnauthorized: false }
              : false,
        },
  );
}

async function readDatabase(prefix, connectionString, work) {
  const client = database(prefix, connectionString);
  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    return await work(client);
  } finally {
    await client.end();
  }
}

function register(id, description, work) {
  cases.push({ id, description, work });
}

function skip(reason) {
  return { skip: reason };
}

async function request(base, route, options = {}) {
  const headers = new Headers(options.headers);
  if (options.json !== undefined)
    headers.set("content-type", "application/json");
  const response = await fetch(new URL(route, local(base)), {
    method:
      options.method ||
      (options.json !== undefined || options.body ? "POST" : "GET"),
    headers,
    redirect: "manual",
    body:
      options.json === undefined ? options.body : JSON.stringify(options.json),
    signal: AbortSignal.timeout(options.timeout || 30000),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  const mime = response.headers.get("content-type") || "";
  return {
    status: response.status,
    route: new URL(route, base).pathname,
    bytes,
    mime,
    headers: response.headers,
    data:
      mime.includes("application/json") && bytes.length
        ? JSON.parse(bytes)
        : undefined,
  };
}

function expect(result, status) {
  assert.equal(
    result.status,
    status,
    result.route + " HTTP " + result.status + "，预期 " + status,
  );
  return result.data;
}

async function expectApp(route, status, options) {
  const response = await request(app, route, options);
  expect(response, status);
  return response;
}

async function parallel(items, count, work) {
  let offset = 0;
  const outcomes = await Promise.allSettled(
    Array.from({ length: Math.min(items.length, count) }, async () => {
      while (offset < items.length) await work(items[offset++]);
    }),
  );
  const failed = outcomes.find((outcome) => outcome.status === "rejected");
  if (failed) throw failed.reason;
}

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const publication = (patent) =>
  patent.pub_country + patent.doc_number + patent.kind;
const strategy = (fields) => ({
  topic: "数据库样本测试",
  keywords: [],
  sortBy: "relevance",
  ...fields,
});
const patentPath = (patent) => "/api/patents/" + patent.id;

function verifyWord(response, title, images = false) {
  expect(response, 200);
  assert.match(response.mime, /wordprocessingml/);
  const zip = new AdmZip(response.bytes);
  assert(zip.getEntry("[Content_Types].xml"));
  const xml = zip.readAsText("word/document.xml");
  const errors = [];
  const parsed = new DOMParser({
    errorHandler: (level, msg) => errors.push(level + msg),
  }).parseFromString(xml, "application/xml");
  assert.equal(errors.length, 0);
  assert(
    parsed.documentElement.textContent.includes(title),
    "Word 正文中缺少完整标题",
  );
  if (images)
    assert(
      zip
        .getEntries()
        .some(({ entryName }) => entryName.startsWith("word/media/")),
      "有附图的专利导出后没有嵌入图片",
    );
}

const rows = {};
let missingPublication;
let figurePatent;
let plainPatent;

register(
  "DATA-01",
  "读取全部专利条目、全文覆盖、附图关联及 IPC 样本",
  async () => {
    await readDatabase("CNIPA_PG", null, async (db) => {
      rows.patents = (
        await db.query(
          "SELECT id, doc_number, kind, pub_country, title, pub_date, abstract_fig_key FROM cnipa.patent ORDER BY doc_number, kind",
        )
      ).rows;
      rows.images = (
        await db.query(
          "SELECT i.id,i.patent_id,i.is_abstract, a.oss_key,a.content_hash,a.size,a.content_type FROM cnipa.patent_image i LEFT JOIN cnipa.image_asset a ON a.id=i.asset_id ORDER BY i.patent_id,i.id",
        )
      ).rows;
      rows.ipcs = (
        await db.query(
          "SELECT code_norm AS code,count(DISTINCT patent_id)::int AS patents FROM cnipa.patent_ipc WHERE code_norm IS NOT NULL GROUP BY 1 ORDER BY 2 DESC,1 LIMIT 20",
        )
      ).rows;
      coverage.patentTables = (
        await db.query(
          "SELECT relname AS name FROM pg_stat_user_tables WHERE schemaname='cnipa' ORDER BY 1",
        )
      ).rows.map((r) => r.name);
      coverage.patentKinds = (
        await db.query(
          "SELECT kind,count(*)::int AS patents,count(app_date)::int AS with_application_date,count(NULLIF(claims::text,''))::int AS with_claims,count(NULLIF(description::text,''))::int AS with_description FROM cnipa.patent GROUP BY 1 ORDER BY 1",
        )
      ).rows;
    });
    assert(rows.patents.length > 0);
    assert.equal(
      new Set(rows.patents.map(publication)).size,
      rows.patents.length,
    );
    const withImages = new Set(rows.images.map((image) => image.patent_id));
    figurePatent =
      rows.patents.find(
        (p) =>
          p.doc_number === "210045065" &&
          p.kind === "U" &&
          withImages.has(p.id),
      ) || rows.patents.find((p) => withImages.has(p.id));
    plainPatent = rows.patents.find((p) => !withImages.has(p.id));
    const used = new Set(rows.patents.map((p) => p.doc_number));
    let unused = 999999999;
    while (used.has(String(unused))) unused--;
    missingPublication = "CN" + unused + "U";
    Object.assign(coverage, {
      patents: rows.patents.length,
      patentsWithImages: withImages.size,
      imageLinks: rows.images.length,
      imageObjects: new Set(rows.images.map((i) => i.oss_key)).size,
      figureExample: figurePatent && publication(figurePatent),
      noImageExample: plainPatent && publication(plainPatent),
      missingPublication,
    });
  },
);

register("DATA-02", "读取业务库中会话、消息、任务和反馈的数量", async () => {
  await readDatabase("POSTGRES", env.MASTRA_DATABASE_URL, async (db) => {
    const tables = [
      "agent_conversations",
      "mastra_messages",
      "qa_message_sources",
      "disclosure_tasks",
      "disclosure_versions",
      "report_tasks",
      "report_versions",
      "user_feedback",
      "user_feedback_images",
    ];
    coverage.agentTables = {};
    for (const table of tables) {
      const schemaTable = "mastra_agent." + table;
      const exists = (
        await db.query("SELECT to_regclass($1) IS NOT NULL AS present", [
          schemaTable,
        ])
      ).rows[0].present;
      coverage.agentTables[table] = exists
        ? Number(
            (await db.query("SELECT count(*) FROM " + schemaTable)).rows[0]
              .count,
          )
        : null;
    }
  });
});

register(
  "DATA-03",
  "比对 PostgreSQL 与 OpenSearch 的全部专利主键、公开号和类型",
  async () => {
    if (!rows.patents) return skip("专利数据盘点不可用");
    if (!env.OPENSEARCH_URL || !env.OPENSEARCH_TEXT_INDEX)
      return skip("未配置文本索引");
    const os = local(new URL(env.OPENSEARCH_URL));
    const index = encodeURIComponent(env.OPENSEARCH_TEXT_INDEX);
    const headers = {};
    if (env.OPENSEARCH_API_KEY)
      headers.authorization = "ApiKey " + env.OPENSEARCH_API_KEY;
    else if (env.OPENSEARCH_USERNAME)
      headers.authorization =
        "Basic " +
        Buffer.from(
          env.OPENSEARCH_USERNAME + ":" + (env.OPENSEARCH_PASSWORD || ""),
        ).toString("base64");
    const observed = new Map();
    for (let start = 0; start < rows.patents.length; start += 100) {
      const ids = rows.patents.slice(start, start + 100).map((p) => p.id);
      const result = expect(
        await request(os, "/" + index + "/_search", {
          headers,
          json: {
            size: ids.length,
            query: { terms: { patent_id: ids } },
            _source: ["patent_id", "doc_number", "kind"],
          },
        }),
        200,
      );
      for (const { _source: item } of result.hits.hits) {
        assert(!observed.has(item.patent_id), "同一专利存在重复索引文档");
        observed.set(item.patent_id, item);
      }
    }
    const count = expect(
      await request(os, "/" + index + "/_count", { headers }),
      200,
    ).count;
    assert.equal(count, rows.patents.length, "文本索引与样本库总量不符");
    for (const p of rows.patents) {
      const stored = observed.get(p.id);
      assert(stored, publication(p) + " 未索引");
      assert.equal(stored.doc_number, p.doc_number);
      assert.equal(stored.kind, p.kind);
    }
    coverage.textIndexed = observed.size;
    if (env.OPENSEARCH_SEMANTIC_INDEX) {
      const semantic = expect(
        await request(
          os,
          "/" + encodeURIComponent(env.OPENSEARCH_SEMANTIC_INDEX) + "/_count",
          { headers },
        ),
        200,
      );
      coverage.semanticIndexed = semantic.count;
    }
  },
);

register(
  "DATA-04",
  "从 Redis 字典取实际使用的 IPC 并与释义接口对照",
  async () => {
    if (!rows.ipcs?.length || !env.REDIS_URL)
      return skip("无 IPC 样本或未配置 Redis");
    const redis = new Redis(local(new URL(env.REDIS_URL)).toString(), {
      lazyConnect: true,
      connectTimeout: 5000,
      commandTimeout: 5000,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
    });
    redis.on("error", () => {});
    const key = env.IPC_REDIS_KEY || "classifications:ipc";
    try {
      await redis.connect();
      const requested = rows.ipcs.map((entry) => entry.code);
      const [count, values] = await Promise.all([
        redis.hlen(key),
        redis.hmget(key, ...requested),
      ]);
      assert(count > 0, "IPC 字典为空");
      coverage.ipcDictionarySize = count;
      const ipcMap = Object.fromEntries(
        values.flatMap((value, index) => {
          const label = value && JSON.parse(value).title_zh?.trim();
          return label ? [[requested[index], label]] : [];
        }),
      );
      assert(Object.keys(ipcMap).length > 0, "常用 IPC 都无中文释义");
      const response = await expectApp("/api/report/ipc-meanings", 200, {
        json: { codes: requested },
      });
      assert.deepEqual(response.data.descriptions, ipcMap);
    } finally {
      redis.disconnect();
    }
  },
);

for (const page of [
  "/qa",
  "/patent-search",
  "/patent-parse",
  "/patent-search-formula",
  "/report",
  "/disclosure",
]) {
  register(
    "PAGE-" + page.slice(1),
    "页面 " + page + " 正常提供 HTML",
    async () => {
      const result = await expectApp(page, 200);
      assert.match(result.mime, /text\/html/);
    },
  );
}

register(
  "SEARCH-01",
  "真实公开号精确命中，错误后缀与不存在公开号返回空结果",
  async () => {
    const p = figurePatent || plainPatent;
    if (!p) return skip("无专利样本");
    const hits = async (docNumber) =>
      (
        await expectApp(paging, 200, {
          json: { strategy: strategy({ docNumber }) },
        })
      ).data.items;
    assert.deepEqual(
      (await hits(publication(p))).map((item) => item.id),
      [p.id],
    );
    assert.deepEqual(await hits(missingPublication), []);
    const anotherKind = ["A", "B", "U"].find(
      (kind) =>
        kind !== p.kind &&
        !rows.patents.some(
          (candidate) =>
            candidate.doc_number === p.doc_number && candidate.kind === kind,
        ),
    );
    if (anotherKind)
      assert.deepEqual(
        await hits(p.pub_country + p.doc_number + anotherKind),
        [],
      );
  },
);

async function allPages(filters) {
  let cursor;
  let total;
  const seen = new Set();
  const cursors = new Set();
  for (;;) {
    const page = (
      await expectApp(paging, 200, {
        json: { strategy: strategy(filters), cursor },
      })
    ).data;
    total ??= page.total;
    assert.equal(page.total, total, "后续页的总数改变");
    assert(page.items.length <= 10);
    for (const item of page.items) {
      assert(!seen.has(item.id), "结果重复：" + item.id);
      seen.add(item.id);
    }
    cursor = page.nextCursor;
    if (!cursor) break;
    assert(!cursors.has(cursor) && page.items.length > 0, "游标重复或空页");
    cursors.add(cursor);
    assert(cursors.size <= (rows.patents.length || 0), "游标未正常终止");
  }
  assert.equal(seen.size, total, "分页遗漏");
  return seen;
}

register(
  "SEARCH-02",
  "按真实专利类型遍历全部游标页，结果集合与 SQL 一致",
  async () => {
    if (!rows.patents?.length) return skip("无专利样本");
    for (const { kind } of coverage.patentKinds) {
      assert.deepEqual(
        await allPages({ kind }),
        new Set(rows.patents.filter((p) => p.kind === kind).map((p) => p.id)),
      );
    }
  },
);

register(
  "SEARCH-03",
  "按公开日精确筛选，开始与结束日相同仍含当天记录",
  async () => {
    const p = figurePatent || plainPatent;
    if (!p?.pub_date) return skip("无公开日样本");
    const day =
      p.pub_date instanceof Date
        ? p.pub_date.toISOString().slice(0, 10)
        : p.pub_date;
    const expected = rows.patents.filter(
      (r) => String(r.pub_date) === String(p.pub_date),
    );
    assert.deepEqual(
      await allPages({ dateFrom: day, dateTo: day }),
      new Set(expected.map((r) => r.id)),
    );
  },
);

register(
  "SEARCH-04",
  "拒绝倒置日期、未知类型、非法布尔式和损坏游标",
  async () => {
    const valid = strategy({ kind: "U" });
    for (const json of [
      { strategy: { ...valid, dateFrom: "2022-01-01", dateTo: "2020-01-01" } },
      { strategy: { ...valid, kind: "UNKNOWN" } },
      {
        strategy: {
          ...valid,
          keywords: ["冷却"],
          keywordExpression: "(冷却 AND",
        },
      },
      { strategy: valid, cursor: "invalid-cursor" },
    ])
      await expectApp(paging, 400, { json });
  },
);

register("SEARCH-05", "按 PostgreSQL 中的 IPC 交叉核对结果", async () => {
  if (!rows.ipcs?.length) return skip("无专利 IPC 样本");
  const code = rows.ipcs.find(({ code }) =>
    /^[A-HY]\d{2}[A-Z]\d+\/\d+$/.test(code),
  )?.code;
  if (!code) return skip("无具体 IPC 小组");
  const expected = await readDatabase(
    "CNIPA_PG",
    null,
    async (db) =>
      (
        await db.query(
          "SELECT DISTINCT patent_id FROM cnipa.patent_ipc WHERE code_norm=$1",
          [code],
        )
      ).rows,
  );
  const found = await allPages({ ipcCodes: [code] });
  for (const { patent_id: id } of expected)
    assert(found.has(id), "IPC 检索遗漏 " + code + " 下的库内专利 " + id);
});

register(
  "FIG-01",
  "读取所有附图关联，比较 MIME、字节大小和 SHA-256",
  async () => {
    if (!rows.images?.length) return skip("样本库无附图");
    await parallel(rows.images, 8, async (figure) => {
      assert(
        figure.oss_key && /^[a-f0-9]{64}$/i.test(figure.content_hash),
        "附图资产元数据不完整",
      );
      const image = await expectApp(
        "/api/patents/" + figure.patent_id + "/images/" + figure.id,
        200,
      );
      assert.equal(image.mime, figure.content_type);
      assert.equal(image.bytes.length, Number(figure.size));
      assert.equal(hash(image.bytes), figure.content_hash.toLowerCase());
    });
  },
);

register("FIG-02", "拒绝将已存在的图片绑定到其他专利读取", async () => {
  const image = rows.images?.[0];
  const other = rows.patents?.find((p) => p.id !== image?.patent_id);
  if (!image || !other) return skip("无跨专利样本");
  await expectApp(patentPath(other) + "/images/" + image.id, 404);
});

register(
  "FIG-03",
  "摘要图与正文图复用同一对象时均可按各自关联读取",
  async () => {
    const abstract = rows.images?.find(
      (i) =>
        i.is_abstract &&
        rows.images.some(
          (j) =>
            !j.is_abstract &&
            i.patent_id === j.patent_id &&
            i.oss_key === j.oss_key,
        ),
    );
    if (!abstract) return skip("无复用附图");
    const body = rows.images.find(
      (i) =>
        !i.is_abstract &&
        i.patent_id === abstract.patent_id &&
        i.oss_key === abstract.oss_key,
    );
    const route = (i) => "/api/patents/" + i.patent_id + "/images/" + i.id;
    const files = await Promise.all([
      expectApp(route(abstract), 200),
      expectApp(route(body), 200),
    ]);
    assert.deepEqual(files[0].bytes, files[1].bytes);
  },
);

register(
  "EXPORT-01",
  "有图和无图专利均可导出 Word；有图文档包含媒体",
  async () => {
    if (!figurePatent && !plainPatent) return skip("无正文样本");
    for (const [p, hasImages] of [
      [figurePatent, true],
      [plainPatent, false],
    ]) {
      if (p)
        verifyWord(
          await request(app, patentPath(p) + "/export?format=docx"),
          p.title,
          hasImages,
        );
    }
  },
);

register("EXPORT-02", "有图专利 PDF 能被解析，导出无附图告警", async () => {
  if (!figurePatent) return skip("无带图专利");
  const pdf = await expectApp(
    patentPath(figurePatent) + "/export?format=pdf",
    200,
    { timeout: 120000 },
  );
  assert.equal(pdf.mime, "application/pdf");
  assert.equal(pdf.headers.get("x-patent-export-warnings"), "0");
  const parsed = await PDFDocument.load(pdf.bytes);
  assert(parsed.getPageCount() >= 1);
});

register("EXPORT-03", "专利导出拒绝未知格式和不存在编号", async () => {
  await expectApp("/api/patents/" + missingId + "/export?format=txt", 400);
  await expectApp("/api/patents/" + missingId + "/export?format=docx", 404);
});

register(
  "PARSE-01",
  "解析入口拒绝非法、超量公开号并区分合法但未收录",
  async () => {
    if (!missingPublication) return skip("缺少库内号码基线");
    const route = "/api/patent/parse/numbers";
    await expectApp(route, 400, { json: { numbers: ["不是公开号"] } });
    await expectApp(route, 400, {
      json: { numbers: Array(11).fill(missingPublication) },
    });
    await expectApp(route, 404, { json: { numbers: [missingPublication] } });
  },
);

function multipart(files = []) {
  const form = new FormData();
  for (const [name, bytes] of files)
    form.append("files", new Blob([bytes]), name);
  return form;
}

register("PARSE-02", "上传数量、类型和总容量边界", async () => {
  const route = "/api/patent/parse/files";
  await expectApp(route, 400, { body: multipart() });
  await expectApp(route, 400, { body: multipart([["data.txt", "测试"]]) });
  await expectApp(route, 400, {
    body: multipart(
      Array.from({ length: 11 }, (_, id) => [id + ".pdf", "测试"]),
    ),
  });
  await expectApp(route, 413, {
    body: multipart([["oversized.png", Buffer.alloc(20 * 1024 ** 2 + 1)]]),
  });
});

register("FORMULA-01", "检索式生成及执行入口拒绝无效输入", async () => {
  const route = "/api/report/search-formula-generation";
  for (const json of [
    null,
    { keywords: [] },
    { keywords: [42] },
    { keywords: ["冷却"], outputFormat: "unknown" },
  ]) {
    await expectApp(route, 400, { json });
  }
  await expectApp("/api/report/patent-search", 400, {
    json: { formula: "TI=(" },
  });
  await expectApp("/api/report/ipc-meanings", 400, {
    json: { codes: Array(21).fill("H05K7/20") },
  });
});

register(
  "QA-01",
  "问答拒绝空消息和超长消息，将交底书请求引导至专用入口",
  async () => {
    const route = "/api/agent/chat";
    for (const message of ["   ", "测".repeat(20001)]) {
      await expectApp(route, 400, { json: { mode: "qa", message } });
    }
    const result = await expectApp(route, 409, {
      json: { mode: "auto", message: "请撰写一份交底书" },
    });
    assert.equal(result.data.redirect, "/disclosure");
  },
);

register(
  "DISCLOSURE-01",
  "使用库内专利标题导出交底书模板，验证 Word XML 和特殊字符",
  async () => {
    const p = figurePatent || plainPatent;
    if (!p) return skip("无专利样本");
    const route = "/api/disclosure/template-export";
    const inventionName = p.title + " $& <试验>";
    verifyWord(
      await request(app, route, {
        json: {
          inventionName,
          technicalField: "样本技术领域",
          techBackground: "引自样本专利",
          technicalSolution: "用于测试交底书字段能完整写入文档的技术方案。",
        },
      }),
      inventionName,
    );
    for (const json of [null, {}]) await expectApp(route, 400, { json });
  },
);

register(
  "REPORT-01",
  "使用库内专利标题导出检索报告，保留特殊字符和检索式",
  async () => {
    const p = figurePatent || plainPatent;
    if (!p) return skip("无专利样本");
    const route = "/api/report/template-export";
    const proposalName = p.title + " $& <试验>";
    verifyWord(
      await request(app, route, {
        json: {
          proposalName,
          ipcList: [],
          generatedFormula: "TI=(治理装置)",
          searchResults: [],
          proposalGrade: "B",
          authorizationProspect: "中",
          usageProspect: "高",
          conclusion: "待复核",
        },
      }),
      proposalName,
    );
    for (const json of [null, {}]) await expectApp(route, 400, { json });
    await expectApp("/api/agent/reports", 400, { json: {} });
    await expectApp("/api/agent/reports?conversationId=" + missingId, 404);
  },
);

function feedback(content, image) {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    category: "bug",
    content,
    page: "/qa",
    module: "数据库回归",
  }))
    form.set(key, value);
  if (image)
    form.append(
      "images",
      new Blob([image], { type: "image/png" }),
      "sample.png",
    );
  return form;
}

register("SESSION-01", "新的匿名会话不读取已有用户历史和资源", async () => {
  const initial = await expectApp(conversations, 200);
  assert.deepEqual(initial.data.items, []);
  assert.match(initial.headers.get("set-cookie") || "", /patent_anon_id=/);
  await expectApp(conversations + "/" + missingId, 404);
  await expectApp(conversations + "?type=unknown", 400);
});

register("LOAD-01", "并发混合读取精确检索、页面和附图", async () => {
  if (!figurePatent) return skip("无带图专利");
  const sample = rows.images.slice(0, 32);
  const latency = [];
  const started = performance.now();
  await parallel(
    Array.from({ length: 60 }, (_, id) => id),
    12,
    async (id) => {
      const birth = performance.now();
      if (id % 3 === 0) {
        const result = await expectApp(paging, 200, {
          json: {
            strategy: strategy({ docNumber: publication(figurePatent) }),
          },
        });
        assert.equal(result.data.items[0]?.id, figurePatent.id);
      } else if (id % 3 === 1) {
        await expectApp("/patent-search", 200);
      } else {
        const image = sample[id % sample.length];
        const result = await expectApp(
          "/api/patents/" + image.patent_id + "/images/" + image.id,
          200,
        );
        assert.equal(hash(result.bytes), image.content_hash);
      }
      latency.push(performance.now() - birth);
    },
  );
  latency.sort((a, b) => a - b);
  coverage.load = {
    requests: latency.length,
    concurrency: 12,
    p95Ms: Math.round(latency[Math.ceil(latency.length * 0.95) - 1]),
    elapsedMs: Math.round(performance.now() - started),
  };
});

let isolatedApp;
let isolatedCookie;

register("WRITE-00", "检查测试实例和隔离业务库", async () => {
  if (!writeMode) return skip("未启用 --isolated-writes");
  assert(isolationUrl && isolationDatabase, "需要显式指定隔离实例和业务数据库");
  const candidate = local(new URL(isolationUrl));
  const databaseUrl = local(new URL(isolationDatabase));
  assert.notEqual(
    candidate.origin,
    deployedApp.origin,
    "隔离实例不能与只读实例共用地址",
  );
  assert.match(
    databaseUrl.pathname,
    /^\/patent_qa_[a-z0-9_]+$/,
    "隔离库名需以 patent_qa_ 开头",
  );
  assert.notEqual(databaseUrl.pathname.slice(1), env.POSTGRES_DB);
  await readDatabase("POSTGRES", isolationDatabase, async (db) => {
    assert.equal(
      (await db.query("SELECT current_database() AS name")).rows[0].name,
      databaseUrl.pathname.slice(1),
    );
  });
  const start = await request(candidate, conversations);
  expect(start, 200);
  assert.deepEqual(start.data.items, []);
  isolatedCookie = start.headers.get("set-cookie")?.split(";")[0];
  assert(isolatedCookie);
  isolatedApp = candidate;
});

const isolated = (route, options = {}) =>
  request(isolatedApp, route, {
    ...options,
    headers: { cookie: isolatedCookie, ...options.headers },
  });

async function verifyOwnerRow(id) {
  const resource = isolatedCookie.split("=")[1];
  await readDatabase("POSTGRES", isolationDatabase, async (db) => {
    const result = await db.query(
      "SELECT resource_id FROM mastra_agent.agent_conversations WHERE id=$1",
      [id],
    );
    assert.equal(
      result.rows[0]?.resource_id,
      resource,
      "会话没有写入指定隔离库",
    );
  });
}

register("WRITE-01", "会话边界、重命名、匿名客户端隔离与删除", async () => {
  if (!isolatedCookie) return skip("隔离实例未启用或不可用");
  const created = expect(
    await isolated(conversations, { json: { title: "测".repeat(80) } }),
    201,
  );
  assert.equal(created.title.length, 80);
  await verifyOwnerRow(created.id);
  const route = conversations + "/" + created.id;
  expect(
    await isolated(conversations, { json: { title: "测".repeat(81) } }),
    400,
  );
  expect(await request(isolatedApp, route), 404);
  const patched = expect(
    await isolated(route, {
      method: "PATCH",
      json: { title: "数据库测试会话" },
    }),
    200,
  );
  assert.equal(patched.title, "数据库测试会话");
  expect(await isolated(route, { method: "DELETE" }), 200);
  expect(await isolated(route), 404);
});

register("WRITE-02", "创建超过 50 条本次会话，摘要仍可检索第一条", async () => {
  if (!isolatedCookie) return skip("隔离实例未启用或不可用");
  const tag = "历史测试-" + randomUUID().slice(0, 8);
  const created = [];
  try {
    await parallel(
      Array.from({ length: 55 }, (_, i) => i),
      6,
      async (i) => {
        const row = expect(
          await isolated(conversations, { json: { title: tag + "-" + i } }),
          201,
        );
        created.push(row);
      },
    );
    assert.equal(new Set(created.map((row) => row.id)).size, 55);
    const history = expect(await isolated(conversations + "?summary=1"), 200);
    const actual = new Set(
      history.items
        .filter((row) => row.title.startsWith(tag))
        .map((row) => row.id),
    );
    assert.deepEqual(actual, new Set(created.map((row) => row.id)));
  } finally {
    await parallel(created, 6, async (row) =>
      expect(
        await isolated(conversations + "/" + row.id, { method: "DELETE" }),
        200,
      ),
    );
  }
});

register(
  "WRITE-03",
  "确认检索条件，保存真实专利命中并恢复检索会话",
  async () => {
    if (!isolatedCookie || !figurePatent)
      return skip("隔离实例或专利样本不可用");
    const result = expect(
      await isolated("/api/agent/patent-search/run", {
        json: { strategy: strategy({ docNumber: publication(figurePatent) }) },
      }),
      200,
    );
    assert(result.conversationId);
    await verifyOwnerRow(result.conversationId);
    const route = conversations + "/" + result.conversationId;
    try {
      const readback = expect(await isolated(route), 200);
      assert.equal(readback.conversation.type, "search");
      assert.equal(
        readback.conversation.searchResults.items[0]?.id,
        figurePatent.id,
      );
    } finally {
      expect(await isolated(route, { method: "DELETE" }), 200);
    }
  },
);

register(
  "WRITE-04",
  "交底书保存后恢复章节，拒绝跨会话访问和未审查导出",
  async () => {
    if (!isolatedCookie || !figurePatent)
      return skip("隔离实例或专利样本不可用");
    const title = "交底书测试 " + publication(figurePatent);
    const { task } = expect(
      await isolated("/api/agent/disclosures", { json: { title } }),
      201,
    );
    await verifyOwnerRow(task.conversationId);
    const route = "/api/agent/disclosures/" + task.id;
    try {
      const command = {
        action: "save-step",
        operationId: randomUUID(),
        baseVersion: task.version,
        sections: { inventionName: figurePatent.title },
      };
      const saved = expect(await isolated(route, { json: command }), 200).task;
      assert(saved.version > task.version);
      const restored = expect(await isolated(route), 200).task;
      assert.equal(restored.state.sections.inventionName, figurePatent.title);
      expect(await request(isolatedApp, route), 404);
      expect(await isolated(route + "/export?version=" + saved.version), 409);
      const history = expect(
        await isolated(conversations + "?id=" + task.conversationId),
        200,
      );
      assert.equal(history.items[0].title, title);
    } finally {
      expect(
        await isolated(conversations + "/" + task.conversationId, {
          method: "DELETE",
        }),
        200,
      );
    }
  },
);

register("WRITE-05", "使用实际专利附图提交反馈并核对事务落库", async () => {
  if (!isolatedCookie || !rows.images?.length)
    return skip("隔离实例或附图样本不可用");
  const figure = rows.images.find(
    (image) =>
      image.content_type === "image/png" && Number(image.size) <= 5 * 1024 ** 2,
  );
  if (!figure) return skip("无符合反馈限制的 PNG");
  const original = await expectApp(
    "/api/patents/" + figure.patent_id + "/images/" + figure.id,
    200,
  );
  expect(await isolated("/api/feedback", { body: feedback("四个字符") }), 400);
  const fake = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    Buffer.alloc(16),
  ]);
  expect(
    await isolated("/api/feedback", {
      body: feedback("检查损坏的附图样本", fake),
    }),
    400,
  );
  const content = "数据库自动反馈 " + randomUUID();
  const result = expect(
    await isolated("/api/feedback", {
      body: feedback(content, original.bytes),
    }),
    201,
  );
  assert.equal(result.imageCount, 1);
  await readDatabase("POSTGRES", isolationDatabase, async (db) => {
    const records = (
      await db.query(
        "SELECT f.content,i.image_data FROM mastra_agent.user_feedback f JOIN mastra_agent.user_feedback_images i ON i.feedback_id=f.id WHERE f.id=$1",
        [result.id],
      )
    ).rows;
    assert.equal(records.length, 1);
    assert.equal(records[0].content, content);
    assert.equal(hash(records[0].image_data), figure.content_hash);
  });
});

register("WRITE-06", "保存检索式快照，恢复真实专利及确认状态", async () => {
  if (!isolatedCookie || !figurePatent) return skip("隔离实例或专利样本不可用");
  const route = "/api/patent/search-formula-history";
  const p = figurePatent;
  const payload = {
    fileName: "样本.docx",
    ipcList: [],
    keywords: [p.title],
    selectedTemplate: "keywords-only",
    formula: "TI=(" + p.title + ")",
    total: 1,
    confirmed: true,
    results: [
      {
        id: p.id,
        title: p.title,
        applicant: "",
        publicationNumber: publication(p),
        publicationDate: "",
        abstract: "",
      },
    ],
  };
  const saved = expect(await isolated(route, { json: payload }), 201);
  await verifyOwnerRow(saved.id);
  try {
    const restored = expect(
      await isolated(conversations + "/" + saved.id),
      200,
    );
    assert.equal(restored.conversation.searchResults.formula, payload.formula);
    assert.equal(restored.conversation.searchResults.results[0].id, p.id);
    assert.equal(restored.conversation.status, "completed");
  } finally {
    expect(
      await isolated(conversations + "/" + saved.id, { method: "DELETE" }),
      200,
    );
  }
});

const results = [];
for (const { id, description, work } of cases) {
  const started = performance.now();
  let item;
  try {
    const result = await work();
    item = result?.skip
      ? { status: "skip", detail: result.skip }
      : { status: "pass" };
  } catch (error) {
    const detail = (
      error instanceof Error ? error.message : String(error)
    ).slice(0, 900);
    item = { status: "fail", detail };
  }
  const result = {
    id,
    description,
    ...item,
    ms: Math.round(performance.now() - started),
  };
  results.push(result);
  console.log(
    result.status.toUpperCase(),
    id,
    description,
    result.detail || "",
  );
}
const summary = {
  total: results.length,
  passed: results.filter((r) => r.status === "pass").length,
  failed: results.filter((r) => r.status === "fail").length,
  skipped: results.filter((r) => r.status === "skip").length,
};
console.log(JSON.stringify({ summary, coverage }, null, 2));
if (file)
  writeFileSync(
    resolve(file),
    JSON.stringify({ summary, coverage, results }, null, 2) + "\n",
  );
if (summary.failed) process.exitCode = 1;
