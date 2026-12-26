const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  openStore,
  build,
  features,
  snapshot,
  sourceColumns,
  sourceRevision,
} = require("../../tools/recommendation-eval/association-store.cjs");
const {
  augment,
  compare,
  questionSets,
  sections,
  metrics,
} = require("../../tools/recommendation-eval/association-compare.cjs");
const { preflight, options } = require("../../tools/recommendation-eval/association.cjs");
const { render } = require("../../tools/recommendation-eval/association-report.cjs");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs"),
  path = require("node:path");
const pgTest = process.env.ASSOCIATION_PG_TEST === "1" ? test : test.skip;
let db, socket;
if (process.env.ASSOCIATION_PG_TEST === "1") {
  // Private, disposable cluster, no TCP and no access to the developer's .env or database.
  let started = false;
  test.before(async () => {
    socket = fs.mkdtempSync("/tmp/assoc-pg-");
    const env = { PATH: process.env.PATH, LANG: "C" };
    execFileSync(
      "initdb",
      [
        "-D",
        socket + "/data",
        "--auth-local=trust",
        "--auth-host=reject",
        "--no-locale",
        "-E",
        "UTF8",
        "-U",
        "fixture",
      ],
      { env },
    );
    execFileSync(
      "pg_ctl",
      [
        "-D",
        socket + "/data",
        "-l",
        socket + "/server.log",
        "-o",
        "-k " + socket + " -c listen_addresses= -c unix_socket_permissions=0700",
        "-w",
        "start",
      ],
      { env },
    );
    started = true;
    db = new (require("pg").Client)({ database: "postgres", user: "fixture", host: socket, port: 5432 });
    await db.connect();
    await db.query(`
      CREATE SCHEMA cnipa;
      CREATE TABLE cnipa.patent(id uuid PRIMARY KEY,title text,abstract text,claims jsonb,family_id text);
      CREATE TABLE cnipa.patent_ipc(patent_id uuid,ipc_code text,code_norm text);
      CREATE INDEX fixture_ipc ON cnipa.patent_ipc(patent_id);
      INSERT INTO cnipa.patent SELECT md5(i::text)::uuid,'一种锂电池散热板'||i,'锂电池组冷却液流道风扇散热，冷却液循环泵',
        '[{"text":"电池冷却，水冷板，液冷板"}]'::jsonb,'F'||((i-1)/3) FROM generate_series(1,612) i;
      INSERT INTO cnipa.patent_ipc SELECT id,'H01M 10/613',NULL FROM cnipa.patent;
      INSERT INTO cnipa.patent_ipc SELECT id,'H01M10/613',NULL FROM cnipa.patent;
      CREATE ROLE evaluator LOGIN;
      GRANT USAGE ON SCHEMA cnipa TO evaluator;
      GRANT SELECT ON ALL TABLES IN SCHEMA cnipa TO evaluator;
      GRANT CREATE ON DATABASE postgres TO evaluator;
    `);
  });
  test.after(async () => {
    if (db) await db.end();
    if (started) execFileSync("pg_ctl", ["-D", socket + "/data", "-w", "-m", "fast", "stop"]);
    if (socket) fs.rmSync(socket, { recursive: true, force: true });
  });
}
pgTest("PostgreSQL 全量 612 篇，断点同事务，重跑、三向统计、同族隔离和版本检查", async (t) => {
  const hooks = require("../../tools/portable-runtime/vectorize-ipc.cjs").installResolution();
  t.after(() => hooks.deregister());
  const columns = await sourceColumns(db, true),
    revision = await sourceRevision(db);
  const identity = "a".repeat(64);
  const store = await openStore(db, identity);
  const ctx = { db, columns, revision, store, identity, seed: "7", perClass: 1, pageSize: 100 };
  await assert.rejects(
    build({
      ...ctx,
      progress: (s) => {
        if (s.scanned === 300) throw Error("暂停");
      },
    }),
    /暂停/,
  );
  const partial = await store.state();
  assert.equal(partial.scanned, 300);
  await assert.rejects(build({ ...ctx, identity: "changed" }), /断点/);
  await assert.rejects(
    store.addPage(
      [{ patent_id: "ffffffff-ffff-ffff-ffff-ffffffffffff", title: "重复", ipc_codes: [], claims: "" }],
      {
        ...partial,
        seed: "invalid",
      },
    ),
  );
  assert.equal((await store.state()).scanned, 300);
  const state = await build(ctx);
  assert.equal(state.scanned, 612);
  assert.equal(state.claims, 612);
  const bank = await store.freeze(state);
  assert.equal(bank.held, 3);
  assert.equal(bank.rows.length, 1);
  assert.deepEqual(bank.rows[0].codes, ["H01M10/613"]);
  assert.equal((await store.lookup(false)("电池", "ipc"))[0].n, 612);
  assert.equal((await store.lookup(true)("电池", "ipc"))[0].n, 609);
  assert.equal((await store.lookup(false)("#H01M10/613", "keywords")).find((x) => x.term === "电池").n, 612);
  assert.ok((await store.lookup(false)("电池", "keywords")).length);
  assert.equal((await store.freeze(state)).held, 3);
  await t.test("三项联调读取留出题、剔除同族，重跑复用检索，不写权重", async () => {
    const { questions } = require("../../tools/recommendation-eval/pipeline-data.cjs");
    const { run } = require("../../tools/recommendation-eval/pipeline.cjs");
    const root = path.join(socket, "评测 结果"),
      folder = path.join(root, store.id);
    const ctx = {
      db,
      store,
      bank,
      columns,
      revision,
      root,
      folder,
      mode: "pipeline-local",
      seed: "7",
      sample: true,
      config: { textIndex: "test" },
    };
    const [question] = await questions(ctx);
    assert.equal(question.excluded.length, 3);
    assert.equal(question.material.claim, "");
    assert.match((await questions({ ...ctx, includeClaim: true }))[0].material.claim, /液冷板/);
    let searches = 0;
    const request = async (url, body) => {
      if (url.endsWith("/_search")) {
        searches++;
        assert.deepEqual(body.query.bool.must_not[0].ids.values, question.excluded);
        return { hits: { total: { value: 0, relation: "eq" }, hits: [] } };
      }
      if (url.endsWith("/_count")) return { count: 612 };
      return {
        indices: {
          test: { uuid: "1", shards: { 0: [{ routing: { primary: true }, seq_no: { max_seq_no: 1 } }] } },
        },
      };
    };
    const rev = await snapshot(request, "test");
    assert.equal(await run({ ...ctx, request, rev }), 0);
    const n = searches;
    assert.ok(n > 0);
    assert.equal(await run({ ...ctx, request, rev }), 0);
    assert.equal(searches, n);
    assert.match(fs.readFileSync(path.join(root, "latest-pipeline-local.html"), "utf8"), /本地联调/);
    assert.ok(!fs.existsSync(path.join(root, "active.json")));
  });
  await store.close();
  const reopened = await openStore(db, identity);
  assert.equal((await reopened.state()).ready, true);
  assert.equal((await reopened.lookup(false)("电池", "ipc"))[0].n, 612);
  await reopened.close();
  await db.query(
    "UPDATE cnipa.patent_ipc SET ipc_code='A01G25/02' WHERE ctid=(SELECT ctid FROM cnipa.patent_ipc LIMIT 1)",
  );
  assert.notEqual((await sourceRevision(db)).version, revision.version);
  await db.query("ALTER TABLE cnipa.patent DROP COLUMN family_id");
  assert.equal((await sourceColumns(db, true)).family, "NULL::text");
});
test("多标签分类清洗、标题防泄漏及正文缺失", () => {
  const row = features({
    title: "CN1234567A 电池 H01M10/613",
    ipc_codes: ["H01M10/613", "H01M 10/613", "A01G25/02"],
  });
  assert.equal(row.title, "电池");
  assert.deepEqual(row.codes, ["H01M10/613", "A01G25/02"]);
  assert.deepEqual(features({}).words, []);
});
test("A至H两种固定题均覆盖，输入无答案，新旧采用相同候选，缓存仅重跑失败题", async (t) => {
  const bank = {
    groups: [{ cls: "H01", n: 1 }],
    rows: [
      {
        cls: "H01",
        id: "doc",
        input: { keywords: ["电池"], featureText: "冷却" },
        codes: ["H01M10/613"],
        gold: ["冷板"],
      },
    ],
  };
  const sets = questionSets(bank);
  for (const kind of ["probes", "keywords"])
    assert.deepEqual([...new Set(sets[kind].map((q) => q.section))].sort(), sections);
  let calls = 0;
  const params = {
    sets,
    links: () => [],
    allow: () => true,
    cache: {
      data: new Map(),
      async get(key) {
        return this.data.get(key);
      },
      async put(key, val) {
        this.data.set(key, val);
      },
    },
    collect: async (_, row) => {
      assert.ok(!row.answers && !row.section && !row.gold);
      if (++calls === 1) throw { reason: "测试" };
      return ["<script>"];
    },
  };
  const previous = await compare(params);
  assert.equal(previous.ipc.overall.n, 0);
  const count = calls;
  const results = await compare(params);
  assert.equal(calls, count + 1);
  assert.equal(results.ipc.overall.n, 1);
  assert.equal(results.ipc.overall.changed, 0);
  const page = render({
    state: { scanned: 1, total: 1, claims: 0, family: 0 },
    sample: true,
    mode: "offline",
    groups: bank.groups,
    classes: ["H01", "D06"],
    results,
    held: 1,
    index: "sample",
  });
  assert.match(page, /D06/);
  assert.doesNotMatch(page, /<script>/);
});
test("高支持度能补回原前五之外的分类和关联词，单篇不会新增候选", async () => {
  const input = { keywords: ["电池"], featureText: "动力电池" };
  const base = ["a", "b", "c", "d", "e"];
  const links = (_, kind) => [{ term: kind === "ipc" ? "H01M10/613" : "液冷板", score: 0.8, n: 9 }];
  for (const kind of ["ipc", "keywords"]) {
    const { after } = await augment(kind, input, base, links, () => true);
    assert.equal(after[0], kind === "ipc" ? "H01M10/613" : "液冷板");
    assert.equal(metrics(kind, { answers: [after[0]] }, after).hit, 1);
    assert.deepEqual((await augment(kind, input, base, links, () => false)).after, base);
    assert.deepEqual(
      (
        await augment(
          kind,
          input,
          base,
          () => [{ term: "稀有", n: 1, score: 1 }],
          () => true,
        )
      ).after,
      base,
    );
  }
});
test("向量版本和维度检查，索引变动可识别，正式模式与本地模式互斥", async () => {
  const conf = { vectorEnabled: true, semanticIndex: "semantic", vectorField: "v", embeddingVersion: "v1" };
  function api(dimension, seq = 1) {
    return async (p, body) => {
      if (p.endsWith("_mapping"))
        return { semantic: { mappings: { properties: { v: { dimension, type: "knn_vector" } } } } };
      if (p.endsWith("_count")) {
        if (body) assert.equal(body.query.bool.filter[0].term.embedding_model_version, "v1");
        return { count: 42 };
      }
      return {
        indices: {
          semantic: { uuid: "x", shards: { 0: [{ routing: { primary: true }, seq_no: { max_seq_no: seq } }] } },
        },
      };
    };
  }
  assert.equal((await preflight(conf, api(4096))).count, 42);
  await assert.rejects(preflight(conf, api(2560)), /4096/);
  assert.notEqual((await snapshot(api(4096), "i")).version, (await snapshot(api(4096, 2), "i")).version);
  assert.throws(() => options(["--compare", "--offline"]));
});

