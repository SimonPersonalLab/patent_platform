const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { options } = require("../../tools/recommendation-eval/association.cjs");
const {
  clean,
  annotations,
  template,
  queryBody,
  readHits,
  checkReferences,
} = require("../../tools/recommendation-eval/pipeline-data.cjs");
const { strategies, instruction, unitVector } = require("../../tools/recommendation-eval/pipeline-model.cjs");
const {
  splitRows,
  coverage,
  coreMetrics,
  retrieval,
  trial,
  selectPrompt,
  fit,
  rank,
  assessment,
} = require("../../tools/recommendation-eval/pipeline-score.cjs");
const { evaluate } = require("../../tools/recommendation-eval/pipeline.cjs");
const { summarize, render } = require("../../tools/recommendation-eval/pipeline-report.cjs");

const sample = (i) => ({
  id: String(i),
  key: "doc" + i,
  exclude: { patentId: String(i) },
  excluded: [String(i)],
  codes: ["G01S17/00"],
  input: { keywords: ["定位" + i] },
  material: { title: "雷达定位" + i, abstract: "机器人使用激光雷达进行融合定位", claim: "" },
  weak: ["激光雷达"],
  expected: { core: ["融合定位"], features: [["融合定位"]], patents: ["relevant"], irrelevantPatents: ["bad"] },
});
const versions = Object.keys(strategies).filter((v) => v !== "LOCAL");

test("联合入口与旧的应用、回滚、建库模式互斥", () => {
  assert.equal(options(["--pipeline", "--include-claim", "--labels", "题.json", "--limit", "3"]).limit, 3);
  assert.equal(options(["--pipeline-local"]).mode, "pipeline-local");
  assert.equal(options(["--export-cases"]).mode, "export");
  for (const arg of [
    "--apply",
    "--rollback",
    "--offline",
    "--check",
    "--compare",
    "--pipeline-local",
    "--export-cases",
  ])
    assert.throws(() => options(["--pipeline", arg]));
  assert.throws(() => options(["--pipeline", "--limit", "0"]));
  assert.throws(() => options(["--without-claims", "--pipeline", "--include-claim"]));
  assert.throws(() => options(["--labels", "x"]));
  assert.equal(clean("CN12345678A G01S17/00  激光雷达"), "激光雷达");
  assert.equal(instruction("A", []), "");
  assert.equal(new Set(versions.map((v) => instruction(v, []))).size, 5);
  assert.throws(() => unitVector([1, 2]), /4096/);
  assert.throws(() => unitVector(Array(4096).fill(0)), /为空/);
});

test("标注校验版本、题目、同族排除和正反例冲突，标注不改变原始输入", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "题库 "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "题.json");
  const family = "aaaaaaaa-1111-2222-3333-444444444444",
    other = "bbbbbbbb-1111-2222-3333-444444444444";
  const rows = [{ ...sample(1), excluded: [family] }];
  const obj = template("version", rows);
  const run = () => {
    fs.writeFileSync(file, JSON.stringify(obj));
    return annotations(file, "version", rows);
  };
  const item = obj.cases[0];
  item.expected.core = ["ＩＭＵ", " IMU "];
  item.material = { title: "被修改" };
  item.expected.patents = [other];
  assert.deepEqual(run()[0].expected.core, ["IMU"]);
  assert.equal(run()[0].material.title, "雷达定位1");
  item.expected.irrelevantPatents = [other];
  assert.throws(run, /矛盾/);
  item.expected.irrelevantPatents = [];
  item.expected.patents = [family];
  assert.throws(run, /同族/);
  item.expected.patents = [];
  item.key = "changed";
  assert.throws(run, /版本/);
  item.key = rows[0].key;
  obj.cases.push(item);
  assert.throws(run, /题号/);
});

