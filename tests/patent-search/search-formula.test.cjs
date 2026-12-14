require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => {
  module._compile(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText,
    filename,
  );
};
const {
  buildPatentSearchFormula,
  normalizeKeywordGroups,
} = require("../../src/modules/patent-search/domain/formula-builder.ts");
const {
  parsePatentFormula,
  standardizePatentFormula,
} = require("../../src/modules/patent-search/domain/formula.ts");
const keywords = ["电动机", "电机", "非均匀气隙", "石墨烯", "导热涂层"];
const groups = [
  { keywords: ["电动机", "电机"], operator: "OR" },
  { keywords: ["非均匀气隙", "石墨烯", "导热涂层"], operator: "AND" },
];
function matches(node, terms) {
  if (node.type === "term") return terms.includes(node.value);
  if (node.type === "and")
    return matches(node.left, terms) && matches(node.right, terms);
  if (node.type === "or")
    return matches(node.left, terms) || matches(node.right, terms);
  return !matches(node.child, terms);
}

test("同义词括号内 OR，不同概念 AND，材料与结构不能互相替代", () => {
  const formula = buildPatentSearchFormula(keywords, [], groups);
  assert.equal(
    formula,
    '(TIAB-DWPI=(("电动机" OR "电机") AND ("非均匀气隙") AND ("石墨烯") AND ("导热涂层")))',
  );
  const tree = parsePatentFormula(formula);
  assert.equal(matches(tree, ["电机"]), false);
  assert.equal(
    matches(tree, ["电机", "非均匀气隙", "石墨烯", "导热涂层"]),
    true,
  );
  assert.equal(matches(tree, ["电动机", "非均匀气隙", "石墨烯"]), false);
});

