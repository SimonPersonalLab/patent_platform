require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const recommendations = require("../../src/modules/patent-search/server/ipc/recommendation.ts");
const { POST } = require("../../app/api/report/ipc-recommendations/route.ts");

const query = (input, signal) => POST(new Request("http://test.invalid/api/report/ipc-recommendations", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: typeof input === "string" ? input : JSON.stringify(input),
  signal,
}));
const keywords = ["激光雷达", "角速度"];

test("IPC 联动只接受有限的关键词和可选技术特征，非法输入不触发推荐", async t => {
  const lookup = t.mock.method(recommendations, "recommendIPC", async () => []);
  for (const body of [
    "{", {}, { keywords: [] }, { keywords: ["  "] }, { keywords: [";;"] },
    { keywords: Array.from({ length: 21 }, (_, i) => "输入" + i) },
    { keywords: ["甲".repeat(101)] }, { keywords, featureText: "乙".repeat(2001) },
    { keywords, model: "other" }, { keywords, conversationId: "history" }, { keywords, candidatesOnly: "false" },
  ]) {
    assert.equal((await query(body)).status, 400);
  }
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal((await query({ keywords: Array.from({ length: 20 }, (_, i) => "输入" + i) })).status, 200);
});

test("编辑特征仅请求候选时跳过试检索，独立检索仍保留试检索结果", async t => {
  const corpus = require("../../src/modules/patent-search/server/search/recommendation-corpus.ts");
  const trial = t.mock.method(corpus, "trialSearch", async () => [{ label: "试查", count: 1 }]);
  t.mock.method(recommendations, "recommendIPC", async (_topic, _limit, { onEvidence }) => {
    onEvidence([{ code: "G01S", score: 1 }]);
    return [{ code: "G01S", description: "定位" }];
  });
  const quick = await (await query({ keywords, candidatesOnly: true })).json();
  assert.equal(quick.items[0].code, "G01S");
  assert.equal(quick.items[0].evidence, undefined);
  assert.equal(quick.trials, undefined);
  assert.equal(trial.mock.callCount(), 0);
  const full = await (await query({ keywords })).json();
  assert.equal(full.trials[0].count, 1);
  assert.equal(trial.mock.callCount(), 1);
});

test("优先保留更改后的关键词并限定特征语境，规范化去重后最多展示五个候选", async t => {
  let request;
  t.mock.method(recommendations, "recommendIPC", async (topic, limit, { signal, keywords }) => {
    request = { topic, limit, signal, keywords };
    return [
      { code: " g01s 17/00 ", description: "光学定位" },
      { code: "G01S17/00", description: "重复" },
      { code: "abc", description: "非法代码" },
      ...["G01G", "G01R", "G01C", "G05D", "H01M"].map(code => ({ code, description: code })),
    ];
  });
  const response = await query({ keywords: ["激光雷达", " LiDAR ", "lidar"], featureText: "移".repeat(2000) });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(request.topic.startsWith("激光雷达、LiDAR\n移"));
  assert.deepEqual(request.keywords, ["激光雷达", "LiDAR"]);
  assert.equal(request.topic.length, 2000);
  assert.equal(request.limit, 5);
  assert.equal(request.signal.aborted, false);
  assert.equal(body.unverified, false);
  assert.deepEqual(body.items.map(item => item.code), ["G01S17/00", "G01G", "G01R", "G01C", "G05D"]);
  assert.equal(body.items[0].description, "光学定位");
});

test("备用模型与字典核实结果有明确区别，未核实模型文本不充当官方分类释义", async t => {
  let unverified = true;
  t.mock.method(recommendations, "recommendIPC", async (_topic, _count, { onDiagnostic }) => {
    onDiagnostic("IPC_MODEL_FALLBACK");
    if (unverified) onDiagnostic("IPC_MODEL_UNVERIFIED");
    return [{ code: "G01S", description: unverified ? "model-raw-response" : "字典释义" }];
  });
  const first = await (await query({ keywords })).json();
  assert.equal(first.unverified, true);
  assert.match(first.warning, /未经字典核实/);
  assert.doesNotMatch(JSON.stringify(first), /model-raw-response/);
  unverified = false;
  const second = await (await query({ keywords })).json();
  assert.equal(second.unverified, false);
  assert.match(second.warning, /模型推荐/);
  assert.equal(second.items[0].description, "字典释义");
});

test("无匹配、超时、服务不可用分别返回明确反馈，避免输出内部配置及原始错误", async t => {
  let diagnostic;
  t.mock.method(recommendations, "recommendIPC", async (_topic, _count, { onDiagnostic }) => {
    if (!diagnostic) throw new Error("redis://secret@private.invalid/1");
    onDiagnostic(diagnostic);
    return [];
  });
  diagnostic = "IPC_MODEL_NO_MATCH";
  const empty = await query({ keywords });
  assert.equal(empty.status, 200);
  const body = await empty.json();
  assert.deepEqual(body.items, []);
  assert.match(body.warning, /未找到/);
  for (const [code, status] of [["IPC_MODEL_TIMEOUT", 504], ["IPC_MODEL_AUTH", 503], [undefined, 503]]) {
    diagnostic = code;
    const response = await query({ keywords });
    assert.equal(response.status, status);
    const { error } = await response.json();
    assert.match(error, /重试/);
    assert.doesNotMatch(error, /secret|private|redis|IPC_MODEL/i);
  }
});

test("输入已变更时取消正在进行的推荐，不等待无响应的服务或接受迟到结果", async t => {
  const controller = new AbortController();
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const lookup = t.mock.method(recommendations, "recommendIPC", (_topic, _count, { signal }) => {
    started.resolve(signal);
    return pending.promise;
  });
  const response = query({ keywords }, controller.signal);
  const signal = await started.promise;
  controller.abort();
  assert.equal((await response).status, 499);
  assert.equal(signal.aborted, true);
  pending.resolve([{ code: "G01S", description: "已过期" }]);
  assert.equal((await query({ keywords }, controller.signal)).status, 499);
  assert.equal(lookup.mock.callCount(), 1);
});