test("特征覆盖必须同条命中。人工核心词、引证与 IPC 各自计分", () => {
  const features = [
    { text: "机器人定位", quotes: ["定位"] },
    { text: "通过雷达", quotes: [] },
    { text: "通过 雷达", quotes: [] },
  ];
  const m = coverage(features, [
    ["雷达", "定位"],
    ["机器人", "定位"],
  ]);
  assert.equal(m.omission, 0.5);
  assert.ok(Math.abs(m.duplicate - 1 / 3) < 1e-9);
  assert.equal(m.grounded, 1 / 3);
  assert.equal(coverage(features).omission, null);
  assert.equal(coreMetrics([[["机器人"], ["定位"]]], ["机器人"]).f1, 2 / 3);
  const row = sample(1);
  const hits = [
    { id: "bad", ipc: ["G01S"] },
    { id: "relevant", ipc: [] },
  ];
  row.expected.citations = ["bad", "other"];
  const r = retrieval(row, { hits, count: 2 });
  assert.equal(r.recall50, 1);
  assert.equal(r.precision20, 0.05);
  assert.equal(r.citation50, 0.5);
  assert.equal(r.sameIPC20, 0.05);
  hits.push({ id: "unjudged", ipc: [] });
  assert.equal(retrieval(row, { hits, count: 3 }).precision20, null);
  delete row.expected;
  assert.equal(retrieval(row, { hits, count: 3 }).recall50, null);
  assert.equal(retrieval(row, { hits: [], count: 0 }).precision20, null);
});

test("同一特征内保留替代关系，去词查询不发空式，拒绝不完整检索结果", async () => {
  const row = sample(1);
  const groups = [[["激光雷达", "雷达"], ["定位"]], [["导航"]]];
  const body = queryBody(groups, row.excluded);
  assert.equal(queryBody(groups, row.excluded, true).size, 0);
  assert.equal(readHits({ hits: { total: 123456, hits: [] } }, [], true).count, 123456);
  await assert.rejects(
    checkReferences({ query: async () => ({ rows: [] }) }, "v", [
      { expected: { patents: ["id"], citations: [], irrelevantPatents: [] } },
    ]),
    /不存在/,
  );
  const clauses = body.query.bool.must[0].bool.should;
  assert.equal(clauses.length, 2);
  assert.equal(clauses[0].bool.must.length, 2);
  assert.equal(clauses[0].bool.must[0].bool.should.length, 2);
  assert.deepEqual(body.query.bool.must_not[1].terms.patent_id, row.excluded);
  for (const result of [
    { timed_out: true },
    { _shards: { failed: 1 } },
    { hits: { total: { value: 0, relation: "gte" }, hits: [] } },
    { hits: { total: 1, hits: [] } },
    { hits: { total: 1, hits: [{ _id: "1" }] } },
  ])
    assert.throws(() => readHits(result, row.excluded));
  const search = async (_, q) => {
    assert.ok(q.length);
    return q.flat(2).includes("定位") ? { count: 1, hits: [{ id: "relevant", ipc: [] }] } : { count: 0, hits: [] };
  };
  const r = await trial(row, groups, search, true);
  assert.equal(r.marginal.length, 4);
  assert.equal(r.marginal.find((x) => x.term === "定位").delta.recall50, 1);
  assert.equal(r.marginal[0].delta.recall50, 0);
  assert.equal((await trial(row, [[["定位"]]], search, true)).marginal[0].delta, null);
});

