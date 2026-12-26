require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { clients } = require("../../tools/patent-vectorizer/vectorizer.cjs");
const { embedPatentQuery } = require("../../src/modules/patent-search/server/search/client.ts");
const { getPatentSearchConfig } = require("../../src/modules/patent-search/server/search/config.ts");
const ipc = require("../../src/modules/patent-search/server/ipc/recommendation.ts");
const base = "https://tokenhub.tencentmaas.com/v1/";
const model = "kinfra-vl-embedding-8b";
const config = { embeddingModel: model, embeddingKey: "test", embeddingUrl: base };
const builder = clients({
  opensearch: {}, embedding: { model, apiKey: "test", baseUrl: base }, timeoutSeconds: 5, retries: 0,
}, () => {});
const vector = x => [x, ...new Array(4095).fill(0)];
function setup(t) {
  for (const [key,value] of Object.entries({
    OPENAI_EMBEDDING_MODEL: model, OPENAI_EMBEDDING_BASE_URL: base, OPENAI_EMBEDDING_API_KEY: "test",
    PATENT_EMBEDDING_MODEL: "", PATENT_EMBEDDING_BASE_URL: "", PATENT_EMBEDDING_API_KEY: "",
    IPC_OFFLINE_VECTOR_BUILD: "", IPC_REDIS_VECTOR_FORMAT: "f32le",
  })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => old === undefined ? delete process.env[key] : process.env[key] = old);
  }
}

test("腾讯多模态接口为每段文本单独请求，乱序返回仍按输入顺序建库和查询", async t => {
  setup(t);
  let running = 0, peak = 0;
  const fake = t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url, base + "embeddings/multimodal");
    assert.equal(request.redirect, "error");
    assert.equal(request.headers.Authorization, "Bearer test");
    const body = JSON.parse(request.body);
    const text = body.input[0].text;
    assert.deepEqual(body, { model, input: [{ type: "text", text }], encoding_format: "float" });
    peak = Math.max(peak, ++running);
    await new Promise(resolve => setTimeout(resolve, text === "1" ? 30 : 1));
    running--;
    return Response.json({ data: [{ index: 0, embedding: vector(Number(text)) }] });
  });
  const inputs = Array.from({length: 12}, (_,i) => String(i+1));
  const { getEmbeddings } = require("../../src/infrastructure/ai/embedding.ts");
  for (const embed of [ipc.embed, builder.embed, getEmbeddings]) {
    const result = await embed(inputs);
    assert.deepEqual(result.map(x => x[0]), inputs.map(Number));
  }
  assert.deepEqual(await embedPatentQuery("6", config, AbortSignal.timeout(2000)), vector(6));
  assert.equal(fake.mock.callCount(), inputs.length * 3 + 1);
  assert.ok(peak > 1 && peak <= 8);
});

test("错误维度、空向量、合并错误和授权失败均不能写入或冒充查询成功", async t => {
  setup(t);
  let data, status = 200;
  const fake = t.mock.method(globalThis,"fetch", async () => Response.json({ data }, { status }));
  for (const value of [[1,2], vector(0), vector(null)]) {
    data = [{index:0,embedding:value}];
    await assert.rejects(ipc.embed(["测试"]), {diagnosticCode:"IPC_VECTOR_FORMAT"});
    await assert.rejects(builder.embed(["测试"]));
    await assert.rejects(embedPatentQuery("测试",config,AbortSignal.timeout(1000)));
  }
  data = [{index:0,embedding:vector(1)}, {index:1,embedding:vector(2)}];
  await assert.rejects(ipc.embed(["测试"]), {diagnosticCode:"IPC_VECTOR_FORMAT"});
  status = 403;
  await assert.rejects(ipc.embed(["测试"]), {diagnosticCode:"IPC_VECTOR_AUTH"});
  const count = fake.mock.callCount();
  await assert.rejects(ipc.embed(["测试"],AbortSignal.abort()), {name:"AbortError"});
  assert.equal(fake.mock.callCount(),count);
});

test("其他服务仍使用原有批量接口，单凭模型名不会改写目标地址",async t => {
  setup(t);
  process.env.PATENT_EMBEDDING_BASE_URL="https://model.invalid/v1";
  t.mock.method(globalThis,"fetch",async (url,request)=>{
    assert.equal(url,"https://model.invalid/v1/embeddings");
    assert.deepEqual(JSON.parse(request.body).input,["一","二"]);
    return Response.json({data:[{index:1,embedding:[1,2]},{index:0,embedding:[1,0]}]});
  });
  assert.deepEqual(await ipc.embed(["一","二"]),[[1,0],[1,2]]);
});

test("腾讯向量认证缺失时不能把聊天模型密钥发往新服务", async t => {
  setup(t);
  delete process.env.OPENAI_EMBEDDING_API_KEY;
  const env = { ...process.env, OPENAI_API_KEY: "chat-only", OPENSEARCH_URL: "http://127.0.0.1:9200" };
  const fake = t.mock.method(globalThis,"fetch",async()=>assert.fail("unexpected network"));
  const missing = getPatentSearchConfig(env);
  assert.equal(missing.embeddingKey,"");
  await assert.rejects(embedPatentQuery("测试",missing,AbortSignal.timeout(1000)),/配置不完整/);
  await assert.rejects(ipc.embed(["测试"]),{diagnosticCode:"IPC_VECTOR_AUTH"});
  assert.equal(fake.mock.callCount(),0);
});

test("Redis 紧凑格式逐位保留 4096 维，兼容 JSON，拒绝损坏内容与旧维度", t => {
  setup(t);
  const raw = Array.from({length:4096},(_,i)=>Math.sin(i));
  const unit = ipc.unitVector(raw);
  const encoded = ipc.encodeIpcVector(unit);
  assert.ok(encoded.length < 22000);
  assert.deepEqual(ipc.decodeIpcVector(encoded),unit);
  assert.deepEqual(ipc.decodeIpcVector(JSON.stringify(raw)),unit);
  for (const bad of [null, "", "bad", "[1,0]", encoded.slice(0,-6), encoded+"?",ipc.encodeIpcVector(new Float32Array(4096))])
    assert.equal(ipc.decodeIpcVector(bad),undefined);
  delete process.env.IPC_REDIS_VECTOR_FORMAT;
  assert.deepEqual(JSON.parse(ipc.encodeIpcVector(unit)),Array.from(unit));
});
