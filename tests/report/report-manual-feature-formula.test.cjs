require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  vm = require("node:vm"),
  ts = require("typescript");
const {
  applyReportFormula,
  readReportFormula,
  reportFeatureFormula,
} = require("../../src/modules/report/domain/report-keyword-formula.ts");
const {
  confirmFeatureSearchPlan,
  featurePlanFormula,
} = require("../../src/modules/report/server/feature-search-plan.ts");
const {
  retrieveKeywordFeature,
} = require("../../src/modules/report/server/keyword-feature-retriever.ts");
const {
  getPatentSearchConfig,
} = require("../../src/modules/patent-search/server/search/config.ts");
const {
  isFeatureSearchReady,
} = require("../../src/modules/report/components/report-feature-search-editor.tsx");
const route = () => ({
  id: "feature-F1",
  featureId: "F1",
  purpose: "SEMANTIC",
  label: "特征1",
  keywords: ["旧关键词", "待删除词"],
  keywordMatch: "all",
  ipcCodes: ["H01M"],
  keywordQuery: {
    fields: ["title"],
    terms: ["旧关键词"],
    operator: "all",
    ipcCodes: ["H01M"],
  },
});
const formula = '("电流监测" OR "温度监测") AND NOT "水泵" AND (H02K OR H02P)';
const plan = (r) => ({
  mode: "feature-semantic",
  features: [
    {
      id: "F1",
      text: "电动机状态监测机制",
      importance: "KEY",
      isInnovation: false,
      synonyms: [],
    },
  ],
  routes: [r],
});

test("检索式新增、重命名、删除的关键词及分类号同步回词表，并去重", () => {
  const changed = applyReportFormula(route(), formula);
  assert.deepEqual(changed.keywords, ["电流监测", "温度监测", "水泵"]);
  assert.deepEqual(changed.ipcCodes, ["H02K", "H02P"]);
  assert.equal(changed.keywordQuery, undefined);
  assert.equal(changed.keywordGroups, undefined);
  assert.equal(reportFeatureFormula(changed), formula);
  assert.deepEqual(
    readReportFormula('("新词" OR "新词") AND "漏磁"').keywords,
    ["新词", "漏磁"],
  );
  const deleted = applyReportFormula(changed, '("温度监测")');
  assert.deepEqual(deleted.keywords, ["温度监测"]);
  assert.deepEqual(deleted.ipcCodes, []);
});

test("确认、展示和复制保留手动OR/NOT及括号，未保存草稿阻止下一步", () => {
  const confirmed = confirmFeatureSearchPlan(
    plan({ ...route(), formulaMode: "manual", formula }),
  );
  assert.equal(confirmed.routes[0].formula, formula);
  assert.equal(confirmed.routes[0].keywordQuery, undefined);
  assert.deepEqual(confirmed.routes[0].keywords, [
    "电流监测",
    "温度监测",
    "水泵",
  ]);
  assert.ok(featurePlanFormula(confirmed).includes(formula));
  assert.equal(isFeatureSearchReady(confirmed), true);
  assert.equal(
    isFeatureSearchReady(
      plan({ ...route(), formulaMode: "manual", formula: "" }),
    ),
    false,
  );
  assert.throws(
    () =>
      confirmFeatureSearchPlan(
        plan({ ...route(), formulaMode: "manual", formula: "" }),
      ),
    /检索式/,
  );
});

test("手动语法拒绝缺词、括号错误、过多关键词和非文本非 IPC 字段", () => {
  for (const value of [
    '("电机" AND)',
    '("电机" OR "转子"',
    "(H02K)",
    'PA=("电机")',
    'IPC=电机 AND 转子',
    Array.from({ length: 9 }, (_, i) => `"词${i}"`).join(" OR "),
  ])
    assert.throws(() => readReportFormula(value));
  assert.deepEqual(
    readReportFormula('("AND OR" AND "A=B") AND H02K').keywords,
    ["AND OR", "A=B"],
  );
});