test("无字段前缀的表达式识别 IPC 和标题摘要，旧显式字段语法仍可用", () => {
  const tree = parsePatentFormula('(H02K1/00 OR H02K1/27) AND ("电机" OR "电动机")');
  assert.equal(tree.left.left.field, "IPC");
  assert.equal(tree.left.right.field, "IPC");
  assert.equal(tree.right.left.field, "TIAB");
  assert.equal(parsePatentFormula('TIAB="H02K1/00"').field, "TIAB");
  const formula = buildPatentSearchFormula(keywords, ["H02K1/00"], groups);
  assert.match(formula, /^\(TIAB-DWPI=/);
  assert.match(formula, /\)AND\(IPC=\(/);
});

test("标准字段格式支持紧邻中文 AND 及 IPC 大部 OR，且不改变字面量", () => {
  const tree = parsePatentFormula('(TIAB-DWPI=(蓝牙AND扭矩扳手))AND(IPC=(BORFORGORH))');
  assert.equal(matches(tree, ["蓝牙", "扭矩扳手", "B"]), true);
  assert.equal(matches(tree, ["蓝牙", "B"]), false);
  assert.equal(matches(tree, ["蓝牙", "扭矩扳手", "F"]), true);
  assert.equal(parsePatentFormula('TIAB-DWPI="蓝牙AND扭矩扳手"').value, "蓝牙AND扭矩扳手");
});

test("历史式转换为标准字段包装时保留逻辑，跨字段 OR 保持原式", () => {
  const old = '(H02K OR H02M) AND (电机 OR 电动机) AND 磁桥';
  const converted = standardizePatentFormula(old);
  assert.match(converted, /^\(TIAB-DWPI=/);
  for (const terms of [["H02K", "电机", "磁桥"], ["H02M", "电机"], ["电动机", "磁桥"]])
    assert.equal(matches(parsePatentFormula(converted), terms), matches(parsePatentFormula(old), terms));
  const custom = 'TIAB=(电机 OR 转子) OR IPC=H02K';
  assert.equal(standardizePatentFormula(custom), custom);
});

test("新增词参与 AND，删除词不会残留，重复和未知词不会污染检索式", () => {
  const normalized = normalizeKeywordGroups(
    [" 电机 ", "电机", "非均匀气隙", "容错控制"],
    [
      { keywords: ["电动机", "电机", "电机", "未知词"], operator: "OR" },
      { keywords: ["非均匀气隙", "电机"], operator: "AND" },
    ],
  );
  assert.deepEqual(
    normalized.map((group) => group.keywords),
    [["电机"], ["非均匀气隙"], ["容错控制"]],
  );
  const formula = buildPatentSearchFormula(["电机", "容错控制"]);
  assert.equal(matches(parsePatentFormula(formula), ["电机"]), false);
  assert.equal(
    matches(parsePatentFormula(formula), ["电机", "容错控制"]),
    true,
  );
});

test("分类号在 IPC/CPC 范围内 OR，整个分类条件与关键词 AND", () => {
  const formula = buildPatentSearchFormula(
    keywords,
    ["H02K 1/00", "H02K1/00", "H02K1/27"],
    groups,
  );
  const tree = parsePatentFormula(formula);
  const terms = ["电机", "非均匀气隙", "石墨烯", "导热涂层"];
  assert.equal(tree.type, "and");
  assert.equal(matches(tree, terms), false);
  assert.equal(matches(tree, [...terms, "H02K1/27"]), true);
  assert.equal(matches(tree, ["H02K1/27"]), false);
  assert.equal(formula.match(/H02K1\/00/g).length, 1);
});

test("短语、括号和运算符形式的术语作为字面量，不改变布尔结构", () => {
  const terms = ["model predictive control", "电机(永磁)", "AND"];
  const tree = parsePatentFormula(buildPatentSearchFormula(terms));
  assert.equal(matches(tree, terms), true);
  assert.equal(matches(tree, ["model predictive control"]), false);
  assert.throws(() => buildPatentSearchFormula([" "]), /至少保留一个关键词/);
});

// 提取页面/工作流中的真实函数，以便不启动 Next.js 或 Mastra 也能检验拼接入口。
function loadFunction(filename, name) {
  const source = ts.createSourceFile(
    filename,
    fs.readFileSync(filename, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const fn = source.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === name,
  );
  assert.ok(fn, `缺少函数 ${name}`);
  const context = { buildPatentSearchFormula };
  vm.runInNewContext(
    ts.transpileModule(`${fn.getText(source)}; globalThis.result = ${name};`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText,
    context,
  );
  return context.result;
}

test("界面重生成和报告失败备用逻辑都使用相同的 AND 分组规则", () => {
  const buildUI = loadFunction(
    "src/modules/patent-search/components/search-formula-workflow.tsx",
    "buildFormula",
  );
  const buildFallback = loadFunction(
    "src/modules/report/server/workflows/report-workflow.ts",
    "buildFallbackFormula",
  );
  assert.equal(
    buildUI("keywords-only", keywords, [{ code: "H02K" }], groups),
    buildPatentSearchFormula(keywords, [], groups),
  );
  assert.equal(
    buildUI("ipc-keywords", keywords, [{ code: "H02K" }], groups),
    buildPatentSearchFormula(keywords, ["H02K"], groups),
  );
  const fallbackTree = parsePatentFormula(buildFallback(keywords, []));
  assert.equal(matches(fallbackTree, ["电机"]), false);
  assert.equal(matches(fallbackTree, keywords), true);
});

const previousKey = process.env.OPENAI_API_KEY;
process.env.OPENAI_API_KEY ||= "test-key";
const service = require("../../src/modules/patent-search/server/services/search-formula-generation/service.ts");
if (previousKey === undefined) delete process.env.OPENAI_API_KEY;

async function withRelationOutput(output, action) {
  const invoke = service.keywordRelationChain.invoke;
  service.keywordRelationChain.invoke = async () => output;
  try {
    await action();
  } finally {
    service.keywordRelationChain.invoke = invoke;
  }
}

test("生成接口由模型返回分组、程序拼接，format2 不包含分类号", async () => {
  await withRelationOutput(JSON.stringify(groups), async () => {
    const { formula } = await service.generateFormula({
      keywords,
      ipcCodes: ["H02K"],
      outputFormat: "format2",
    });
    assert.equal(formula, buildPatentSearchFormula(keywords, [], groups));
    assert.doesNotMatch(formula, /IPC|CPC/);
  });
});

test("模型限流时按已有关键词生成可编辑检索式，保留 IPC 并明确提示分组降级", async () => {
  const invoke = service.keywordRelationChain.invoke;
  const log = console.error;
  service.keywordRelationChain.invoke = async () => { throw Object.assign(new Error("rate limit"), { status: 429 }); };
  console.error = () => {};
  try {
    const result = await service.generateFormula({ keywords, ipcCodes: ["H02K1/00"], outputFormat: "format1" });
    assert.equal(result.groupingSource, "rules");
    assert.match(result.notice, /模型接口限流/);
    assert.match(result.notice, /未自动合并同义词/);
    assert.equal(result.formula, buildPatentSearchFormula(keywords, ["H02K1/00"]));
    assert.doesNotThrow(() => parsePatentFormula(result.formula));
    const { stream } = await service.streamFormula({ keywords, ipcCodes: [], outputFormat: "format2" });
    let text = "";
    for await (const chunk of stream) text += chunk;
    assert.equal(text, buildPatentSearchFormula(keywords));
  } finally {
    service.keywordRelationChain.invoke = invoke;
    console.error = log;
  }
});

test("模型返回不合法 JSON 时仍保留全部关键词，正常分组仍使用 AI 的 OR 关系", async () => {
  const log = console.error;
  console.error = () => {};
  try {
    await withRelationOutput("不是合法 JSON", async () => {
      const result = await service.generateFormula({ keywords, ipcCodes: [], outputFormat: "format2" });
      assert.equal(result.groupingSource, "rules");
      assert.equal(result.formula, buildPatentSearchFormula(keywords));
    });
    await withRelationOutput(JSON.stringify(groups), async () => {
      const result = await service.generateFormula({ keywords, ipcCodes: [], outputFormat: "format2" });
      assert.equal(result.groupingSource, "ai");
      assert.equal(result.notice, undefined);
      assert.equal(result.formula, buildPatentSearchFormula(keywords, [], groups));
    });
  } finally { console.error = log; }
});

test("流式接口与普通接口使用完全相同的分组和括号规则", async () => {
  await withRelationOutput(
    "```json\n" + JSON.stringify(groups) + "\n```",
    async () => {
      const params = {
        keywords,
        ipcCodes: ["H02K1/00"],
        outputFormat: "format1",
      };
      const { formula } = await service.generateFormula(params);
      const { stream } = await service.streamFormula(params);
      let text = "";
      for await (const chunk of stream) text += chunk;
      assert.equal(text, formula);
      assert.doesNotThrow(() => parsePatentFormula(text));
    },
  );
});

test("语义分组提示明确禁止把相关但独立的概念当作同义词", async () => {
  const prompt = await service.keywordRelationChain.first.format({
    keywords: JSON.stringify(keywords),
  });
  assert.match(prompt, /相关但独立的技术概念必须分为不同组/);
  assert.match(prompt, /不能确认是同义或近义关系时，分别成组使用AND/);
});
