require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const builder = require("../../src/modules/patent-search/domain/formula-builder.ts");

test("推荐接口区分同义词与同位词，保留上下位词和英文候选", async () => {
  const Module = require("node:module");
  const { RunnableLambda } = require("@langchain/core/runnables");
  const filename = require.resolve("../../src/modules/patent-search/server/services/keyword-recommendation/service.ts");
  const model = RunnableLambda.from(async prompt => {
    assert.match(prompt.toString(), /同义词 similarTerms、同位词 coordinateTerms/);
    return JSON.stringify({
      similarTerms: ["同步电机"], coordinateTerms: ["异步电机", "异步电机", "模型预测控制"],
      upperConcepts: ["交流电动机"], lowerConcepts: ["永磁同步电动机"],
      englishTerms: ["synchronous motor"], abbreviations: ["SM"],
    });
  });
  const load = Module._load;
  Module._load = function (name, ...args) {
    if (name === "@/infrastructure/ai/task-model") return { createStructuredModel: () => model };
    if (name === "@/modules/patent-search/server/preparation-budget") return { preparationCall: fn => fn() };
    if (name === "@langfuse/langchain") return { CallbackHandler: class {} };
    return load.call(this, name, ...args);
  };
  let service;
  try {
    service = require(filename);
  } finally {
    Module._load = load;
    delete require.cache[filename];
  }
  assert.deepEqual(await service.generateKeywords({ coreKeyword: "同步电动机", desiredCount: 10 }), {
    similarTerms: ["同步电机"], coordinateTerms: ["异步电机"],
    upperConcepts: ["交流电动机"], lowerConcepts: ["永磁同步电动机"],
    englishTerms: ["synchronous motor"], abbreviations: ["SM"],
  });
});

test("推荐词连续加入来源 OR 组，独立词 AND，删除后不残留", () => {
  let words = ["物联网", "散热", "工业物联网"];
  let groups = builder.addKeywordExpansion(words, [], "物联网", "工业物联网");
  words.push("万物互联");
  groups = builder.addKeywordExpansion(words, groups, "物联网", "万物互联");
  words.push("电池");
  const formula = builder.buildPatentSearchFormula(words, ["H01M"], groups);
  assert.ok(formula.includes('("物联网" OR "工业物联网" OR "万物互联") AND ("散热") AND ("电池")'));
  words = words.filter(word => word !== "物联网" && word !== "工业物联网");
  assert.ok(!builder.buildPatentSearchFormula(words, [], groups).includes("物联网"));
  assert.ok(builder.buildPatentSearchFormula(words, [], groups).includes('("万物互联") AND ("散热") AND ("电池")'));
});

test("旧编辑器的推荐词可再次点击取消，保留独立关键词和手动输入", async () => {
  let index = 0;
  const state = [];
  const context = { exports: {}, AbortController, async fetch(path, options) {
    assert.equal(path, "/api/report/keyword-recommendation");
    assert.equal(JSON.parse(options.body).coreKeyword, "物联网");
    return { ok: true, json: async () => ({ data: { groups: {
      similarTerms: ["万物互联", "  万物互联 ", "物联网"],
      coordinateTerms: ["互联网"], upperConcepts: ["网络"], lowerConcepts: ["工业物联网", "散热"],
    } } }) };
  }, require(name) {
    if (name === "react") return { useRef: value => ({ current: value }), useEffect() {}, useState(initial) {
      const position = index++;
      if (!(position in state)) state[position] = initial;
      return [state[position], next => { state[position] = next; }];
    } };
    if (name === "react/jsx-runtime") return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
    if (name === "../domain/formula-builder") return builder;
    if (name === "@/shared/utils") return { cn: () => "" };
    if (name === "./ipc-code-editor") return { IpcCodeBadge: "ipc-code-badge", useIpcMeanings: () => ({ descriptions: {}, status: "ready" }) };
    return { Button: "button", Input: "input" };
  } };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/modules/patent-search/components/search-terms-editor.tsx", "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, context);
  const props = {
    keywords: ["物联网", "散热"], keywordGroups: [], ipcCodes: [],
    onKeywordsChange(keywords, keywordGroups) { Object.assign(props, { keywords, keywordGroups }); },
    onIpcCodesChange() {}, onError: assert.fail,
  };
  function render() {
    index = 0;
    const nodes = [];
    function walk(node) {
      if (!node || typeof node !== "object") return;
      nodes.push(node);
      for (const child of [node.props?.children].flat(Infinity)) walk(child);
    }
    walk(context.exports.SearchTermsEditor(props));
    return nodes;
  }
  const field = name => render().find(node => node.props["aria-label"] === name).props;
  const buttons = label => render().filter(node => node.type === "button" &&
    Array.isArray(node.props.children) && node.props.children.includes(label));
  const candidate = label => buttons(label)[0].props;
  const formula = () => builder.buildPatentSearchFormula(props.keywords, [], props.keywordGroups);
  assert.match(JSON.stringify(render()[0]), /语义扩展.*同义词、同位词、上位词和下位词/);
  field("添加检索关键词").onChange({ target: { value: "电池" } });
  await field("获取 物联网 的关联词").onClick();
  assert.equal(field("获取 物联网 的关联词")["aria-expanded"], true);
  assert.equal(buttons("万物互联").length, 1);
  assert.equal(candidate("散热").disabled, true);
  assert.equal(candidate("万物互联")["aria-pressed"], false);
  candidate("万物互联").onClick();
  assert.equal(candidate("万物互联")["aria-pressed"], true);
  assert.equal(candidate("万物互联").disabled, false);
  assert.equal(field("物联网 OR 万物互联").role, "group");
  assert.ok(render().some(node => node.type === "span" && node.props.children === "OR"));
  assert.ok(formula().includes('("物联网" OR "万物互联") AND ("散热")'));
  candidate("互联网").onClick();
  candidate("万物互联").onClick();
  assert.equal(candidate("万物互联")["aria-pressed"], false);
  assert.equal(field("物联网 OR 互联网").role, "group");
  assert.ok(formula().includes('("物联网" OR "互联网") AND ("散热")'));
  candidate("互联网").onClick();
  assert.equal(field("添加检索关键词").value, "电池");
  buttons("添加").at(-1).props.onClick();
  assert.ok(formula().includes('("物联网") AND ("散热") AND ("电池")'));
  await field("获取 物联网 的关联词").onClick();
  assert.equal(field("获取 物联网 的关联词")["aria-expanded"], false);
});
