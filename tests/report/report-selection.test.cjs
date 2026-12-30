require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { ChatInput } = require("../../src/modules/qa/components/chat-input.tsx");
const { ReportTools } = require("../../src/modules/report/components/report-tools.tsx");
const { ReportMaterials } = require("../../src/modules/report/components/report-materials.tsx");
const { prepareDirectReport } = require("../../src/modules/report/server/direct-report.ts");
const { ReportPatentSelection } = require("../../src/modules/report/components/report-patent-selection.tsx");
const { parseDocumentSelection } = require("../../src/modules/report/domain/document-selection.ts");

const items = Array.from({ length: 16 }, (_, i) => ({
  id: String(i), title: "电池冷却装置" + i, docNumber: String(123456780 + i), kind: "A",
  applicant: "示例公司", pubDate: "2024-06-06", ipcCodes: ["H01M"],
  abstract: "散热结构", retrievalRouteIds: ["R1:semantic", "R2:keyword"],
}));
const upload = {
  id: "fa463021-0eac-4f86-a702-cc34047d4999", source: "uploaded", fileName: "reference.txt",
  docNumber: "CN123456789A", title: "文献", abstract: "", claims: "", description: "", drawings: "", availableSections: [],
};
test("通用问答仅提供一个检索报告入口，三个并列工具都可直接打开", () => {
  const chat = renderToStaticMarkup(createElement(ChatInput, { mode: "qa", onSend() {} }));
  const nav = chat.match(/<nav[^>]*>(.*?)<\/nav>/s)[1];
  assert.equal((nav.match(/>检索报告</gu) || []).length, 1);
  assert.doesNotMatch(nav, />专利检索<|>检索式生成</);
  assert.match(nav, /专利解析.*专利交底书/);
  for (const value of ["formula", "search", "report"]) {
    const tabs = renderToStaticMarkup(createElement(ReportTools, { value, locked: false }));
    assert.equal((tabs.match(/role="tab"/g) || []).length, 3);
    assert.equal((tabs.match(/aria-selected="true"/g) || []).length, 1);
    assert.match(tabs, /生成检索式.*专利检索.*生成报告/);
    assert.doesNotMatch(tabs, /disabled=""|aria-current="step"/);
  }
});

test("结果可预览、按来源筛选、查看详情、勾选及翻页，未选择时禁止生成", () => {
  const view = renderToStaticMarkup(createElement(ReportPatentSelection, {
    items, state: { generatedFormula: '"电池" AND "冷却"', searchResult: { items, total: 16 } }, ids: [], conversationId: "conversation",
  }));
  assert.doesNotMatch(view, /查看或复制本次检索式|补充专利文献/);
  assert.equal((view.match(/type="checkbox"/g) || []).length, 10);
  assert.match(view, /下一页/);
  assert.match(view, /returnTo=patent-report&amp;conversationId=conversation/);
  assert.match(view, /检索方式.*技术特征.*筛选本次结果.*散热结构.*查看详情/);
  assert.doesNotMatch(view, /命中来源|检索式命中|语义命中|按相关性筛选|含整体方案语义/);
  const submit = /<button[^>]*>(?:(?!<\/button>)[\s\S])*?带入报告(?:(?!<\/button>)[\s\S])*?<\/button>/;
  assert.match(view.match(submit)[0], /disabled=""/);
  const selected = renderToStaticMarkup(createElement(ReportPatentSelection, {
    items, state: { selectedPatentIds: ["14"] }, ids: ["14"], conversationId: "conversation",
  }));
  assert.doesNotMatch(selected.match(submit)[0], /disabled=""/);
  assert.doesNotMatch(selected, /补充专利文献/);
  assert.doesNotMatch(view, /自动开始|无需选择/);
});

test("选择按本次候选校验，允许选择第 11 篇之后的文献或只上传，不得漏传选择或混入无关文献", () => {
  const parse = (selectedPatentIds, uploadedReferences = []) => parseDocumentSelection({ selectedPatentIds, uploadedReferences }, items);
  assert.deepEqual(parse(["14", "1"]).selectedPatentIds, ["14", "1"]);
  assert.deepEqual(parse([], [upload]).selectedPatentIds, []);
  const all = items.map(p => p.id);
  assert.deepEqual(parse(all).selectedPatentIds, all);
  for (const ids of [undefined, [], ["1","1"], ["unknown"]])
    assert.throws(() => parse(ids));
  assert.throws(() => parseDocumentSelection({ selectedPatentIds: ["2"] }, items, true));
  assert.doesNotThrow(() => parseDocumentSelection({
    selectedPatentIds: ["2"], technicalSolution: "一种液冷装置，通过电池进出口温差动态调节泵体转速。",
  }, items, true));
});