pgTest("独立 Windows 工具包仅用 PostgreSQL 建库，随后模拟 4096 维服务对比", async (t) => {
  const path = require("node:path"),
    fs = require("node:fs"),
    os = require("node:os");
  const { spawnSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "知识库验收 "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.resolve(__dirname, "../..");
  const kit = path.join(dir, "association-pg-kit");
  fs.symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"), "junction");
  if (process.env.TEST_ASSOCIATION_KIT) {
    fs.cpSync(process.env.TEST_ASSOCIATION_KIT, kit, { recursive: true });
  } else {
    fs.mkdirSync(path.join(kit, "tools/portable-runtime"), { recursive: true });
    fs.symlinkSync(path.join(root, "src"), path.join(kit, "src"), "junction");
    fs.cpSync(path.join(root, "tools/recommendation-eval"), path.join(kit, "tools/recommendation-eval"), {
      recursive: true,
    });
    fs.copyFileSync(
      path.join(root, "tools/portable-runtime/vectorize-ipc.cjs"),
      path.join(kit, "tools/portable-runtime/vectorize-ipc.cjs"),
    );
  }
  const pgConfig = [
    "CNIPA_PG_HOST=" + socket,
    "CNIPA_PG_PORT=5432",
    "CNIPA_PG_DB=postgres",
    "CNIPA_PG_USER=evaluator",
  ];
  const run = (args) =>
    spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "--experimental-transform-types",
        "association-pg-kit/tools/recommendation-eval/association.cjs",
        ...args,
      ],
      { cwd: dir, encoding: "utf8", timeout: 30000, env: { PATH: process.env.PATH, NODE_ENV: "test" } },
    );
  fs.writeFileSync(path.join(dir, ".env"), pgConfig.join("\n"));
  await db.query(
    "GRANT USAGE ON SCHEMA recommendation TO evaluator; GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA recommendation TO evaluator",
  );
  const count = async () =>
    Number((await db.query("SELECT count(*) n FROM recommendation.build_progress")).rows[0].n);
  const previous = await count();
  const checked = run(["--check"]);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(await count(), previous);
  const built = run([]);
  assert.equal(built.status, 0, built.stdout + built.stderr);
  assert.equal(await count(), previous + 1);
  const query = run(["--lookup", "电池"]);
  assert.equal(query.status, 0, query.stderr);
  assert.match(query.stdout, /H01M10/);
  assert.equal(await count(), previous + 1);
  const config = [
    ...pgConfig,
    "OPENSEARCH_URL=http://search.invalid",
    "OPENSEARCH_TEXT_INDEX=patents_text",
    "REDIS_URL=redis://127.0.0.1:1",
    "IPC_REDIS_VECTOR_KEY=mock",
    "OPENAI_EMBEDDING_MODEL=test",
    "OPENAI_EMBEDDING_BASE_URL=http://model.invalid",
    "OPENAI_BASE_URL=http://model.invalid",
    "OPENAI_CHAT_MODEL=test",
    "OPENAI_API_KEY=placeholder",
  ].join("\n");
  fs.writeFileSync(path.join(dir, ".env"), config);
  fs.writeFileSync(
    path.join(dir, "mock.cjs"),
    `
    const Redis=require("ioredis").Redis;
    const vec=[1,...Array(4095).fill(0)];
    const name=JSON.stringify({title_zh:"电池冷却"});
    Redis.prototype.hlen=async()=>1;
    Redis.prototype.hscan=async()=>["0",["H01M10/613",name]];
    Redis.prototype.hmget=async(key,...fields)=>fields.map(()=>key==="mock"?JSON.stringify(vec):name);
    Redis.prototype.sendCommand=()=>{throw Error("unexpected redis command")};
    const hits=Array.from({length:12},(_,i)=>({ _id:"id"+(1000+i),sort:["id"+(1000+i)],
      _source:{patent_id:"id"+(1000+i),ipc_codes:["H01M10/613"],title:"一种电池冷却板"+i,abstract:"液冷板和电池冷却板的循环泵"} }));
    global.fetch=async(url,init)=>{
      url=String(url);
      if (process.env.NO_MODEL && url.includes("model.invalid")) process.exit(11);
      if(url.includes("_stats/")) return Response.json({indices:{one:{uuid:"a",shards:{0:[{routing:{primary:true},seq_no:{max_seq_no:1}}]}}}});
      if(url.endsWith("_mapping")) return Response.json({idx:{mappings:{properties:{title_abstract_vector:{type:"knn_vector",dimension:4096}}}}});
      if(url.endsWith("/_count")) return Response.json({count:612});
      const q=JSON.parse(init.body);
      if(url.endsWith("/embeddings")) return Response.json({data:[q.input].flat().map((_,index)=>({index,embedding:vec}))});
      if(process.env.FLOW && url.endsWith("/chat/completions") && !JSON.stringify(q.messages).includes("similarTerms")) {
        const prompt = JSON.stringify(q.messages);
        const text="锂电池组冷却液流道风扇散热，冷却液循环泵";
        if (prompt.includes("人工标注专用词")) process.exit(8);
        const data = prompt.includes("第一阶段：独立技术单元识别") ? {units:[{text,references:["E2"]}]}
          : prompt.includes("第二阶段：一级技术特征构建") ? {features:[{text,hierarchyLevel:"L1",unitIds:["U1"]}]}
          : prompt.includes("质量核验智能体") ? {updates:[],additions:[],removals:[],addedRelations:[],issues:[]}
          : {features:[{id:"F1",keywords:["锂电池组","冷却液","循环泵"]}]};
        return Response.json({id:"chatcmpl-test",object:"chat.completion",created:1,model:"test",
          choices:[{index:0,message:{role:"assistant",content:JSON.stringify(data)},finish_reason:"stop"}]});
      }
      if(url.endsWith("/chat/completions")) return Response.json({id:"chatcmpl-test",object:"chat.completion",created:1,model:"test",
        choices:[{index:0,message:{role:"assistant",content:JSON.stringify({similarTerms:["冷却板","水冷板"]})},finish_reason:"stop"}]});
      if (!url.endsWith("/_search")) process.exit(4);
      if (q.query?.knn) require("node:fs").writeFileSync("knn","yes");
      const aggregations=q.aggs?.popular?{popular:{buckets:[]}}:Object.fromEntries(Object.keys(q.aggs||{}).map(k=>[k,{doc_count:8}]));
      return Response.json({hits:{total:{value:hits.length,relation:"eq"},hits:q.sort?hits:q.size===1?[hits[0]]:[]},aggregations});
    };
  `,
  );
  const result = spawnSync(
    process.execPath,
    [
      "--no-warnings",
      "--experimental-transform-types",
      "--require",
      "./mock.cjs",
      "association-pg-kit/tools/recommendation-eval/association.cjs",
      "--compare",
      "--allow-sample",
    ],
    {
      cwd: dir,
      encoding: "utf8",
      timeout: 30000,
      env: { PATH: process.env.PATH, NODE_ENV: "test", SystemRoot: process.env.SystemRoot || "" },
    },
  );
  assert.equal(result.status, 0, (result.stdout + result.stderr).slice(-1500));
  const output = path.join(dir, "output/recommendation-eval");
  assert.ok(fs.existsSync(path.join(output, "association/latest-live.html")));
  const exported = run(["--export-cases", "--limit", "1"]);
  assert.equal(exported.status, 0, exported.stdout + exported.stderr);
  const file = exported.stdout.trim().split("\n").at(-1).split("） ").at(-1);
  const labels = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(labels.cases.length, 1);
  labels.cases[0].expected.core = ["冷却液", "锂电池组", "循环泵", "人工标注专用词"];
  labels.cases[0].expected.features = [["冷却液", "循环泵"]];
  fs.writeFileSync(path.join(dir, "review.json"), JSON.stringify(labels));
  const flow = spawnSync(
    process.execPath,
    [
      "--no-warnings",
      "--experimental-transform-types",
      "--require",
      "./mock.cjs",
      "association-pg-kit/tools/recommendation-eval/association.cjs",
      "--pipeline",
      "--limit",
      "1",
      "--labels",
      "review.json",
    ],
    { cwd: dir, encoding: "utf8", timeout: 30000, env: { PATH: process.env.PATH, NODE_ENV: "test", FLOW: "1" } },
  );
  assert.equal(flow.status, 0, flow.stdout + flow.stderr);
  const reportDir = path.dirname(file);
  const report = JSON.parse(
    fs.readFileSync(
      path.join(
        reportDir,
        fs.readdirSync(reportDir).find((s) => /^pipeline-.*\.json$/.test(s)),
      ),
      "utf8",
    ),
  );
  assert.deepEqual(report.versions, ["A", "B", "C", "D", "E"]);
  assert.equal(report.selection.choices.length, 61);
  assert.equal(report.rows[0].after.marginal.length, 3);
  assert.equal(report.rows[0].raw.A.coverage.omission, 0);
  assert.equal(report.rows[0].scored[0][0][0].signals.semantic, 1);
  assert.equal(report.rows[0].after.metrics.precision20, null);
  assert.match(fs.readFileSync(path.join(output, "association/latest-pipeline.html"), "utf8"), /仅供分析/);
  assert.equal(
    (await db.query("SELECT count(*)::int n FROM recommendation.evaluation_results WHERE case_key='report'"))
      .rows[0].n,
    1,
  );
  assert.equal((await db.query("SELECT count(*)::int n FROM cnipa.patent")).rows[0].n, 612);
  assert.equal(await count(), previous + 1);
  assert.ok(fs.existsSync(path.join(dir, "knn")));
  const both = (args, env) =>
    spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "--experimental-transform-types",
        "--require",
        "./mock.cjs",
        "association-pg-kit/tools/recommendation-eval/association.cjs",
        ...args,
      ],
      { cwd: dir, encoding: "utf8", timeout: 30000, env: { PATH: process.env.PATH, NODE_ENV: "test", ...env } },
    );
  const warm = both(["--all", "--labels", "review.json"], { NO_MODEL: "1" });
  assert.equal(warm.status, 0, warm.stdout + warm.stderr);
  const html = fs.readFileSync(path.join(output, "association/latest-all.html"), "utf8");
  assert.equal(html.match(/<!doctype html>/gi).length, 1);
  for (const term of [
    "关键词扩展与 IPC 权重搜索",
    "IPC · 真实专利",
    "技术特征拆解",
    "实际检索表现",
    "逐词移除",
    "关键词 · 固定参考词",
  ])
    assert.ok(html.includes(term), term);
  const combined = JSON.parse(
    fs.readFileSync(
      path.join(
        reportDir,
        fs.readdirSync(reportDir).find((f) => /^all-[a-f0-9]+\.json$/.test(f)),
      ),
      "utf8",
    ),
  );
  assert.equal(combined.flow.runId, report.runId);
  assert.equal(combined.association.results.keywords.overall.n, 52);
  assert.deepEqual(
    combined.tuning.map((v) => v.kind),
    ["keywords", "ipc"],
  );
  assert.equal(combined.tuning[0].details.length, 52);
  assert.equal(combined.tuning[1].details.length, 1);
  assert.equal(combined.flowDone, 1);
  assert.equal(combined.status.code, 0);
  assert.equal(combined.overview.length, 11);
  assert.ok(!html.includes("private-provider-key"));
  if (process.env.TUNING_TEST_PREVIEW === "1") {
    const folder = path.join(root, "output/recommendation-windows");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(
      path.join(folder, "tuning-v4-preview.html"),
      html.replace("<title>", "<title>模拟数据 · ").replace("<h1>", "<h1>模拟数据 · ")
        .replace('<div class="panel" id="summary">', '<div class="panel" id="summary"><aside>仅供预览报告格式。专利、检索结果及模型响应均为测试数据，分数不代表真实表现。</aside>'),
    );
  }
  assert.equal(await count(), previous + 1);
  const dry = both(["--all-local", "--limit", "1"], { NO_MODEL: "1" });
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.match(fs.readFileSync(path.join(output, "association/latest-all-local.html"), "utf8"), /本地联调/);
  assert.equal(fs.readFileSync(path.join(output, "association/latest-all.html"), "utf8"), html);
  const cold = both(["--all", "--per-class", "1", "--limit", "1"], { FLOW: "1" });
  assert.equal(cold.status, 0, cold.stdout + cold.stderr);
  assert.match(fs.readFileSync(path.join(output, "association/latest-all.html"), "utf8"), /每个题组最多 1 题/);
  assert.ok(!fs.existsSync(path.join(output, "active.json")));
  assert.ok(!fs.existsSync(path.join(output, "previous.json")));
  assert.ok(!fs.existsSync(path.join(output, "latest.json")));
  assert.equal(fs.readFileSync(path.join(dir, ".env"), "utf8"), config);
});

