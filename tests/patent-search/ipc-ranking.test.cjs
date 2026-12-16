require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Redis } = require("ioredis");
const { recommendIPC } = require("../../src/modules/patent-search/server/ipc/recommendation.ts");
const fallback = require("../../src/modules/patent-search/server/ipc/model-recommendation.ts");

// 固定的简化分类数据，仅用来验证候选的相对顺序和排除规则。
const records = [
  ["A01B", "一种输送带控制装置及方法"],
  ["B62D", "汽车"],
  ["B62D9/00", "控制"],
  ["B62D25/00", "外壳"],
  ["B62D25/02", "密封接缝"],
  ["B64B", "轻于空气的飞行器（一般飞机用的地面设备入B64F）"],
  ["B64B1/14", "外壳"],
  ["B64F", "飞机的地面设备"],
  ["F04D", "离心泵"],
  ["G01K", "温度测量", "temperature sensors"],
  ["G01S17/00", "激光雷达"],
  ["G06T", "3D图形处理"],
  ["H04W", "5G无线通信"],
  ["H01M", "蓄电池"],
  ["H01M10/613", "锂电池冷却"],
  ["H01L", "发光二极管（LED）"],
  ["H04L", "车辆网络数据传输采集检测模块"],
];

function fixture(t, vectorMatch) {
  const settings = {
    REDIS_URL: "redis://127.0.0.1:2", CLASSIFICATION_STORE: "redis",
    IPC_REDIS_KEY: "test:" + t.name, IPC_REDIS_VECTOR_KEY: "",
    PATENT_EMBEDDING_BASE_URL: "http://embedding.invalid/v1",
    PATENT_EMBEDDING_MODEL: vectorMatch ? "fixture-" + vectorMatch : "your-disabled",
  };
  for (const [key, value] of Object.entries(settings)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => old === undefined ? delete process.env[key] : process.env[key] = old);
  }
  t.mock.method(Redis.prototype, "hscan", async () => ["0", records.flatMap(([code, title_zh, title_en]) =>
    [code, JSON.stringify({ title_zh, title_en })])]);
  t.mock.method(globalThis, "fetch", async (_, options) => {
    const { input } = JSON.parse(options.body);
    return Response.json({ data: input.map((text, index) => ({
      index, embedding: input.length === 1 || text.split(" → ").at(-1).startsWith(vectorMatch + " ") ? [1, 0] : [0, 1],
    })) });
  });
  return t.mock.method(fallback, "recommendModelIpc", async () => []);
}

const codes = async (topic, options) => (await recommendIPC(topic, 5, options)).map(item => item.code);

test("IPC 排序优先直接技术词，不因专利套话推荐其他领域", async t => {
  const model = fixture(t);
  const items = await codes("一种锂电池散热控制装置及方法");
  assert.equal(items[0], "H01M10/613");
  assert.ok(!items.includes("A01B"));
  assert.deepEqual(await codes("一种装置及方法"), []);
  assert.equal(model.mock.callCount(), 0);
});

test("IPC 交叉引用和上级分类不能单独证明下级条目相关，英文标题仍可召回", async t => {
  fixture(t);
  assert.deepEqual(await codes("飞机地面设备"), ["B64F"]);
  assert.deepEqual(await codes("汽车外壳"), ["B62D25/00", "B62D"]);
  assert.deepEqual(await codes("temperature sensors"), ["G01K"]);
  assert.deepEqual(await codes("LED"), ["H01L"]);
  assert.deepEqual(await codes("外壳"), ["B62D25/00", "B64B1/14"]);
});

test("更新后的关键词优先于旧特征中较长的背景描述", async t => {
  const model = fixture(t);
  const items = await codes("激光雷达\n车辆网络数据传输采集检测模块", { keywords: ["激光雷达"] });
  assert.deepEqual(items, ["G01S17/00"]);
  assert.deepEqual(await codes("外壳\n汽车车身", { keywords: ["外壳"] }), ["B62D25/00"]);
  assert.deepEqual(await codes("光伏电站\n车辆网络数据传输", { keywords: ["光伏电站"] }), []);
  assert.equal(model.mock.calls[0].arguments[0], "光伏电站");
});

test("保留以数字开头的专业关键词，不能把 3D 和 5G 当作无效的编号", async t => {
  const model = fixture(t);
  assert.deepEqual(await codes("3D"), ["G06T"]);
  assert.deepEqual(await codes("５Ｇ"), ["H04W"]);
  assert.deepEqual(await codes("5g"), []);
  assert.deepEqual(await codes("0.5g锂电池散热"), ["H01M10/613", "H01M"]);
  assert.equal(model.mock.callCount(), 0);
});

test("高相似度的跨领域向量不挤掉直接证据，缺少词面证据时仍能独立召回", async t => {
  const model = fixture(t, "F04D");
  assert.deepEqual(await codes("汽车外壳"), ["B62D25/00", "B62D"]);
  assert.deepEqual(await codes("叶轮输液"), ["F04D"]);
  assert.equal(model.mock.callCount(), 0);
});

test("向量偏向宽泛上级时，标题与上级语境同时吻合的小组仍排在前面", async t => {
  fixture(t, "B62D");
  assert.deepEqual(await codes("汽车外壳"), ["B62D25/00", "B62D"]);
});

test("父级技术词不能把只命中“控制”的下级条目变成强证据", async t => {
  fixture(t);
  assert.deepEqual(await codes("汽车控制"), ["B62D"]);
});

test("纯编号或套话不能回退到发明名称为多个特征推荐相同分类", async t => {
  const model = fixture(t, "F04D");
  assert.deepEqual(await codes("汽车外壳", { keywords: [] }), []);
  for (const keyword of [" ", "H01M 10/613", "IPC H01M10/613", "B62D", "F1", "一种系统及其控制方法", "检测装置"]) {
    const diagnostics = [];
    const result = await codes(keyword + "\n汽车外壳", { keywords: [keyword], onDiagnostic: code => diagnostics.push(code) });
    assert.deepEqual(result, [], keyword);
    assert.deepEqual(diagnostics, ["IPC_NO_QUERY_TERMS"]);
  }
  assert.equal(model.mock.callCount(), 0);
  assert.equal(Redis.prototype.hscan.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);
});
