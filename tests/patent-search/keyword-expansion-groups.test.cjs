require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const builder = require("../../src/modules/patent-search/domain/formula-builder.ts");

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

test("点击推荐词将来源关系传给父组件；手动添加的词不并入 OR 组", () => {
  let index = 0, changes;
  const context = { exports: {}, require(name) {
    if (name === "react") return { useRef: value => ({ current: value }), useEffect() {}, useState(initial) {
      const position = index++;
      return [position === 1 ? "电池" : position === 2 ? "物联网" : position === 3 ? { "同类词": ["万物互联"] } : initial, () => {}];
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
  const words = ["物联网", "散热"];
  const tree = context.exports.SearchTermsEditor({ keywords: words, keywordGroups: [], ipcCodes: [], onKeywordsChange: (keywords, groups) => { changes = { keywords, groups }; }, onIpcCodesChange() {}, onError() {} });
  const nodes = [];
  function walk(node) { if (!node || typeof node !== "object") return; nodes.push(node); for (const child of [node.props?.children].flat(Infinity)) walk(child); }
  walk(tree);
  nodes.find(node => node.type === "button" && Array.isArray(node.props.children) && node.props.children.includes("万物互联")).props.onClick();
  assert.ok(builder.buildPatentSearchFormula(changes.keywords, [], changes.groups).includes('("物联网" OR "万物互联") AND ("散热")'));
  nodes.filter(node => node.type === "button" && Array.isArray(node.props.children) && node.props.children.includes("添加")).at(-1).props.onClick();
  assert.ok(builder.buildPatentSearchFormula(changes.keywords, [], changes.groups).includes('("物联网") AND ("散热") AND ("电池")'));
});