test("后台执行手动布尔树且普通关键词覆盖全文，不额外AND旧词或旧分类号", async () => {
  let query;
  const confirmed = confirmFeatureSearchPlan(
    plan({ ...route(), formulaMode: "manual", formula }),
  );
  await retrieveKeywordFeature(confirmed.routes[0], 20, {
    config: getPatentSearchConfig({ OPENSEARCH_URL: "http://localhost:9200" }),
    request: async (_path, body) => {
      query = body.query;
      return { hits: { hits: [] } };
    },
  });
  const match = (q, terms, ipc) =>
    q.multi_match
      ? terms.includes(q.multi_match.query)
      : q.prefix
        ? ipc.startsWith(q.prefix.ipc_codes)
        : (!q.bool.must || q.bool.must.every((c) => match(c, terms, ipc))) &&
          (!q.bool.should || q.bool.should.some((c) => match(c, terms, ipc))) &&
          (!q.bool.must_not ||
            q.bool.must_not.every((c) => !match(c, terms, ipc)));
  assert.equal(match(query, ["温度监测"], "H02P21/00"), true);
  assert.equal(match(query, ["电流监测", "水泵"], "H02K"), false);
  assert.equal(match(query, ["温度监测"], "H01M"), false);
  assert.doesNotMatch(JSON.stringify(query), /旧关键词|待删除词|H01M/);
  assert.match(JSON.stringify(query), /description_text/);
});

function editor() {
  let index = 0,
    props;
  const states = [],
    refs = [],
    deps = [],
    saved = [],
    lifecycle = [];
  const react = {
    Fragment: "fragment",
    useState(initial) {
      const i = index++;
      if (!(i in states)) states[i] = initial;
      return [
        states[i],
        (value) =>
          (states[i] = typeof value === "function" ? value(states[i]) : value),
      ];
    },
    useRef(initial) {
      const i = index++;
      return (refs[i] ||= { current: initial });
    },
    useEffect(effect, next) {
      const i = index++;
      if (!deps[i] || next.some((v, j) => deps[i][j] !== v)) {
        deps[i] = next;
        effect();
      }
    },
  };
  const context = {
    exports: {},
    requestAnimationFrame: (f) => f(),
    require(name) {
      if (name === "react") return react;
      if (name === "@/shared/ui/alert") return require("../../src/shared/ui/alert.tsx");
      if (name === "react/jsx-runtime")
        return {
          jsx: (type, props) => ({ type, props }),
          jsxs: (type, props) => ({ type, props }),
        };
      if (name.endsWith("formula-operators"))
        return require("../../src/modules/patent-search/domain/formula-operators.ts");
      if (name === "../domain/report-keyword-formula")
        return { readReportFormula };
      return { Button: "button", Input: "input", Textarea: "textarea" };
    },
  };
  vm.runInNewContext(
    ts.transpileModule(
      fs.readFileSync(
        "src/modules/report/components/report-feature-formula-editor.tsx",
        "utf8",
      ),
      {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          jsx: ts.JsxEmit.ReactJSX,
          target: ts.ScriptTarget.ES2022,
        },
      },
    ).outputText,
    context,
  );
  props = {
    formula: '("电机" AND "转子") AND (H02K)',
    label: "L1-01",
    onStart: () => lifecycle.push("start"),
    onSave: (value) => {
      saved.push(applyReportFormula(route(), value));
      props.formula = value;
    },
    onCancel: () => lifecycle.push("cancel"),
  };
  const render = () => {
    index = 0;
    const tree = context.exports.ReportFeatureFormulaEditor(props);
    const nodes = [];
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      nodes.push(node);
      for (const c of [node.props?.children].flat(Infinity)) walk(c);
    };
    walk(tree);
    return nodes;
  };
  return {
    render,
    saved,
    lifecycle,
    button: (nodes, name) =>
      nodes.find((n) => n.type === "button" && n.props.children === name),
  };
}