test("只填写公开号也保留检索条件，生成报告前再补方案", () => {
  const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");
  const state = { manualSearch: { docNumber: "CN212485369U" }, selectedPatentIds: ["1"], disclosure: { technicalSolution: "" } };
  const view = renderToStaticMarkup(createElement(ReportPatentSelection, {
    items, state, ids: ["1"], conversationId: "conversation",
  }));
  assert.match(view, /公开号 CN212485369U/);
  assert.doesNotMatch(view, /待比对的技术方案|生成检索报告/);
  const materials = renderToStaticMarkup(createElement(ReportMaterials, {solution:"",selected:[items[1]],uploads:[],numbers:""}));
  assert.match(materials, /待比对的技术方案/);
  assert.match(materials.match(/<button[^>]*>(?:(?!<\/button>)[\s\S])*?生成检索报告<\/button>/)[0], /disabled=""/);
  assert.equal(buildReportData(state).generatedFormula, "公开号 CN212485369U");
});

const technicalSolution = "对电池包温升进行检测，并根据温差调整冷却流量的技术方案。";
test("跨页带入和直接提交公开号均保留超过十篇的报告文献", async () => {
  const { prepareSelectedReferences } = require("../../src/modules/report/server/direct-report.ts");
  const { reportWorkflowContextSchema } = require("../../src/modules/report/contracts.ts");
  const publicationNumbers = items.map(item => "CN" + item.docNumber + item.kind);
  const lookup = async ({ docNumber }) => ({ items: [items[publicationNumbers.indexOf(docNumber)]] });
  const selected = await prepareSelectedReferences({
    selectedPatentIds: ["0"], publicationNumbers: publicationNumbers.slice(1), technicalSolution,
  }, { searchResult: { items: [items[0]] }, manualSearch: {} }, lookup);
  assert.deepEqual(selected.selectedPatentIds, items.map(item => item.id));
  assert.equal(reportWorkflowContextSchema.shape.additionalPatents.parse(selected.additionalPatents).length, 15);
  const direct = await prepareDirectReport({ technicalSolution, publicationNumbers }, lookup);
  assert.deepEqual(direct.directReferences.selectedPatentIds, selected.selectedPatentIds);
  assert.equal(direct.directReferences.searchResult.limit, items.length);
});

test("单独出报告只用上传件时无需检索，预览和结论标明指定文献范围", async () => {
  const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");
  const { buildReportConclusionInput } = require("../../src/modules/report/domain/conclusion.ts");
  const prepared = await prepareDirectReport({technicalSolution, publicationNumbers:[], uploadedReferences:[upload]}, () => assert.fail("不得检索"));
  const state = { ...prepared.directReferences, disclosure:prepared.disclosure, directReport:true };
  assert.deepEqual(state.selectedPatentIds, []);
  assert.equal(state.uploadedReferences.length,1);
  assert.match(buildReportData(state).generatedFormula,/指定文献/);
  assert.match(buildReportConclusionInput(state).searchResults,/指定的 1 件文献/);
  assert.doesNotMatch(buildReportConclusionInput(state).searchResults,/共检索到/);
});

test("直接按公开号出报告仅接受唯一匹配，去重并校验技术方案",async()=>{
  const requests=[];
  const lookup=async({docNumber})=>{requests.push(docNumber);return {items:[items[0]]};};
  const input={technicalSolution,publicationNumbers:["CN123456780A"]};
  const prepared=await prepareDirectReport(input,lookup);
  assert.deepEqual(requests,input.publicationNumbers);
  assert.deepEqual(prepared.directReferences.selectedPatentIds,["0"]);
  await assert.rejects(prepareDirectReport({...input,publicationNumbers:[]},lookup));
  await assert.rejects(prepareDirectReport({...input,technicalSolution:"过短"},lookup));
  await assert.rejects(prepareDirectReport({...input,publicationNumbers:["电池"]},lookup),/公开号/);
  await assert.rejects(prepareDirectReport(input,async()=>({items:[]})),/未找到/);
  await assert.rejects(prepareDirectReport(input,async()=>({items:items.slice(0,2)})),/多个版本/);
  await assert.rejects(prepareDirectReport({...input,publicationNumbers:["CN123456780A","123456780A"]},lookup),/重复/);
});

test("勾选与指定公开号可合并，拒绝伪造的候选和重复文献",async()=>{
  const { prepareSelectedReferences } = require("../../src/modules/report/server/direct-report.ts");
  const state = { searchResult: { items: items.slice(0, 2) } };
  const lookup = async () => ({ items: [items[2]] });
  const form = { selectedPatentIds:["0"], publicationNumbers:["CN123456782A"], additionalPatents:[items[3]] };
  const result = await prepareSelectedReferences(form,state,lookup);
  assert.deepEqual(result.selectedPatentIds, ["0","2"]);
  assert.deepEqual(result.additionalPatents.map(p => p.id), ["2"]);
  await assert.rejects(prepareSelectedReferences({...form,selectedPatentIds:["3"]},state,lookup));
  await assert.rejects(prepareSelectedReferences(form,state,async()=>({items:[items[0]]})), /重复/);
  const existing = await prepareSelectedReferences(form,state,async()=>({items:[items[1]]}));
  assert.deepEqual(existing.additionalPatents, []);
  assert.deepEqual(existing.selectedPatentIds, ["0","1"]);
});