test("训练选出不同提示与权重，篡改验证标签不改变选择，同组不跨集合", () => {
  const rows = Array.from({ length: 48 }, (_, i) => sample(i));
  rows[0].exclude.familyId = rows[1].exclude.familyId = "same";
  rows[1].group = rows[2].group = "manual";
  const parts = splitRows(rows, 7);
  assert.equal(new Set(parts.filter((r) => +r.id < 3).map((r) => r.groupKey)).size, 1);
  const group = (term, impact, specificity) => [
    { term, signals: { impact, specificity, semantic: 0.4, domain: 0.3, association: 0.2, integrity: 1 } },
  ];
  for (const row of parts) {
    const coverage = { duplicate: 0, grounded: 1, omission: 0 };
    row.raw = { A: { coverage, groups: [[["雷达"]]] }, B: { coverage, groups: [[["融合定位"]]] } };
    row.scored = [
      [group("丙", 0.4, 0.6), group("乙", 0.4, 0.6), group("甲", 0.4, 0.6), group("融合定位", 0.75, 0.2)],
    ];
  }
  const choose = () => fit(parts, selectPrompt(parts, ["A", "B"]), false);
  const fit1 = choose();
  assert.equal(fit1.chosen, "B");
  assert.equal(fit1.choices.length, 61);
  assert.notDeepEqual(fit1.base, fit1.candidate);
  assert.ok(rank(parts[0].scored, fit1.candidate).flat(2).includes("融合定位"));
  for (const row of parts.filter((r) => r.phase === "validation")) row.expected.core = ["雷达"];
  assert.deepEqual(choose(), fit1);
  assert.ok(assessment([], fit1, { sample: true }).length);
});

function fakeEngine(plan) {
  return {
    plan,
    versions,
    hints: async () => [["激光雷达", "定位"]],
    policy: {
      groundedKeywords: (_, w) => w,
      sourceKeywordCandidates: () => [],
      isKeywordCandidate: () => true,
      groupFeatureKeywords: (_, words) => words.map((w) => ({ keywords: [w] })),
    },
    lookup: async () => [],
    similarity: async () => 0.5,
    population: 100,
    search: async () => ({ count: 1, hits: [{ id: "relevant", ipc: ["G01S"] }] }),
  };
}
function cache() {
  const map = new Map();
  return { get: (k) => map.get(k), put: (k, v) => map.set(k, v) };
}
const feature = {
  text: "机器人使用激光雷达进行融合定位",
  quotes: ["机器人使用激光雷达进行融合定位"],
  keywords: ["激光雷达", "融合定位"],
  concepts: [],
  groups: [],
};

test("五版同题对比可续跑，标注不传模型，未标注指标留空，报告转义", async () => {
  const cases = [sample(1), sample(2), sample(3), sample(4)];
  const seen = [];
  cases[0].material.title = "<script>alert(0)</script>";
  let fail = true;
  const engine = fakeEngine(async (m, v, h) => {
    seen.push(v);
    assert.deepEqual(Object.keys(m).sort(), ["abstract", "claim", "title"]);
    assert.equal(h.length, v === "E" ? 1 : 0);
    if (fail && v === "C") {
      fail = false;
      throw Error("private-key");
    }
    return [feature];
  });
  const input = { cases, engine, seed: 1, cache: cache() };
  const before = await evaluate(input);
  assert.equal(before.rows.filter((r) => r.error).length, 1);
  assert.ok(!JSON.stringify(before).includes("private-key"));
  seen.length = 0;
  const data = await evaluate(input);
  assert.deepEqual(seen, ["C", "D", "E"]);
  assert.ok(data.rows.every((r) => r.after));
  const summary = summarize(data.rows, versions);
  const html = render({ ...data, summary, versions, reasons: ["联调"] });
  assert.ok(!html.includes("<script>"));
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /逐词移除/);
  assert.equal(summary[0].recall50, 1);
  assert.equal(summary[0].citation50, null);
});

test("连续四题失败停止模型调用，所有失败显式留在报告", async () => {
  let calls = 0;
  const engine = fakeEngine(async () => {
    calls++;
    throw Object.assign(Error("token"), { status: 429 });
  });
  const result = await evaluate({
    cases: Array.from({ length: 9 }, (_, i) => sample(i)),
    seed: 2,
    engine,
    cache: cache(),
  });
  assert.equal(calls, 4);
  assert.equal(result.halted, true);
  assert.ok(result.rows.every((r) => r.error && !r.after));
  assert.match(result.rows[0].error, /限流/);
});
