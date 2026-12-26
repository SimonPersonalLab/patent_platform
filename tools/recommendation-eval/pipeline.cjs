const path = require("node:path");
const fs = require("node:fs");
const { hash } = require("./samples.cjs");
const { atomic } = require("./report.cjs");
const { questions, annotations, checkReferences, template, services } = require("./pipeline-data.cjs");
const { models } = require("./pipeline-model.cjs");
const {
  coverage,
  rawGroups,
  trial,
  scoreFeatures,
  rank,
  splitRows,
  selectPrompt,
  fit,
  assessment,
} = require("./pipeline-score.cjs");
const { snapshot, sourceRevision } = require("./association-store.cjs");
const { render, summarize } = require("./pipeline-report.cjs");

async function exportCases(ctx) {
  const cases = await questions(ctx);
  if (!cases.length) throw Error("没有可导出的留出题。");
  const file = path.join(ctx.folder, "annotations-" + (ctx.includeClaim ? "claim-" : "") + cases.length + ".json");
  fs.mkdirSync(ctx.folder, { recursive: true });
  // Never overwrite an engineer's work if they edited the exported template in place.
  if (!fs.existsSync(file))
    fs.writeFileSync(file, JSON.stringify(template(ctx.store.id, cases), null, 2), { flag: "wx" });
  console.log("标注模板路径（已存在时保留原文件）", file);
  return 0;
}

async function evaluate({ cases, seed, engine, cache, local, progress = () => {} }) {
  const rows = splitRows(cases, seed);
  let halted = false;
  async function cached(key, task) {
    const item = await cache.get(key);
    if (item) return item.value;
    const value = await task();
    await cache.put(key, { value });
    return value;
  }
  async function phase(label, work) {
    let consecutive = 0;
    for (const [i, row] of rows.entries()) {
      if (row.error) continue;
      if (halted) {
        row.error = "连续失败，等待续跑";
        continue;
      }
      let stage = label;
      try {
        await work(row, (step) => {
          stage = step;
        });
        consecutive = 0;
      } catch (e) {
        // Never persist provider messages, request bodies, credentials or connection strings.
        const message = e?.name + " " + e?.message;
        const category =
          e?.status === 429 || /429|rate.limit/i.test(message)
            ? "限流"
            : /4096/.test(message)
              ? "向量维度不匹配"
              : /timeout|timed.?out/i.test(message)
                ? "超时"
                : /401|403/.test(message)
                  ? "鉴权失败"
                  : /质量复核/.test(message)
                    ? "质量复核未完成"
                    : "未完成";
        row.error = stage + " · " + category;
        if (++consecutive >= 4) halted = true;
      } finally {
        engine.clear?.();
      }
      progress(label, i + 1, rows.length, row.error);
    }
  }

  await phase("拆解与基准检索", async (row, stage) => {
    const raw = {};
    for (const version of engine.versions) {
      stage("特征或核心词 " + version);
      const key = "features:" + row.id + ":" + version;
      const item = await cached(key, async () => {
        const hints = version === "E" ? await engine.hints(row.material) : [];
        const features = await engine.plan(row.material, version, hints);
        if (!features.length) throw Error("没有可用技术特征");
        return { features, hints };
      });
      stage("基准检索 " + version);
      raw[version] = {
        ...item,
        coverage: coverage(item.features, row.expected?.features),
        ...(await trial(row, rawGroups(item.features), engine.search)),
      };
    }
    row.raw = raw;
  });

  const prompt = selectPrompt(rows, engine.versions);
  await phase("候选词统计与评分", async (row) => {
    row.scored = await cached("signals:" + row.id + ":" + prompt.chosen, () =>
      scoreFeatures(row, row.raw[prompt.chosen].features, engine),
    );
  });
  const selection = fit(rows, prompt, local);
  await phase("检索与逐词移除", async (row) => {
    row.equal = await trial(row, rank(row.scored, selection.base), engine.search);
    row.after = await trial(row, rank(row.scored, selection.candidate), engine.search, true);
  });
  return { rows, selection, halted };
}