test("离线词频每批五项且只补失败批，在线超时不变，正式对比拒绝无向量静默回退", async (t) => {
  require("../helpers/register.cjs");
  const {
    wordCounts,
    similarPatents,
  } = require("../../src/modules/patent-search/server/search/recommendation-corpus.ts");
  const original = process.env.OPENSEARCH_URL;
  process.env.OPENSEARCH_URL = "http://test.invalid";
  t.after(() => {
    if (original === undefined) delete process.env.OPENSEARCH_URL;
    else process.env.OPENSEARCH_URL = original;
  });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    if (requests.length === 2) return Response.json({ timed_out: true });
    const aggregations = Object.fromEntries(Object.keys(body.aggs || {}).map((k) => [k, { doc_count: 1 }]));
    return Response.json({ hits: { total: { value: 1000, relation: "eq" }, hits: [] }, aggregations });
  });
  const words = Array.from({ length: 11 }, (_, i) => "模具" + i);
  const counts = await wordCounts(words, ["注塑"], [], undefined, undefined, true);
  assert.equal(counts.size, 11);
  assert.equal(requests.length, 4);
  assert.deepEqual(requests[1], requests[2]);
  assert.ok(requests.every((r) => r.timeout === "12s" && Object.keys(r.aggs).length <= 25));
  await wordCounts(words, ["注塑"], []);
  assert.equal(requests.at(-1).timeout, "2s");
  assert.equal(
    await similarPatents(["注塑"], "", undefined, undefined, true, Promise.resolve([]), true),
    undefined,
  );
});