test("点击修改后才能编辑，保存同步词表，逻辑下拉选择支持OR及AND NOT", () => {
  const e = editor();
  let nodes = e.render();
  assert.equal(nodes.find((n) => n.type === "textarea").props.readOnly, true);
  e.button(nodes, "修改").props.onClick();
  nodes = e.render();
  assert.equal(nodes.find((n) => n.type === "textarea").props.readOnly, false);
  nodes
    .find((n) => n.type === "select")
    .props.onChange({ target: { value: "OR" } });
  nodes = e.render();
  assert.match(
    nodes.find((n) => n.type === "textarea").props.value,
    /"电机" OR "转子"/,
  );
  nodes
    .find((n) => n.type === "textarea")
    .props.onChange({
      target: { value: '("新电机" OR "传感器") AND NOT "水泵" AND H02P' },
    });
  e.button(e.render(), "保存").props.onClick();
  assert.deepEqual(e.saved[0].keywords, ["新电机", "传感器", "水泵"]);
  assert.deepEqual(e.saved[0].ipcCodes, ["H02P"]);
  assert.equal(
    e.render().find((n) => n.type === "textarea").props.readOnly,
    true,
  );
});

test("NOT下拉可修改、恢复，添加排除关键词后保存保留语义", () => {
  const e = editor();
  e.button(e.render(), "修改").props.onClick();
  let nodes = e.render();
  nodes.find(n => n.type === "select").props.onChange({ target: { value: "AND NOT" } });
  nodes = e.render();
  assert.match(nodes.find(n => n.type === "textarea").props.value, /AND NOT/);
  nodes.find(n => n.type === "select").props.onChange({ target: { value: "AND" } });
  nodes = e.render();
  assert.doesNotMatch(nodes.find(n => n.type === "textarea").props.value, /NOT/);
  nodes.filter(n => n.type === "select").at(-1).props.onChange({ target: { value: "AND NOT" } });
  e.render().find(n => n.type === "input").props.onChange({ target: { value: "水泵" } });
  e.button(e.render(), "添加关键词").props.onClick();
  assert.match(e.render().find(n => n.type === "textarea").props.value, /AND NOT "水泵"/);
  e.button(e.render(), "保存").props.onClick();
  assert.ok(e.saved[0].keywords.includes("水泵"));
  assert.match(e.saved[0].formula, /AND NOT "水泵"/);
});

test("添加关键词、选中内容加括号、无效式拒绝保存并可取消", () => {
  const e = editor();
  e.button(e.render(), "修改").props.onClick();
  let nodes = e.render();
  nodes
    .find((n) => n.type === "input")
    .props.onChange({ target: { value: "温度传感器" } });
  e.button(e.render(), "添加关键词").props.onClick();
  nodes = e.render();
  assert.match(
    nodes.find((n) => n.type === "textarea").props.value,
    /AND "温度传感器"/,
  );
  nodes
    .find((n) => n.type === "textarea")
    .props.onSelect({
      currentTarget: {
        selectionStart: 0,
        selectionEnd: nodes.find((n) => n.type === "textarea").props.value
          .length,
      },
    });
  e.button(e.render(), "括号 ( )").props.onClick();
  assert.match(
    e.render().find((n) => n.type === "textarea").props.value,
    /^\(\(/,
  );
  e.render()
    .find((n) => n.type === "textarea")
    .props.onChange({ target: { value: '("电机" AND)' } });
  e.button(e.render(), "保存").props.onClick();
  assert.equal(e.saved.length, 0);
  const { AlertMessage } = require("../../src/shared/ui/alert.tsx");
  const error = e.render().find(n => n.type === AlertMessage);
  assert.ok(error);
  const markup = require("react-dom/server").renderToStaticMarkup(require("react").createElement(error.type, error.props));
  assert.match(markup, /role="alert"/);
  assert.match(markup, /data-tone="error"/);
  e.button(e.render(), "取消").props.onClick();
  assert.deepEqual(e.lifecycle, ["start", "cancel"]);
  assert.equal(
    e.render().find((n) => n.type === "textarea").props.readOnly,
    true,
  );
});
