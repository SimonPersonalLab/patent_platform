const path = require("node:path");
const { hash } = require("./samples.cjs");
const { variants, optimize } = require("./optimize.cjs");
const { atomic } = require("./report.cjs");
const { compare, labels } = require("./association-compare.cjs");
const { sourceRevision, snapshot } = require("./association-store.cjs");
const pipeline = require("./pipeline.cjs");
const kinds = ["keywords", "ipc"];

// Replay the same candidates that supplied the RUN baseline. No labels enter model calls.
// Only the top five for each weight vector are retained, never credentials or embeddings.
function rankings(engine, required) {
  const grids = new Map(
    kinds.map((kind) => {
      const choices = variants(engine.base[kind], engine.defaults[kind]);
      return [
        kind,
        {
          choices,
          version: hash(JSON.stringify(choices)),
          records: new Map(),
          indexes: new Map(choices.map((w, i) => [JSON.stringify(w), i])),
        },
      ];
    }),
  );
  return {
    required,
    compatible(kind, grid) {
      const spec = grids.get(kind);
      return grid?.version === spec.version && grid.top?.length === spec.choices.length;
    },
    async collect(kind, query) {
      const start = Date.now();
      const { replay, sample } = await engine.capture(kind, query);
      const { choices, version } = grids.get(kind);
      const baseline = replay(choices[0]);
      const top = choices.map((w, i) => (i === 0 ? baseline : replay(w)).slice(0, 5));
      return { baseline, grid: { version, top, sample, ms: Date.now() - start } };
    },
    remember(kind, id, grid) {
      if (required) grids.get(kind).records.set(id, grid);
    },
    async tune(sets, seed) {
      const results = [];
      for (const kind of kinds) {
        const { records, indexes } = grids.get(kind);
        const rows = sets[kind];
        const base = engine.base[kind];
        if (rows.some((row) => !records.has(row.id))) {
          results.push({ kind, size: rows.length, approved: false, reasons: ["采集未完成，续跑后再选参"] });
          continue;
        }
        const result = await optimize({
          kind,
          rows,
          seed,
          base,
          defaults: engine.defaults[kind],
          collect: async (_, row) => {
            const item = records.get(row.id);
            return { sample: item.sample, replay: (w) => item.top[indexes.get(JSON.stringify(w))] };
          },
        });
        const times = [...records.values()].map((r) => r.ms).sort((a, b) => a - b);
        result.p95Ms = times[Math.ceil(times.length * 0.95) - 1] ?? null;
        results.push(result);
      }
      return results;
    },
  };
}

function limitSets(sets, limit) {
  return !limit ? sets : Object.fromEntries(Object.entries(sets).map(([k, rows]) => [k, rows.slice(0, limit)]));
}

async function runComparison(ctx, engine) {
  const { store, mode, sets, rev, combined, seed, index, state, bank, config, sample } = ctx;
  // The full bank identifies the cache. A small trial and a later full run reuse completed questions.
  const cacheId = hash(JSON.stringify(["pg-paired-2", store.id, rev, engine.key, sets]));
  const cache = store.results(cacheId);
  const ranking = engine.capture ? rankings(engine, combined) : undefined;
  const selected = limitSets(sets, ctx.limit);
  let failures = 0,
    halted = false;
  const results = await compare({
    sets: selected,
    collect: engine.collect,
    links: store.lookup(true),
    allow: engine.allow,
    cache,
    ranking,
    progress: (kind, n, total, reason) => {
      console.log(labels[kind], n + "/" + total, reason || "");
      failures = reason ? failures + 1 : 0;
      if (mode === "live" && failures >= 4) {
        if (!combined) throw Error("连续四道题失败，已暂停模型请求。请检查服务后重新运行，成功题已保留。");
        halted = true;
        console.warn("连续四题失败，已暂停后续模型调用，成功题已保留。");
        return false;
      }
    },
  });
  const report = {
    mode,
    sample,
    buildId: store.id,
    runId: cacheId,
    textIndex: config.textIndex,
    textCount: rev.count,
    index,
    state,
    held: bank.held,
    groups: bank.groups,
    classes: engine.classes,
    semantic: engine.semantic,
    weights: engine.base,
    results,
  };
  let tuning = [];
  if (combined && ranking) {
    console.log("第 2 步，共 3 步。使用刚才的候选回放关键词扩展与 IPC 权重。");
    tuning = await ranking.tune(selected, seed);
  }
  return { report, tuning, halted };
}