async function prepare(ctx) {
  const { store, config, seed, mode, rev, db, labels } = ctx;
  const local = mode === "pipeline-local";
  const cases = annotations(labels, store.id, await questions(ctx));
  if (!cases.length) throw Error("没有可评测的题目。");
  await checkReferences(db, store.id, cases);
  const model = await models(config, local);
  const policy = [
    "pipeline-data.cjs",
    "pipeline-model.cjs",
    "pipeline-score.cjs",
    "pipeline.cjs",
    "../../src/modules/report/server/feature-search-plan.ts",
    "../../src/modules/report/server/services/disclosure-feature-extraction/technical-units.ts",
    "../../src/modules/report/server/services/disclosure-feature-extraction/extraction-policy.ts",
    "../../src/modules/report/server/services/disclosure-feature-extraction/service.ts",
    "../../src/modules/report/server/services/feature-query-preparation/keyword-policy.ts",
  ].map((p) =>
    p === "pipeline.cjs"
      ? // Preserve the V3 checkpoint namespace across orchestration-only changes.
        // Update this version if the extraction or signal cache format changes.
        "642024ffca26a3526025a4324d8419ebfb900cd0d7f4b4d713da7fe2174b100c"
      : hash(fs.readFileSync(path.join(__dirname, p))),
  );
  // Labels affect scoring, never the model, vector generation or OpenSearch queries.
  const basis = hash(JSON.stringify([mode, policy, store.id, rev, model.key, ctx.includeClaim || false]));
  const runId = hash(JSON.stringify([basis, seed, cases.map((r) => [r.id, r.key, r.group, r.expected])]));
  const cache = store.results(basis);
  const engine = { ...model, ...services({ ...ctx, cache }), population: rev.count };
  return { cases, model, local, runId, cache, engine };
}

async function run(ctx, prepared) {
  const { store, config, seed, mode, rev, revision, request, db, folder, root, sample } = ctx;
  const { cases, model, local, runId, cache, engine } = prepared || (await prepare(ctx));
  console.log(
    "评测",
    cases.length,
    "题，版本",
    model.versions.join("、"),
    local ? "本地联调，不调用模型。" : "标题、摘要、特征及候选词将交给已配置的模型服务，可能计费。",
  );
  if (ctx.includeClaim) console.log("包含可用权利要求的开头片段。");
  const data = await evaluate({
    cases,
    seed,
    engine,
    cache,
    local,
    progress: (stage, n, total, error) => console.log(stage, n + "/" + total, error || ""),
  });
  const stale =
    (await sourceRevision(db)).version !== revision.version ||
    (await snapshot(request, config.textIndex)).version !== rev.version;
  const mismatch = rev.count !== revision.count;
  const status = { sample, stale, local, mismatch };
  const report = {
    ...status,
    buildId: store.id,
    runId,
    seed,
    versions: model.versions,
    model: model.model,
    embedding: local ? undefined : config.embeddingModel,
    textIndex: config.textIndex,
    population: rev.count,
    ...data,
    reasons: assessment(data.rows, data.selection, status),
    summary: summarize(data.rows, model.versions),
  };
  // Store a compact summary. The per-question data already resides in the checkpoint table.
  const { rows, ...summary } = report;
  await store.results(runId).put("pipeline-report", {
    ...summary,
    failures: rows.filter((r) => r.error).map((r) => ({ id: r.id, error: r.error })),
  });
  if (data.halted) console.warn("连续四题失败，已停止请求。请检查服务，重新运行可继续。");
  if (ctx.combined) return report;
  const file = path.join(folder, mode + "-" + runId.slice(0, 12));
  const html = render(report);
  atomic(file + ".json", JSON.stringify(report, null, 2));
  atomic(file + ".html", html);
  atomic(path.join(root, "latest-" + mode + ".html"), html);
  console.log("评测报告", file + ".html", "。仅供复核，未写入平台参数。");
  return stale || mismatch || rows.some((r) => r.error) ? 2 : 0;
}
module.exports = { exportCases, evaluate, prepare, run };
