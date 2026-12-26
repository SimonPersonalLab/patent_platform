const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
require("../helpers/register.cjs");

test("特征页和未打开的编辑卡片都不请求 IPC 释义", t => {
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const ipc = require("../../src/modules/patent-search/components/ipc-code-editor.tsx");
  const { ReportFeatureSearchEditor } = require("../../src/modules/report/components/report-feature-search-editor.tsx");
  const codes = Array.from({ length: 25 }, (_, index) => "H01M10/" + (100 + index));
  const routes = [codes.slice(0, 10), codes.slice(10, 20), codes.slice(20), ["H02K"]].map((ipcCodes, i) => ({
    id: "route-" + i, featureId: "F" + i, purpose: "SEMANTIC", keywords: ["电池"],
    ipcCodes, searchMode: i === 3 ? "keywords" : "keywords_ipc",
  }));
  const plan = { routes, features: routes.map(route => ({ id: route.featureId, text: "电池" })) };
  const requests = [];
  t.mock.method(ipc, "useIpcMeanings", items => {
    requests.push(items);
    return { key: "", descriptions: {}, ancestors: {}, status: "ready" };
  });
  for (const stage of ["features", "queries"]) {
    renderToStaticMarkup(React.createElement(ReportFeatureSearchEditor, { plan, stage, onChange() {} }));
  }
  assert.deepEqual(requests, []);
});

