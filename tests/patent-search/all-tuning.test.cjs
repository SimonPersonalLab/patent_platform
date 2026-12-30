const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { options } = require("../../tools/recommendation-eval/association.cjs");
const { runComparison, finalize, limitSets, stale } = require("../../tools/recommendation-eval/all.cjs");
const { questionSets } = require("../../tools/recommendation-eval/association-compare.cjs");
const { render, overview } = require("../../tools/recommendation-eval/all-report.cjs");

test("一键入口直接启动，两种联合模式互斥且拒绝应用或回滚", () => {
  const cmd = fs.readFileSync(path.resolve(__dirname, "../../tune-all.cmd"), "utf8");
  assert.match(cmd, /call compare-associations.cmd --all --open-report/);
  assert.doesNotMatch(cmd, /--apply|--rollback|--interactive/);
  assert.equal(options(["--all", "--labels", "review.json", "--include-claim"]).mode, "all");
  assert.equal(options(["--all-local", "--limit", "1"]).mode, "all-local");
  for (const option of [
    "--all-local",
    "--compare",
    "--offline",
    "--pipeline",
    "--pipeline-local",
    "--export-cases",
    "--check",
    "--interactive",
    "--apply",
    "--rollback",
  ])
    assert.throws(() => options(["--all", option]));
});

function setup() {
  const rows = Array.from({ length: 6 }, (_, i) => ({
    cls: "H01",
    id: "id" + i,
    input: { keywords: ["主题" + i], featureText: "材料" + i },
    exclude: { patentId: "id" + i },
    codes: ["H01M10/613"],
    gold: ["材料"],
  }));
  const bank = { rows, groups: [{ cls: "H01" }], held: 6 };
  const storeData = new Map();
  const ctx = {
    mode: "live",
    combined: true,
    bank,
    sets: questionSets(bank),
    seed: 11,
    limit: 6,
    config: { textIndex: "text" },
    rev: { count: 1000, version: "stable" },
    state: { scanned: 1000, total: 1000, claims: 55, family: 200 },
    index: "PostgreSQL",
    store: {
      id: "version",
      lookup: () => async () => [],
      results: (id) => ({
        get: (k) => storeData.get(id + k),
        put: (k, v) => storeData.set(id + k, structuredClone(v)),
      }),
    },
  };
  const weights = { keywords: { semantic: 0.5, domain: 0.5 }, ipc: { domain: 0.5, core: 0.5 } };
  const calls = [];
  const engine = {
    base: weights,
    defaults: weights,
    key: "engine",
    classes: ["H01"],
    allow: () => true,
    semantic: { count: 1000, revision: "vec" },
    collect: async (kind, row) => {
      calls.push(row.id);
      return ["固定"];
    },
    capture: async (kind, row) => {
      calls.push(row.id);
      assert.ok(!("answers" in row));
      return { sample: 3, replay: () => (kind === "ipc" ? ["H01M10/613"] : ["候选词"]) };
    },
  };
  return { ctx, engine, calls, storeData };
}

test("缩小题量不更改整库缓存，推荐和调权复用同一组候选，旧前五只补采缺少回放的题", async (t) => {
  t.mock.method(console, "log", () => {});
  const { ctx, engine, calls, storeData } = setup();
  ctx.limit = 1;
  assert.equal(limitSets(ctx.sets, 1).keywords.length, 1);
  assert.equal(ctx.sets.keywords.length, 52);
  const small = await runComparison(ctx, engine);
  assert.equal(calls.length, 4);
  const key = small.report.runId + "ipc:id0";
  delete storeData.get(key).grid;
  calls.length = 0;
  await runComparison(ctx, engine);
  assert.deepEqual(calls, ["id0"]);
  calls.length = 0;
  ctx.limit = 6;
  const large = await runComparison(ctx, engine);
  assert.equal(large.report.runId, small.report.runId);
  assert.equal(calls.length, 20);
  assert.equal(large.tuning[1].details.length, 6);
  assert.equal(large.tuning[1].details[0].before[0], "H01M10/613");
  assert.equal(large.report.results.ipc.overall.n, 6);
  assert.ok(!JSON.stringify(large.report).includes('"grid":'));
});

test("四次失败后暂停所有后续模型请求，报告包含未完成题和恢复指引", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", () => {});
  const { ctx, engine } = setup();
  let n = 0;
  engine.capture = engine.collect = async () => {
    n++;
    throw Error("private-provider-key");
  };
  const result = await runComparison(ctx, engine);
  assert.equal(n, 4);
  assert.equal(result.halted, true);
  const status = finalize(result, null, false);
  assert.equal(status.code, 2);
  const html = render({
    runId: "case",
    association: result.report,
    tuning: result.tuning,
    status,
    flowDone: 0,
    flowTotal: 6,
  });
  assert.match(html, /未全部完成/);
  assert.match(html, /等待续跑/);
  assert.doesNotMatch(html, /private-provider-key/);
});

test("源库或向量版本不一致不能推荐参数，汇总只比较双方有效的同一批判定题", async () => {
  const { ctx, engine } = setup();
  ctx.request = async (u) =>
    u.endsWith("_count")
      ? { count: 1000 }
      : {
          indices: {
            a: { uuid: "v", shards: { 0: [{ routing: { primary: true }, seq_no: { max_seq_no: 7 } }] } },
          },
        };
  assert.equal(await stale(ctx, engine.semantic, { stale: false }), true);
  const assoc = { state: ctx.state, textCount: 1000, semantic: { count: 999 }, results: {}, mode: "live" };
  const tuning = [{ kind: "ipc", approved: true, reasons: [] }];
  const row = (a, b) => ({
    phase: "validation",
    raw: { A: { coverage: { omission: 0 }, metrics: { precision20: a } } },
    after: { metrics: { precision20: b } },
  });
  const flow = {
    versions: ["A"],
    selection: { chosen: "A" },
    reasons: [],
    rows: [row(0.4, 0.7), row(0.9, null), row(null, 0.3)],
  };
  const status = finalize({ report: assoc, tuning }, flow, true);
  assert.equal(status.invalid, true);
  assert.equal(tuning[0].approved, false);
  assert.ok(flow.reasons.length >= 2);
  const m = overview({ association: assoc, tuning, flow }).find((r) => r.metric === "Precision@20");
  assert.deepEqual([m.n, m.before, m.after], [1, 0.4, 0.7]);
});
