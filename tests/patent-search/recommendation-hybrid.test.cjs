require("../helpers/register.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const { combineNeighbors, similarPatents, wordCounts, patentPassages } = require("../../src/modules/patent-search/server/search/recommendation-corpus.ts");
const { rankExpansions, scoreWord } = require("../../src/modules/patent-search/server/services/keyword-recommendation/evidence.ts");
const { recommendationVectors } = require("../../src/modules/patent-search/server/ipc/recommendation.ts");
const { rankIpc, terms } = require("../../src/modules/patent-search/server/ipc/rank.ts");

function environment(t, settings) {
  for (const [key, value] of Object.entries(settings)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => old === undefined ? delete process.env[key] : process.env[key] = old);
  }
}
const tokenHub = {
  PATENT_EMBEDDING_MODEL: "kinfra-vl-embedding-8b",
  PATENT_EMBEDDING_BASE_URL: "https://tokenhub.tencentmaas.com/v1",
  PATENT_EMBEDDING_API_KEY: "fixture",
};
const hit = (id, score, family = id) => ({ _id: id, _score: score, _source: {
  patent_id: id, content_version: "v1", family_id: family, ipc_codes: ["F16H57/00","F16H57/02"],
} });

test("语义和文字重复命中的专利只计一次，同族与同篇的多个小组不重复支撑同一小类", () => {
  const a = hit("a", .92), b = hit("b", .88, "a"), c = hit("c", .86);
  const result = combineNeighbors([hit("a", 15)], [a,b,c].map(x => ({...x, semantic:true})));
  assert.equal(result.size, 2);
  assert.equal(result.semanticSample, 2);
  assert.equal(result.support.get("F16H57/02").count, 2);
  assert.equal(result.subclasses.get("F16H"), 2);
});