test("在 IPC 页显示分类号和共用的悬停释义，特征证据独立展示", () => {
  const source = ts.createSourceFile("editor.tsx", fs.readFileSync("src/modules/report/components/report-feature-search-editor.tsx", "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const card = ts.createSourceFile("card.tsx", fs.readFileSync("src/modules/report/components/feature-conditions-dialog.tsx", "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const component = card.statements.find(node => node.name?.text === "ConditionEditor");
  const feature = source.statements.find(node => node.name?.text === "FeatureInfo");
  const context = { exports: {}, useRef: () => ({ current: null }), useState: initial => [initial, () => {}], useEffect: () => {},
    ...require("../../src/modules/patent-search/domain/formula-builder.ts"),
    ...require("../../src/modules/patent-search/domain/keyword-scopes.ts"),
    Tabs: "tabs", TabsList: "tabs-list", TabsTrigger: "tabs-trigger", TabsContent: "tabs-content",
    AddTermPopover: "add-term", KeywordFieldTable: "keyword-fields", useIpcMeanings: codes => { assert.deepEqual([...codes], ["H02K1/27"]); return lookup; },
    Textarea: "textarea", Input: "input", Button: "button", ChevronDown: "chevron-down", ReportFeatureFormulaEditor: "formula-editor", FormulaPreview: () => null, IpcCodeBadge: "ipc-code-badge",
    ...require("../../src/modules/report/domain/report-keyword-formula.ts"),
    ReportFeatureEvidence: require("../../src/modules/report/components/report-feature-evidence.tsx").ReportFeatureEvidence,
    require: () => ({ jsx: (type, props) => typeof type === "function" ? type(props) : ({ type, props }), jsxs: (type, props) => typeof type === "function" ? type(props) : ({ type, props }) }),
  };
  vm.runInNewContext(ts.transpileModule(`${component.getText(card)}\n${feature.getText(source)}\nglobalThis.render = ConditionEditor; globalThis.info = FeatureInfo;`, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }, fileName: "component.tsx" }).outputText, context);
  const props = { page: "ipc", route: { keywords: ["电机"], ipcCodes: ["H02K1/27"], formula: "", searchMode: "keywords_ipc" }, feature: { id: "F1", text: "电机" }, displayId: "L2-07-01", onRoute() {}, onText() {}, disabled: false, ipcLookup: { descriptions: { "H02K1/27": "字典原有中文分类名称" }, ancestors: { "H02K1/27": [{ code: "H02K", description: "电机上级释义" }] }, status: "ready" } };
  let lookup = props.ipcLookup;
  const keywordOnly = JSON.stringify(context.render({ ...props, route: { ...props.route, searchMode: "keywords" } }));
  assert.match(keywordOnly, /关键词分组.*查看语义扩展/);
  assert.match(keywordOnly, /IPC 分类号/);
  assert.match(keywordOnly, /checkbox.*限定 IPC H02K1\/27.*"checked":false/);
  const scoped = JSON.stringify(context.render({ ...props, route: { ...props.route,
    keywordScopes: [{ keyword: "电机", fields: ["TI", "AB"] }],
  } }));
  assert.match(scoped, /标题·摘要/);
  assert.doesNotMatch(keywordOnly, /标题·摘要/);
  assert.match(keywordOnly, /IPC 分类号.*ipc-code-badge/);
  assert.doesNotMatch(keywordOnly, /仅 IPC/);
  assert.match(JSON.stringify(context.render(props)), /IPC 分类号/);
  assert.match(JSON.stringify(context.render(props)), /字典原有中文分类名称/);
  assert.match(JSON.stringify(context.render(props)), /电机上级释义/);
  const display = context.info(props);
  const visible = [];
  function visibleText(node) {
    if (typeof node === "string" || typeof node === "number") { visible.push(node); return; }
    if (node && typeof node === "object") for (const child of [node.props?.children].flat(Infinity)) visibleText(child);
  }
  visibleText(display);
  assert.match(visible.join(""), /L2-07-01/);
  assert.doesNotMatch(visible.join(""), /\bF\d+\b/);
  assert.doesNotMatch(JSON.stringify(display), /特征层级（可调整）/);
  assert.match(JSON.stringify(context.render(props)), /限定 IPC H02K1\/27.*"checked":true/);
  lookup = { ancestors: {}, descriptions: {}, status: "ready" };
  assert.match(JSON.stringify(context.render(props)), /"descriptions":\{\},"status":"ready"/);
  lookup = { ancestors: {}, descriptions: {}, status: "error" };
  assert.match(JSON.stringify(context.render(props)), /"status":"error"/);
  const suggestions = JSON.stringify(context.render({ ...props, route: { ...props.route,
    keywordCandidates: [{ term: "电动机", sourceTerm: "电机", relation: "SYNONYM" }],
    suggestedSynonyms: ["驱动电机"], suggestedRelatedTerms: ["驱动系统"],
  } }));
  assert.match(suggestions, /关键词分组/);
  assert.doesNotMatch(suggestions, /关键词拓展|电动机|驱动电机|驱动系统|该特征的关键词/);
  assert.match(suggestions, /ipc-code-badge/);
  const withSource = context.info({ ...props, structured: { sourceStatus: "LOCATED", reviewStatus: "PENDING", originalText: "模型归纳", citations: [{ sourceId: "P1", quote: "文档原句" }], suggestedQuotes: ["未定位文本"] }, sourceBlocks: [{ id: "P1", text: "文档原句", locator: "正文段落1" }] });
  const rendered = JSON.stringify(withSource);
  assert.doesNotMatch(rendered, /模型归纳/);
  assert.match(rendered, /文档原句/);
  assert.match(rendered, /原文依据/);
  assert.doesNotMatch(rendered, /技术特征描述|补充特征内容/);
  assert.doesNotMatch(rendered, /正文段落1/);
  assert.doesNotMatch(rendered, /未定位文本/);
  assert.doesNotMatch(rendered, /确认该特征/);
  const contextual = context.info({ ...props, structured: { sourceStatus: "LOCATED", citations: [{ sourceId: "DISC-0002", quote: "传感器" }, { sourceId: "DISC-0003", quote: "控制器" }] }, sourceBlocks: [
    { id: "DISC-0001", text: "技术背景说明", locator: "段落1" },
    { id: "DISC-0002", text: "传感器采集温度数据并发送结果。", locator: "段落2" },
    { id: "DISC-0003", text: "控制器根据温度调节水泵。", locator: "段落3" },
    { id: "DISC-0004", text: "执行后的运行状态。", locator: "段落4" },
    { id: "DISC-0006", text: "不相邻的其他文本", locator: "段落6" },
  ] });
  const contextualText = JSON.stringify(contextual);
  assert.match(contextualText, /传感器/);
  assert.match(contextualText, /控制器/);
  assert.doesNotMatch(contextualText, /传感器采集温度数据并发送结果|控制器根据温度调节水泵/);
  assert.doesNotMatch(contextualText, /技术背景说明|执行后的运行状态|相邻上下文|DISC-0002|段落2/);
  const empty = JSON.stringify(context.info({ ...props, view: "feature", structured: { citations: [], suggestedQuotes: ["不可视作原文的模型建议"], featureKinds: ["METHOD"], importanceCandidate: "CORE", parameters: [{ name: "帧率", value: "25" }], technicalDetails: { subject: "隐藏的技术主体" } } }));
  assert.match(empty, /暂无引用原文/);
  assert.doesNotMatch(empty, /不可视作原文的模型建议|模型建议类型|模型建议重要性|参数建议|隐藏的技术主体/);
  assert.doesNotMatch(empty, /技术特征描述/);
  const manual = JSON.stringify(context.info({ ...props, view: "feature", structured: { sourceStatus: "USER_SUPPLIED", citations: [] } }));
  assert.match(manual, /补充特征内容/);
});

test("特征直接展示，构思分组不再占据确认页面", () => {
  const source = fs.readFileSync("src/modules/report/components/report-feature-search-editor.tsx", "utf8");
  assert.ok(source.indexOf("技术特征树") < source.indexOf("<FeatureQueryList"));
  assert.doesNotMatch(source, /schemeGroups\.map\(group => <fieldset/);
  assert.doesNotMatch(source, /新增候选构思|删除此构思/);
  assert.ok(source.indexOf("技术特征树") < source.indexOf('{stage !== "features"'));
  assert.doesNotMatch(source, /技术特征之间的关系|关系候选：|删除错误关系/);
  assert.doesNotMatch(source, /选择特征，建立待评价方案|补充公知常识依据|检索参考日/);
});
