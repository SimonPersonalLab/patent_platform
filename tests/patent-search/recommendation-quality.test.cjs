require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Redis } = require("ioredis");
const { evaluate, score } = require("../../tools/recommendation-eval/evaluate.cjs");
const { rankIpc, terms } = require("../../src/modules/patent-search/server/ipc/rank.ts");
const { summarizePatents, trialSearch, wordCounts } = require("../../src/modules/patent-search/server/search/recommendation-corpus.ts");
const { rankExpansions, scoreWord } = require("../../src/modules/patent-search/server/services/keyword-recommendation/evidence.ts");
const ipc = require("../../src/modules/patent-search/server/ipc/recommendation.ts");

function setup(t, env) {
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => old === undefined ? delete process.env[key] : process.env[key] = old);
  }
}

test("评测区分缺少标注、零召回和未判断文献，剔除重复结果", () => {
  const expected = { core: ["电池","液冷板"], expansions: ["水冷板"], ipc:["H01M10/613","B60L58/26"],
    patents:["CN11A","CN12A"], irrelevantPatents:["CN13A"] };
  const actual = { keywords:["液冷板","水冷板","手机"], ipc:["H10F","H01M 10/613","H01M10/613"],
    patents:["CN13A","CN11A","CN11A"], offered:["液冷板","电池"], accepted:["电池"], ms:30 };
  const one = score({expected,actual});
  assert.equal(one.keywordPrecision,2/3);
  for (const key of ["ipcRecall5","ipcMRR","coreRecall","patentRecall50","patentPrecision20","adoption"]) assert.equal(one[key],.5);
  assert.equal(score({expected,actual:{patents:["CN100A"]}}).patentPrecision20,null);
  const evaluation = evaluate([{expected,actual},{expected,actual:{ipc:[],ms:10}}]);
  assert.equal(evaluation.metrics.ipcMRR.mean,.25);
  assert.equal(evaluation.metrics.adoption.n,1);
  assert.equal(evaluation.p95Ms,30);
});