test("复用查询向量，按版本和相似度过滤，语义回查也排除题目和同族", async t => {
  environment(t, {...tokenHub, OPENSEARCH_URL:"http://fixture.invalid", OPENSEARCH_TEXT_INDEX:"paper",
    OPENSEARCH_SEMANTIC_INDEX:"paper_vec", PATENT_VECTOR_SEARCH_ENABLED:"true", PATENT_VECTOR_FIELD:"vec"});
  const omit = {id:"row", patentId:"target", familyId:"family"};
  let checked = false;
  t.mock.method(globalThis,"fetch", async (url, options) => {
    assert.match(url, /^http:\/\/fixture\.invalid\//);
    if (url.endsWith("/_mapping")) return Response.json({paper_vec:{mappings:{properties:{vec:{type:"knn_vector",dimension:2}}}}});
    const body = JSON.parse(options.body);
    const hits = docs => Response.json({hits:{hits:docs}});
    if (url.includes("/paper_vec/")) {
      if (!body.query.knn) return hits([{}]);
      assert.deepEqual(body.query.knn.vec.vector,[1,0]);
      return hits([hit("stale",.99),hit("good",.88),hit("noise",.72)]);
    }
    assert.deepEqual(body.query.bool.must_not,[{ids:{values:["row"]}},{term:{patent_id:"target"}},{term:{family_id:"family"}}]);
    if (body.aggs) return Response.json({hits:{hits:[],total:{relation:"eq",value:10}},aggregations:{popular:{buckets:[]}}});
    if (body.query.bool.must[0].terms) {
      checked = true;
      const stale = hit("stale",1);
      stale._source.content_version = "v2";
      return hits([hit("noise",1),stale,hit("good",1)]);
    }
    return hits([]);
  });
  const result = await similarPatents(["齿轮"],"齿轮传动",undefined,omit,true,Promise.resolve([1,0]));
  assert.equal(checked,true);
  assert.deepEqual(result.ids,["good"]);
});

test("对象与密封手段同时命中的分类排在跨领域防尘词面之前", () => {
  const entry = (code,description,ancestors) => ({code,description,ancestors,text:description,searchText:description});
  const catalog = [entry("E21F5/02","防尘","矿井"), entry("F16H57/029","密封传动箱","传动装置")];
  const query = Float32Array.of(1,0);
  const result = rankIpc(catalog,{words:["减速机防尘"],tokens:terms("减速机防尘"),core:query,feature:query,
    vectors:new Map(catalog.map(x=>[x.code,{vector:Float32Array.of(.7,.714)}]))});
  assert.equal(result.items[0].entry.code,"F16H57/029");
  assert.equal(result.items[0].evidence.methodMatch,true);
});

test("同义词按新增同领域覆盖评分，部件即使被模型标成同义也按关联词处理", async t => {
  environment(t,{OPENSEARCH_URL:"",PATENT_EMBEDDING_MODEL:"your-disabled"});
  const counts = {documents:30, together:0, additional:30, population:3000, domain:25};
  const score = gain => scoreWord({counts:{...counts,additionalInDomain:gain},sources:["模型"],similarity:.8},undefined,"SYNONYM");
  assert.ok(score(24)>score(1));
  const ranked = await rankExpansions(["离心泵"],"流体输送",[
    {term:"叶轮",role:"部件",relation:"SYNONYM"},{term:"centrifugal pump",relation:"ENGLISH"}]);
  assert.equal(ranked[0].term,"centrifugal pump");
  assert.equal(ranked[1].relation,"RELATED");
  assert.equal(ranked[1].evidence.role,"部件");
});

test("正文按主键在本机读取，剔除原专利并限制段落长度，数据库不可用时允许降级", async t => {
  environment(t,{ CNIPA_PG_DB:"fixture" });
  const repo = require("../../src/modules/patents/server/repository.ts");
  const ids = Array.from({length:9},(_,i)=>"00000000-0000-0000-0000-00000000000"+i);
  const calls = [];
  t.mock.method(repo,"getPatentComparisonMaterials",async (selected, timeout, sections)=>{
    calls.push([selected, timeout, sections]);
    if (calls.length>1) throw Error("offline");
    return new Map(selected.map(id=>[id,{claims:'[{"text":"供液管道"}]',description:"说明".repeat(400)}]));
  });
  const passages = await patentPassages([...ids,"not-an-id"], undefined, {patentId:ids[0]});
  assert.deepEqual(calls[0],[ids.slice(1,7),800,["claims","description"]]);
  assert.equal(passages.length,6);
  assert.equal(passages[0],"供液管道。"+"说明".repeat(200));
  assert.deepEqual(await patentPassages(ids),[]);
  await assert.rejects(patentPassages(ids,AbortSignal.abort()),{name:"AbortError"});
});

test("新增同领域统计排除原 OR 组", async t => {
  environment(t,{OPENSEARCH_URL:"http://fixture.invalid"});
  t.mock.method(globalThis, "fetch", async (_,opts) => {
    const {aggs} = JSON.parse(opts.body);
    const bool = aggs.additionalInDomain0.filter.bool;
    assert.equal(bool.must_not[0].bool.should.length,2);
    assert.match(JSON.stringify(bool.filter),/H01M/);
    return Response.json({hits:{hits:[],total:{value:200,relation:"eq"}},
      aggregations:Object.fromEntries(Object.keys(aggs).map(key=>[key,{doc_count:key==="additionalInDomain0"?3:key==="together0"?1:5}]))});
  });
  const result = await wordCounts(["冷板"],["液冷板","水冷板"],["H01M"]);
  assert.equal(result.get("冷板").additionalInDomain,3);
  assert.equal(result.get("冷板").additional,4);
});

test("腾讯单项失败保留成功向量，不缓存失败，改变版本后不复用旧向量", async t => {
  environment(t,{...tokenHub,PATENT_EMBEDDING_VERSION:"test-a"});
  const calls = [];
  t.mock.method(globalThis,"fetch",async (_,options)=>{
    const term=JSON.parse(options.body).input[0].text;
    calls.push(term);
    if(term==="坏") return Response.json({}, {status:500});
    return Response.json({data:[{index:0,embedding:Array(4096).fill(1)}]});
  });
  const vectors = await recommendationVectors(["好","好","坏"]);
  assert.equal(vectors.size,1);
  assert.ok(vectors.has("好"));
  await recommendationVectors(["好","坏"]);
  assert.equal(calls.length,3);
  process.env.PATENT_EMBEDDING_VERSION="test-b";
  await recommendationVectors(["好"]);
  assert.equal(calls.length,4);
});

test("腾讯限流时暂停未发出的请求，多路并发受同一上限约束", async t => {
  environment(t,tokenHub);
  let calls=0;
  t.mock.method(globalThis,"fetch",async ()=>{
    calls++;
    await new Promise(r=>setImmediate(r));
    return Response.json({}, {status:429,headers:{"Retry-After":"1"}});
  });
  await Promise.all(["甲","乙"].map(prefix=>recommendationVectors(Array.from({length:12},(_,i)=>prefix+i))));
  assert.ok(calls>0 && calls<=8);
  const prior=calls;
  await recommendationVectors(["丙"]);
  assert.equal(calls,prior);
});
