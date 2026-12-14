require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Redis } = require("ioredis");
const { readIpcCatalog } = require("../../src/modules/patent-search/server/ipc/ipc-redis.ts");
const { prebuildIpcVectors } = require("../../src/modules/patent-search/server/ipc/recommendation.ts");
const { recommendIPC } = require("../../src/modules/patent-search/server/services/search-formula-generation/service.ts");
const { recommendFeatureIpc } = require("../../src/modules/report/server/feature-ipc.ts");

test("IPC 向量文本保留完整分类路径，文字匹配保留原来的去重规则", async t => {
  const previous = process.env.REDIS_URL;
  process.env.REDIS_URL = "redis://127.0.0.1:2";
  t.after(() => {
    if (previous === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previous;
  });
  const records = [
    ["B64B 1/16", { title_zh: "接缝", parent_code: "B64B 1/14" }],
    ["B64B 1/14", { title_zh: "外壳" }],
    ["B64B 1/00", { title_zh: "轻于空气的飞行器" }],
    ["B64B", { title_zh: "轻于空气的飞行器（一般飞机用的地面设备入B64F）" }],
    ["B64", { title_zh: "飞行器；航空；宇宙航行" }],
    ["B", { title_zh: "B部——作业；运输" }],
    ["B62D", { title_zh: "汽车" }],
    ["B62D 25/00", { title_zh: "外壳" }],
    ["H02K 1/27", { title_zh: "永磁体" }],
  ];
  t.mock.method(Redis.prototype, "hscan", async (_key, cursor) => cursor === "0"
    ? ["1", records.slice(0, 3).flatMap(([code, value]) => [code, JSON.stringify(value)])]
    : ["0", records.slice(3).flatMap(([code, value]) => [code, JSON.stringify(value)])]);
  const entries = new Map((await readIpcCatalog()).map(entry => [entry.code, entry]));
  assert.equal(entries.get("B64B1/14").searchText, "作业；运输；飞行器；航空；宇宙航行；轻于空气的飞行器；外壳");
  assert.equal(entries.get("B64B1/14").text, "B B部——作业；运输 → B64 飞行器；航空；宇宙航行 → B64B 轻于空气的飞行器（一般飞机用的地面设备入B64F） → B64B1/00 轻于空气的飞行器 → B64B1/14 外壳");
  assert.equal(entries.get("B64B1/14").description, "外壳");
  assert.ok(entries.get("B64B1/16").text.endsWith(" → B64B1/14 外壳 → B64B1/16 接缝"));
  assert.equal(entries.get("H02K1/27").text, "H02K1/27 永磁体");
  assert.equal(entries.has("B"), false);
  assert.equal(entries.has("B64"), false);
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  const vehicle = (await recommendIPC("汽车外壳", 10)).map(entry => entry.code);
  assert.ok(vehicle.includes("B62D25/00"));
  assert.ok(!vehicle.includes("B64B1/14"));
  const generic = (await recommendIPC("外壳", 10)).map(entry => entry.code);
  assert.ok(generic.includes("B64B1/14"));
  assert.ok(generic.includes("B62D25/00"));
});

test("IPC 使用 Redis 真实候选，向量重排，服务不可用时保留词匹配", async t => {
  for (const [key, value] of Object.entries({
    REDIS_URL: "redis://127.0.0.1:1", CLASSIFICATION_STORE: "redis",
    PATENT_EMBEDDING_BASE_URL: "http://embedding.invalid/v1", PATENT_EMBEDDING_MODEL: "fixture",
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  let scans = 0, unavailable = false;
  t.mock.method(Redis.prototype, "hscan", async (_key, cursor) => {
    scans++;
    return cursor === "0"
      ? ["1", ["F04D1/00", '{"title_zh":"离心水泵"}']]
      : ["0", ["F04D3/00", '{"title_zh":"轴流水泵"}', "invalid", '{"title_zh":"水泵"}', "G01K1/00", '{"title_zh":"测量温度"}', "H01M10/613", '{"title_zh":"蓄电池冷却"}', "H01F6/04", '{"title_zh":"超导磁体散热"}']];
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "http://embedding.invalid/v1/embeddings");
    if (unavailable) throw Error("offline");
    const { input } = JSON.parse(options.body);
    return Response.json({ data: input.map((text, index) => ({
      index, embedding: input.length === 1 || text.includes("轴流") ? [1, 0] : [-1, 0],
    })).reverse() });
  });
  assert.deepEqual(await recommendIPC("水泵", 1), [{ code: "F04D3/00", description: "轴流水泵" }]);
  assert.deepEqual(await recommendIPC("叶轮输液", 1), [{ code: "F04D3/00", description: "轴流水泵" }]);
  unavailable = true;
  assert.deepEqual(await recommendIPC("电池散热", 1), [{ code: "H01M10/613", description: "蓄电池冷却" }]);
  assert.deepEqual(await recommendIPC("水泵", 1), [{ code: "F04D1/00", description: "离心水泵" }]);
  const report = await recommendFeatureIpc([{ id: "a", text: "水泵" }, { id: "b", text: "温度" }], {});
  assert.deepEqual(report.get("a"), ["F04D1/00", "F04D3/00"]);
  assert.deepEqual(report.get("b"), ["G01K1/00"]);
  assert.equal(scans, 2);
  await assert.rejects(recommendIPC("水泵", 1, { signal: AbortSignal.abort() }), { name: "AbortError" });

  const previousKey = process.env.IPC_REDIS_VECTOR_KEY;
  process.env.IPC_REDIS_VECTOR_KEY = "test:ipc:vectors";
  t.after(() => {
    if (previousKey === undefined) delete process.env.IPC_REDIS_VECTOR_KEY;
    else process.env.IPC_REDIS_VECTOR_KEY = previousKey;
  });
  const staged = new Set();
  t.mock.method(Redis.prototype, "hmget", async (_key, ...fields) => fields.map(() => "[1,0]"));
  t.mock.method(Redis.prototype, "multi", () => ({
    hmset(key, ...fields) {
      assert.match(key, /^test:ipc:vectors:build:/);
      for (let i = 0; i < fields.length; i += 2) staged.add(fields[i]);
      return this;
    },
    expire() { return this; },
    async exec() { return [[null, staged.size], [null, 1]]; },
  }));
  const publish = t.mock.method(Redis.prototype, "eval", async (script, keys, temporary, active, count) => {
    assert.match(script, /HLEN.*RENAME.*PERSIST/);
    assert.equal(keys, 2);
    assert.notEqual(temporary, active);
    assert.equal(active, "test:ipc:vectors");
    assert.equal(count, staged.size);
    return 1;
  });
  assert.equal(await prebuildIpcVectors(), 5);
  assert.equal(publish.mock.callCount(), 1);
});
