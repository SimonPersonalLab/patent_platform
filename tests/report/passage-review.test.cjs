require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { parsePatentFormula } = require("../../src/modules/patent-search/domain/formula.ts");
const { semanticFloor } = require("../../src/modules/patent-search/server/search/vector.ts");
const { explorePatents } = require("../../src/modules/patent-search/server/search/exploration.ts");
const { locatePassage, passageMatcher, reviewedQuery } = require("../../src/modules/patent-search/server/search/passage-review.ts");
const { explorationSnapshotSchema, resultPageSchema } = require("../../src/modules/patent-search/contracts/exploration.ts");
const { featureStrategy, explorationSources } = require("../../src/modules/report/domain/result-sources.ts");
const { ResultSourceFilter, PassageEvidence } = require("../../src/modules/report/components/result-source-filter.tsx");
const matcher = formula => passageMatcher(parsePatentFormula(formula,"FULL"), "");
const locate = (cl, desc="") => locatePassage(matcher("(卡槽 OR 插槽) AND (壳体 OR 机架) AND NOT 光学"),cl,desc);

test("分差独立可调，弱峰值收窄，最低分与更严格的原配置仍有效", () => {
  assert.equal(semanticFloor(.65,{},true),.65);
  assert.equal(semanticFloor(.4,{},false),.65);
  assert.ok(Math.abs(semanticFloor(.9,{},true)-.84)<1e-8);
  assert.ok(semanticFloor(.72,{},true) > .68);
  assert.ok(semanticFloor(.9,{},false) < .8);
  assert.ok(semanticFloor(.9,{ semanticScoreGap:.02 },true) >= .88);
  assert.equal(semanticFloor(.95,{ hybridScoreGap:0 },true),.95);
});

test("只认同一段或明确的依附关系，跨独立项不拼接，排除项和 IPC 不当证据", () => {
  const result = locate("1.一种机架。\n2.根据权利要求1所述的装置包括插槽。");
  assert.equal(result.section, "claim");
  assert.match(result.location,/2.*引用项 1/);
  assert.equal(locate("1.一种壳体。\n2.一种卡槽。").section,"partial");
  assert.equal(locate(JSON.stringify("1.一种壳体。\n2.一种卡槽。")).section,"partial");
  assert.deepEqual(locate(JSON.stringify("1.一种机架。\n2.根据权利要求1所述的装置包括插槽。")),result);
  assert.equal(locate("", JSON.stringify("背景技术\n已有壳体设插槽。\n具体实施方式\n光学元件。")).section, "background");
  assert.equal(locate("光学设备","实施例\n在壳体上开插槽。").section,"description");
  assert.equal(locate("光学","壳体\n插槽").section,"partial");
  assert.equal(locatePassage(matcher('CL="卡槽" AND 壳体'),"","插槽卡槽壳体").section,"partial");
  assert.equal(matcher("B23K AND NOT 夹具"),undefined);
  assert.equal(locate("仅光学"),undefined);
});

test("背景线索单列，在语义模式中不会仅凭分词降低分值", () => {
  const evidence = locate("1.本案壳体。","背景技术\n一种壳体。\n已有插槽。\n实用新型内容\n本案壳体。");
  assert.equal(evidence.section,"background");
  const review = { checked:1, passages:[{id:"1",version:"v",...evidence}] };
  const original = {match_all:{}};
  assert.equal(reviewedQuery(original,review,true),original);
  assert.match(JSON.stringify(reviewedQuery(original,review)),/content_version.*0.25/);
  assert.equal(locate("1.壳体带插槽。","背景技术\n壳体卡槽").section,"claim");
  const ui=renderToStaticMarkup(React.createElement(PassageEvidence,{passage:evidence}));
  assert.match(ui,/背景.*核对本案方案/);
  assert.match(ui,/<details/);
});

const features=["电池","温度"].map((text,i)=>({id:"F"+i,text}));
const routes=features.map(({id,text})=>({id:"r"+id,featureId:id,label:text,purpose:"SEMANTIC",keywords:[text],keywordMatch:"all",ipcCodes:[]}));
const query=featureStrategy({mode:"feature-semantic",features,routes},"OR","电池包的温度监测");
const saved=explorationSnapshotSchema.parse({status:"ready",ranking:2,keyword:1,semantic:2,both:1,
  layers:{main:1,expanded:1},review:{checked:2,passages:[]},
  vectors:[{id:"D0",version:"v",unit:0},{id:"D1",version:"v",unit:2}]});

test("范围切换复用快照，主结果和扩展互补，来源点击和旧记录保持全范围",async()=>{
  const requests=[];
  const deps={config:{textIndex:"text",timeoutMs:1000,evidenceLimit:60},request:async(_,body)=>{
    requests.push(body);
    return {hits:{hits:[],total:{value:0}}};
  }};
  for(const page of [{},{layer:"expanded"},{layer:"all"},{routes:["unit:0:semantic"]}])
    await explorePatents(query,resultPageSchema.parse(page),saved,deps);
  assert.equal(requests.length,4);
  assert.deepEqual(requests[1].post_filter.bool.must_not,[requests[0].post_filter]);
  assert.match(JSON.stringify(requests[0].post_filter),/D1/);
  assert.doesNotMatch(JSON.stringify(requests[0].post_filter),/D0/);
  assert.ok(!requests[2].post_filter && !requests[3].post_filter);
  assert.match(JSON.stringify(requests[3].query),/dis_max/);
  await explorePatents(query,{},{...saved,ranking:undefined,layers:undefined},deps);
  assert.ok(!requests[4].post_filter);
  assert.doesNotMatch(JSON.stringify(requests[4].query),/dis_max/);
  assert.ok(!resultPageSchema.safeParse({layer:"forged"}).success);
});

test("无强证据时提示复核，正文库不可用时继续保留命中",async()=>{
  const html=renderToStaticMarkup(React.createElement(ResultSourceFilter,{sources:explorationSources(query),snapshot:saved,value:{},onChange(){}}));
  assert.match(html,/主结果.*扩展线索.*全部/s);
  assert.match(html,/暂未找到高相关/);
  let requests=0;
  const {searchResult:r}=await explorePatents({...query,exploration:{...query.exploration,mode:"formula"}},{},undefined,{
    config:{textIndex:"text",timeoutMs:500,evidenceLimit:2},
    request:async()=>{
      if(!requests++)throw new Error("evidence timeout");
      return {hits:{total:{value:1},hits:[{_source:{patent_id:"D0"},matched_queries:["lexical"]}]}};
    }
  });
  assert.equal(r.items.length,1);
  assert.equal(r.exploration.review.unavailable,true);
  assert.equal(r.exploration.partial,undefined);
});