test("启动读取向量全程不调用模型，分批并发、共用进度，损坏项不伪报就绪", async t => {
  setup(t,{REDIS_URL:"redis://127.0.0.1:1", IPC_REDIS_KEY:"test:catalog", IPC_REDIS_VECTOR_KEY:"test:vector",
    PATENT_EMBEDDING_MODEL:"test",PATENT_EMBEDDING_BASE_URL:"https://example.invalid/v1"});
  const scan = t.mock.method(Redis.prototype,"hscan",async()=>["0", Array.from({length:250},(_,i)=>
    ["H01M"+(i+1)+"/00",JSON.stringify({title_zh:"电池"+i})]).flat()]);
  let active=0, peak=0, missing=true;
  const read = t.mock.method(Redis.prototype,"hmget",async (_, ...fields)=>{
    peak=Math.max(peak,++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return fields.map(()=>{ if (missing) {missing=false;return "bad";} return "[1,0]"; });
  });
  const model = t.mock.method(globalThis,"fetch",async()=>assert.fail());
  const warming = ipc.warmIpcIndex();
  assert.equal(ipc.warmIpcIndex(),warming);
  assert.equal(ipc.ipcLoadStatus().state,"loading");
  await warming;
  assert.equal(scan.mock.callCount(),1);
  assert.equal(read.mock.callCount(),3);
  assert.equal(peak,3);
  assert.equal(model.mock.callCount(),0);
  assert.deepEqual(ipc.ipcLoadStatus(),{state:"failed",ready:249,total:250,failure:"IPC_VECTOR_INCOMPLETE"});
  setup(t,{IPC_DICTIONARY_VERSION:"next"});
  await ipc.warmIpcIndex();
  assert.equal(ipc.ipcLoadStatus().state,"ready");
  assert.equal(scan.mock.callCount(),2);
});

test("同族只统计一次，同篇重复的 IPC 去重，相似度和多分类影响权重",()=>{
  const doc = (id, family_id, codes, _score) => ({_score,_id:id,_source:{family_id,ipc_codes:codes}});
  const {size,families,support} = summarizePatents([
    doc("1","f",["H01M 10/613","H01M10/613"],8),doc("2","f",["G06F"],6),
    doc("3",undefined,["B60L58/26","H01M10/613"],4),doc("3",undefined,["G06F"],3),
  ]);
  assert.equal(size,2);
  assert.equal(families,1);
  assert.equal(support.get("H01M10/613").count,2);
  assert.ok(support.get("H01M10/613").score>support.get("B60L58/26").score);
  assert.ok(!support.has("G06F"));
});

const entry = (code,description,ancestors="") => ({ code,description,ancestors,searchText:description,text:description });
test("同一冷却板根据技术背景区分领域，保留同领域独立语义及语料召回，附上级编号",()=>{
  const catalog=[entry("H01M","电池"),entry("H01M10/00","二次电池"),entry("H01M10/613","冷却板","动力电池"),
    entry("H05K7/20","冷却板","服务器"),entry("H01M10/65","热管理","电池"),entry("B60L58/26","热平衡")];
  const rank = background => rankIpc(catalog,{ words:["冷却板"],tokens:terms("冷却板"),background:terms(background) }).items;
  assert.equal(rank("动力电池")[0].entry.code,"H01M10/613");
  assert.deepEqual(rank("动力电池")[0].evidence.parents,["H01M","H01M10/00"]);
  assert.equal(rank("服务器")[0].entry.code,"H05K7/20");
  const query = Float32Array.from([1,0]);
  const items = rankIpc(catalog,{ words:["电池冷却板"],tokens:terms("电池冷却板"),core:query,feature:query,
    vectors:new Map([["H01M10/65",{vector:query}]]),
    nearby:{size:30,support:new Map([["B60L58/26",{count:20,score:.8}]])} }).items;
  assert.ok(items.some(i => i.entry.code==="H01M10/65"));
  assert.ok(items.some(i => i.entry.code==="B60L58/26"));
});

test("试检索保留组内 OR、组间 AND，且只在分类方案中增加 IPC",async t=>{
  setup(t,{OPENSEARCH_URL:"http://example.invalid"});
  t.mock.method(globalThis,"fetch",async (_url,{body})=>{
    const {aggs} = JSON.parse(body);
    assert.equal(aggs[0].filter.bool.filter[0].bool.should.length,2);
    assert.equal(aggs[1].filter.bool.filter.length,2);
    assert.ok(!JSON.stringify(aggs[1]).includes("ipc_codes"));
    assert.ok(JSON.stringify(aggs[2]).includes("H01M"));
    const bucket = {doc_count:1,sample:{hits:{hits:[{_source:{title:"电池冷却"}}]}}};
    return Response.json({ hits:{hits:[]},aggregations:{0:bucket,1:bucket,2:bucket} });
  });
  const rows = await trialSearch([["电池","电芯"],["冷却"]],"H01M");
  assert.deepEqual(rows.map(row=>row.matched),[1,1,1]);
  assert.equal(rows[1].formula,"(电池 OR 电芯) AND 冷却");
});

test("语料证据使用完整统计，分片失败不冒充零频，缺少配置时仍可过滤模型候选",async t=>{
  setup(t,{OPENSEARCH_URL:"http://example.invalid",PATENT_EMBEDDING_MODEL:"your-disabled"});
  let failed=false;
  t.mock.method(globalThis,"fetch",async (_url,{body})=>{
    const {aggs} = JSON.parse(body);
    assert.ok(aggs.domain0.filter.bool.filter[1]);
    const values = {title0:3,abstract0:5,claims0:4,documents0:8,together0:6,domain0:7};
    return Response.json({hits:{hits:[],total:{value:100,relation:"eq"}},_shards:{failed:failed?1:0},
      aggregations:Object.fromEntries(Object.entries(values).map(([key,doc_count])=>[key,{doc_count}]))});
  });
  const query = () => wordCounts(["水冷板"],["液冷板"],["H01M"]);
  const counts = (await query()).get("水冷板");
  assert.equal(counts.additional,2);
  assert.equal(counts.title,3);
  assert.ok(scoreWord({counts,sources:["模型"],similarity:.7})>scoreWord({counts:{...counts,together:0,domain:0},sources:["模型"],similarity:.5}));
  failed=true;
  assert.equal(await query(),undefined);
  process.env.OPENSEARCH_URL="";
  const result=await rankExpansions(["液冷板"],"电池散热",["液冷板","水冷板","模型预测控制","设备","水冷板"].map(term=>({term,relation:"SYNONYM"})));
  assert.deepEqual(result.map(i=>i.term),["水冷板"]);
  await assert.rejects(queryCancelled(),{name:"AbortError"});
  function queryCancelled(){ return trialSearch([["电池"]],undefined,AbortSignal.abort()); }
});

test("计算机冷却的上级分类佐证优先于其他领域重复出现的水冷词面", () => {
  const feature = "服务器处理器水冷散热结构";
  const catalog = [entry("H01F27/16","水冷","变压器；冷却；液体冷却"),entry("G06F1/20","冷却方法","电数字数据处理；数据处理设备")];
  const items = rankIpc(catalog,{words:["冷却板"], tokens:terms("冷却板"), background:terms(feature), contextText:feature,
    core:Float32Array.from([1,0,0]), feature:Float32Array.from([0,1,0]),
    vectors:new Map([["G06F1/20",{vector:Float32Array.from([.643,.696,.32])}],["H01F27/16",{vector:Float32Array.from([.577,.626,.52])}]])}).items;
  assert.equal(items[0].entry.code,"G06F1/20");
});
