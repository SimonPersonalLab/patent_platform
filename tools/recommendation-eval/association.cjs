const path = require("node:path");
const { parseArgs } = require("node:util");
const { loadEnvironment, installResolution } = require("../portable-runtime/vectorize-ipc.cjs");
const { openStore, build, snapshot, sourceColumns, sourceRevision } = require("./association-store.cjs");
const { questionSets, labels } = require("./association-compare.cjs");
const { hash } = require("./samples.cjs");
const { atomic } = require("./report.cjs");
const root = path.resolve("output/recommendation-eval/association");
const server = "../../src/modules/patent-search/server/";
function options(args) {
  const { values: o } = parseArgs({
    args,
    options: {
      "per-class": { type: "string", default: "3" },
      seed: { type: "string", default: "20261222" },
      "allow-sample": { type: "boolean" },
      "without-claims": { type: "boolean" },
      lookup: { type: "string" },
      check: { type: "boolean" },
      offline: { type: "boolean" },
      compare: { type: "boolean" },
      all: { type: "boolean" },
      "all-local": { type: "boolean" },
      "open-report": { type: "boolean" },
      pipeline: { type: "boolean" },
      "pipeline-local": { type: "boolean" },
      "export-cases": { type: "boolean" },
      "include-claim": { type: "boolean" },
      labels: { type: "string" },
      limit: { type: "string" },
      interactive: { type: "boolean" },
    },
  });
  const perClass = Number(o["per-class"]);
  const pipeline = o.pipeline || o["pipeline-local"] || o.all || o["all-local"];
  const limit = o.limit === undefined ? undefined : Number(o.limit);
  if (
    !Number.isSafeInteger(perClass) ||
    perClass < 1 ||
    !/^\d{1,12}$/.test(o.seed) ||
    (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) ||
    ((o["include-claim"] || o.limit !== undefined) && !pipeline && !o["export-cases"]) ||
    (o["include-claim"] && o["without-claims"]) ||
    (o.labels !== undefined && (!pipeline || !o.labels.trim())) ||
    [
      o.all,
      o["all-local"],
      o.compare,
      o.offline,
      o.interactive,
      o.lookup,
      o.check,
      o.pipeline,
      o["pipeline-local"],
      o["export-cases"],
    ].filter(Boolean).length > 1
  )
    throw Error("请检查每类题量、种子和评测模式。");
  return {
    perClass,
    limit,
    labels: o.labels,
    includeClaim: o["include-claim"],
    check: o.check,
    lookup: o.lookup,
    seed: o.seed,
    allowSample: o["allow-sample"],
    claims: !o["without-claims"],
    openReport: o["open-report"],
    mode: o.all
      ? "all"
      : o["all-local"]
        ? "all-local"
        : o.pipeline
          ? "pipeline"
          : o["pipeline-local"]
            ? "pipeline-local"
            : o["export-cases"]
              ? "export"
              : o.compare
                ? "live"
                : o.offline
                  ? "offline"
                  : o.interactive
                    ? "interactive"
                    : "build",
  };
}
async function preflight(config, request) {
  if (!config.vectorEnabled) throw Error("请先启用专利语义索引。");
  const mapping = await request(config.semanticIndex + "/_mapping");
  const fields = Object.values(mapping).map((i) => i.mappings?.properties?.[config.vectorField]);
  if (!fields.length || fields.some((f) => f?.type !== "knn_vector" || f.dimension !== 4096))
    throw Error("专利向量字段缺失或不是 4096 维，请先核对向量索引。");
  const { count } = await request(config.semanticIndex + "/_count", {
    query: {
      bool: {
        filter: [
          { term: { embedding_model_version: config.embeddingVersion } },
          { exists: { field: config.vectorField } },
        ],
      },
    },
  });
  if (!count) throw Error("未找到与当前模型版本一致的专利向量。");
  return {
    index: config.semanticIndex,
    model: config.embeddingModel,
    version: config.embeddingVersion,
    count,
    revision: (await snapshot(request, config.semanticIndex)).version,
  };
}
async function evaluator(mode, config, request) {
  const { readWeights } = await import(server + "recommendation-weights.ts");
  const base = readWeights();
  const offline = mode === "offline";
  let collect, semantic, version, capture, defaults;
  if (offline) {
    // Only the child process. No language or embedding requests in this mode.
    process.env.PATENT_EMBEDDING_MODEL = "your-offline";
    process.env.PATENT_VECTOR_SEARCH_ENABLED = "false";
    const { rankIpc, terms } = await import(server + "ipc/rank.ts");
    const { similarPatents } = await import(server + "search/recommendation-corpus.ts");
    const { rankExpansions } = await import(server + "services/keyword-recommendation/evidence.ts");
    collect = async (kind, { input: { keywords, featureText }, exclude }) => {
      const signal = AbortSignal.timeout(60000);
      if (kind === "keywords") {
        const rows = await rankExpansions(keywords, featureText, [], signal, { exclude, capture() {} });
        if (rows.some((row) => !row.evidence.counts)) throw { reason: "全库词频不可用" };
        return rows.map((r) => r.term);
      }
      const nearby = await similarPatents(keywords, featureText, signal, exclude, true);
      if (!nearby) throw { reason: "相似专利统计不可用" };
      return rankIpc(catalog, {
        words: keywords,
        tokens: terms(keywords.join(" ")),
        background: terms(featureText),
        contextText: featureText,
        nearby,
      }).items.map((x) => x.entry.code);
    };
  } else {
    semantic = await preflight(config, request);
    const engine = await require("./runtime.cjs").runtime();
    await engine.check({ checkOnly: false, needsKeywords: true });
    version = engine.fingerprint;
    defaults = engine.defaultWeights;
    capture = (kind, row) => engine.collect(kind, row, { requireSemantic: true });
    collect = async (kind, row) => {
      const data = await engine.collect(kind, row, { requireSemantic: true });
      return data.replay(base[kind]);
    };
  }
  const { readIpcCatalog } = await import(server + "ipc/ipc-redis.ts");
  const catalog = await readIpcCatalog(),
    codes = new Set(catalog.map((r) => r.code));
  const { isKeywordExpansionCandidate } =
    await import("../../src/modules/report/server/services/feature-query-preparation/keyword-policy.ts");
  const { isNonEntityKeyword } = await import(server + "../domain/keyword-policy.ts");
  return {
    collect,
    capture,
    defaults,
    semantic,
    base,
    classes: [...new Set(catalog.map((r) => r.code.slice(0, 3)).filter((k) => /^[A-H]\d\d$/.test(k)))].sort(),
    key: hash(JSON.stringify([mode, version, base, semantic, process.env.IPC_DICTIONARY_VERSION, catalog.length])),
    allow: (kind, term, core) =>
      kind === "ipc"
        ? codes.has(term)
        : !isNonEntityKeyword(term) && core.every((k) => isKeywordExpansionCandidate(k, term)),
  };
}
async function main(args) {
  const opt = options(args);
  loadEnvironment(process.cwd());
  installResolution(process.cwd());
  if (!process.env.CNIPA_PG_DB || !process.env.CNIPA_PG_USER)
    throw Error("请核对项目中的 CNIPA_PG_DB 和 CNIPA_PG_USER。");
  const { getPatentPool } = await import("../../src/infrastructure/database/patent-store.ts");
  const db = await getPatentPool().connect();
  try {
    const columns = await sourceColumns(db, opt.claims);
    console.log("正在核对 PostgreSQL 专利表和分类表的版本及总量。");
    const revision = await sourceRevision(db);
    const sample = revision.count <= 150 || /(^|[_.-])(sample|demo|test)([_.-]|$)/i.test(process.env.CNIPA_PG_DB);
    const { seed, perClass } = opt;
    const identity = hash(JSON.stringify(["pg-association-v2", revision, columns, seed, perClass]));
    const index = "PostgreSQL · cnipa.patent + cnipa.patent_ipc";
    console.log(index, revision.count + " 篇", sample ? "（样本库）" : "");
    if (columns.claims === "NULL::text") console.warn("未读取权利要求。本轮使用标题和摘要。");
    if (opt.check) {
      const {
        rows: [info],
      } = await db.query(`SELECT to_regnamespace('recommendation') IS NOT NULL AS installed,
        CASE WHEN to_regnamespace('recommendation') IS NULL THEN has_database_privilege(current_database(),'CREATE')
          ELSE has_schema_privilege('recommendation','CREATE') END AS can_create`);
      console.log(
        "只读检查完成。recommendation 模式",
        info.installed ? "已存在" : "待初始化",
        "，当前账号有创建权限",
        info.can_create ? "是" : "否",
      );
      return 0;
    }
    if (sample && !opt.allowSample) throw Error("请确认全量专利数据库。仅样本联调可加 --allow-sample。");
    const store = await openStore(db, identity);
    const folder = path.join(root, store.id);
    console.log("知识库版本", store.id, "。仅在 PostgreSQL 的 recommendation 模式写入。");
    const built = await build({
      db,
      columns,
      revision,
      store,
      identity,
      seed,
      perClass,
      progress: (s) =>
        console.log(
          `建库 ${s.scanned}/${s.total} · ${((100 * s.scanned) / s.total).toFixed(2)}% · 含权利要求 ${s.claims}`,
        ),
    });
    console.log("正在按大类固定测试题并统计词频。首次执行可能需要较长时间。");
    const bank = await store.freeze(built);
    const state = await store.state();
    const sets = questionSets(bank);
    await store.putCase("sets:" + hash(JSON.stringify(sets)), sets);
    console.log(
      `已扫描 ${state.scanned} 篇，${bank.groups.length} 个大类，留出 ${bank.rows.length} 道专利题，另有 ${sets.keywords.length} 道固定关键词题。`,
    );
    console.log(
      `权利要求 ${state.claims} 篇，有同族号 ${state.family} 篇。题库、断点和关联统计保存在 PostgreSQL。`,
    );
    if (opt.lookup) {
      const query = opt.lookup.normalize("NFKC").toUpperCase().replace(/\s+/gu, "");
      const lookup = store.lookup(false);
      if (/^[A-H]\d{2}[A-Z](?:\d{1,4}\/\d{2,6})?$/.test(query))
        console.table(await lookup("#" + query, "keywords"));
      else {
        console.table(await lookup(query, "ipc"));
        console.table(await lookup(query, "keywords"));
      }
      return 0;
    }
    if (opt.mode === "build") return 0;
    if (!bank.rows.length) throw Error("没有可用于独立测试的题目。");
    let mode = opt.mode;
    if (mode === "interactive") {
      console.log("输入 ALL 一次完成 RUN、关键词与 IPC 权重搜索和 FLOW，生成完整报告。输入 DRYALL 本地联调。");
      console.log(
        "输入 RUN 进行 4096 维对比。题目标题、核心词、固定语境及候选词会发送给已配置的模型服务，可能计费。",
      );
      console.log(
        "输入 FLOW 运行特征拆解、核心词调优和检索验证。五种策略会将留出题标题、摘要、特征、原文词对和候选词发送给模型服务，可能产生较多费用。",
      );
      console.log("输入 DRY 本地联调三个模块，不调用模型。输入 EXPORT 导出人工标注模板。");
      const rl = require("node:readline/promises").createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      try {
        mode = (await rl.question("输入 LOCAL 仅用本地词典和语料对比，直接回车仅保留知识库。 "))
          .trim()
          .toUpperCase();
      } finally {
        rl.close();
      }
      mode =
        new Map([
          ["ALL", "all"],
          ["DRYALL", "all-local"],
          ["RUN", "live"],
          ["LOCAL", "offline"],
          ["FLOW", "pipeline"],
          ["DRY", "pipeline-local"],
          ["EXPORT", "export"],
        ]).get(mode) || "build";
    }
    if (mode === "build") return 0;
    const ctx = { ...opt, mode, db, store, folder, root, bank, columns, revision };
    if (mode === "export") return await require("./pipeline.cjs").exportCases(ctx);
    const { getPatentSearchConfig } = await import(server + "search/config.ts");
    const { createSearchRequest } = await import(server + "search/client.ts");
    const config = getPatentSearchConfig();
    if (!config) throw Error("PostgreSQL 知识库已保存。运行对比还需配置 OpenSearch。");
    const request = createSearchRequest({ ...config, timeoutMs: 90000 });
    const rev = await snapshot(request, config.textIndex);
    const indexSample = rev.count <= 150 || /(^|[_.-])(sample|demo|test)([_.-]|$)/i.test(config.textIndex);
    if (indexSample && !opt.allowSample)
      throw Error("知识库已保存，评测索引指向样本库，请核对 OPENSEARCH_TEXT_INDEX。");
    if (rev.count !== revision.count) console.warn("文本索引与 PostgreSQL 文献数不同，本轮仅供排查。");
    const combined = mode === "all" || mode === "all-local";
    const ctxRun = { ...ctx, config, request, rev, sample: sample || indexSample, combined, sets, index, state };
    const finish = (code) => {
      if ((opt.mode === "interactive" || opt.openReport) && process.platform === "win32")
        require("node:child_process").spawnSync("cmd.exe", [
          "/d",
          "/c",
          "start",
          "",
          "output\\recommendation-eval\\association\\latest-" + mode + ".html",
        ]);
      return code;
    };
    if (mode === "pipeline" || mode === "pipeline-local")
      return finish(await require("./pipeline.cjs").run(ctxRun));
    if (combined) {
      ctxRun.mode = mode === "all" ? "live" : "offline";
      console.log(
        mode === "all"
          ? "开始一键调优。留出题标题、摘要、特征、词对、固定题语境和候选词将发送给已配置模型，可能计费。"
          : "开始本地联合联调，不调用模型。",
      );
    } else
      console.log(
        mode === "live"
          ? "开始 4096 维对比，可能产生模型费用。"
          : "本地对比，关闭模型和向量，不代表 4096 维效果。",
      );
    const { runComparison, runAll, stale } = require("./all.cjs");
    const engine = await evaluator(ctxRun.mode, config, request);
    if (combined) return finish(await runAll(ctxRun, engine));
    const { report } = await runComparison(ctxRun, engine);
    report.stale = await stale(ctxRun, engine.semantic);
    if (report.stale) console.warn("评测期间源表或索引已更新，报告标记为无效。");
    await store.results(report.runId).put("report", report);
    const file = path.join(folder, mode + "-" + report.runId.slice(0, 12));
    const html = require("./association-report.cjs").render(report);
    atomic(file + ".json", JSON.stringify(report, null, 2));
    atomic(file + ".html", html);
    atomic(path.join(root, "latest-" + mode + ".html"), html);
    for (const [kind, r] of Object.entries(report.results)) console.log(labels[kind], r.overall);
    console.log("已保存同题对比，不改变线上排序或权重。", file + ".html");
    return finish(
      report.stale ||
        rev.count !== revision.count ||
        Object.values(report.results).some((r) => r.overall.n !== r.overall.total)
        ? 2
        : 0,
    );
  } finally {
    db.release(true);
  }
}
module.exports = { main, options, preflight };
if (require.main === module)
  main(process.argv.slice(2)).then(
    (n) => process.exit(n),
    (e) => {
      const reason =
        {
          42501: "PostgreSQL 权限不足，请按使用说明核对 cnipa 读取和 recommendation 建表、读写权限。",
          "28P01": "PostgreSQL 登录失败，请核对 CNIPA_PG 配置。",
          "3D000": "专利数据库不存在，请核对 CNIPA_PG_DB。",
          53100: "数据库磁盘空间不足，扩容后可继续。",
          57014: "数据库查询已超时或被取消。请核对 statement_timeout。",
        }[e.code] ||
        e.diagnosticCode ||
        e.errorType ||
        e.code ||
        (/^[\u4e00-\u9fff]/.test(e.message) ? e.message : e.name);
      console.error("流程未完成，可重新运行继续。", reason);
      process.exit(1);
    },
  );