async function stale(ctx, semantic, flow) {
  return (
    (flow
      ? flow.stale
      : (await sourceRevision(ctx.db)).version !== ctx.revision.version ||
        (await snapshot(ctx.request, ctx.config.textIndex)).version !== ctx.rev.version) ||
    !!(semantic && (await snapshot(ctx.request, ctx.config.semanticIndex)).version !== semantic.revision)
  );
}

function finalize({ report, tuning, halted }, flow, changed) {
  const incomplete =
    halted ||
    !flow ||
    flow.rows.some((r) => r.error) ||
    Object.values(report.results).some((r) => r.overall.n !== r.overall.total);
  const mismatch =
    report.textCount !== report.state.total || !!(report.semantic && report.semantic.count !== report.state.total);
  const invalid = changed || mismatch;
  const issues = [];
  if (changed) issues.push("评测期间专利库、分类数据或索引版本变化，请在数据稳定后重跑");
  if (mismatch) issues.push("专利库、文本索引或同版本向量记录数不一致，请核查数据覆盖");
  if (incomplete) issues.push("部分题目未完成，请检查服务后使用相同参数续跑");
  if (report.sample) issues.push("样本库结果仅供联调");
  if (report.mode === "offline") issues.push("本地联调未调用文字与向量模型，未搜索推荐权重");
  report.stale = changed;
  if (issues.length) {
    for (const item of tuning) {
      item.approved = false;
      item.reasons = [...new Set([...issues, ...item.reasons])];
    }
    if (flow) flow.reasons = [...new Set([...issues, ...flow.reasons])];
  }
  return { incomplete, invalid, issues, code: incomplete || invalid ? 2 : 0 };
}

async function runAll(ctx, engine) {
  const local = ctx.mode === "offline";
  const fileMode = local ? "all-local" : "all";
  const flowCtx = { ...ctx, mode: local ? "pipeline-local" : "pipeline" };
  // Validate any supplied annotations and the FLOW configuration before the first billable request.
  const prepared = await pipeline.prepare(flowCtx);
  console.log("第 1 步，共 3 步。对比技术关联知识库、IPC 分类与关键词扩展。");
  const comparison = await runComparison(ctx, engine);
  let flow = null;
  if (!comparison.halted) {
    console.log("第 3 步，共 3 步。技术特征拆解、核心词权重和检索验证。");
    flow = await pipeline.run(flowCtx, prepared);
  }
  const { report: association, tuning } = comparison;
  const changed = await stale(ctx, association.semantic, flow);
  const status = finalize(comparison, flow, changed);
  const runId = hash(JSON.stringify(["all-v1", association.runId, prepared.runId, ctx.limit, ctx.seed]));
  const { overview, render } = require("./all-report.cjs");
  const summary = {
    runId,
    buildId: ctx.store.id,
    seed: ctx.seed,
    limit: ctx.limit,
    mode: fileMode,
    overview: overview({ association, tuning, flow }),
    finishedAt: new Date().toISOString(),
    status,
    associationId: association.runId,
    flowId: prepared.runId,
    flowTotal: prepared.cases.length,
    flowDone: flow?.rows.filter((r) => r.after).length || 0,
  };
  const report = { ...summary, association, tuning, flow };
  const file = path.join(ctx.folder, fileMode + "-" + runId.slice(0, 12));
  const html = render(report);
  atomic(file + ".json", JSON.stringify(report, null, 2));
  atomic(file + ".html", html);
  atomic(path.join(ctx.root, "latest-" + fileMode + ".html"), html);
  await ctx.store
    .results(runId)
    .put("all-report", {
      ...summary,
      association: Object.fromEntries(Object.entries(association.results).map(([k, r]) => [k, r.overall])),
      tuning: tuning.map(({ details, ...rest }) => rest),
      flow: flow?.summary,
    });
  console.log(
    status.code ? "本轮存在缺项或数据变化，详情见报告。" : "一键评测完成，未更改平台参数。",
    file + ".html",
  );
  return status.code;
}
module.exports = { rankings, runComparison, runAll, limitSets, finalize, stale };
