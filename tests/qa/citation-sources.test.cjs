require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) =>
  module._compile(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    filename,
  );
const {
  completeCitationSources,
  renumberQaCitations: renumberPatentCitations,
  restoreCitationSources,
  scopeQaPatentEvidence,
} = require("../../src/modules/qa/server/rag/citation-sources.ts");
const { QaEvidenceSession } = require("../../src/modules/qa/server/rag/patent-qa.ts");
const empty = () => ({
  status: "disabled",
  query: "",
  context: "",
  sources: [],
  patents: [],
});
const patent = (id, number) => ({
  id,
  number,
  docNumber: `11787216${id}`,
  title: `专利资料${id}`,
  applicant: "申请人",
  pubDate: "2024-01-01",
  abstract: "真实摘要",
  material: "原始权利要求片段",
});
const prior = () => ({
  ...empty(),
  turnNumber: 1,
  patents: [patent("5", 1), patent("6", 2)],
});
test("表格中用行内代码标记的公开号仍能匹配已取得的来源", () => {
  const evidence = patent("5", 1);
  const result = completeCitationSources("| 公开号 |\n| --- |\n| `CN117872165U` |", {
    ...empty(), patents: [evidence],
  });
  assert.deepEqual(result.patents, [evidence]);
});
const source = (id, number) => ({
  id,
  number,
  knowledgeBaseId: "kb",
  knowledgeId: "doc",
  title: "申请材料规范",
  content: "原始资料片段",
  score: 1,
});

test("按正文首次引注顺序连续重编号，同时替换重复引注且不改变检索数组", () => {
  const patents = [patent("8", 8), patent("10", 10), patent("2", 2), patent("1", 1)];
  const answer = "技术比较[专利8][专利10][专利2][专利1]，再次引用[专利8]。";
  const normalized = renumberPatentCitations(answer, completeCitationSources(answer, { ...empty(), patents }));
  assert.equal(normalized.answer, "技术比较[专利1][专利2][专利3][专利4]，再次引用[专利1]。");
  assert.deepEqual(normalized.result.patents.map((p) => p.number), [1, 2, 3, 4]);
  assert.deepEqual(normalized.result.patents.map((p) => p.id), ["8", "10", "2", "1"]);
  assert.deepEqual(patents.map((p) => p.number), [8, 10, 2, 1]);
  const withoutMarkers = [patents[1], patents[3], patents[0], patents[2]].map((p) => p.docNumber).join("、");
  const unmarked = renumberPatentCitations(withoutMarkers, completeCitationSources(withoutMarkers, { ...empty(), patents }));
  assert.deepEqual(unmarked.result.patents.map((p) => p.id), ["10", "1", "8", "2"]);
});

test("重编号保留知识库引注及代码链接，多编号和历史展示保持一致且可重复执行", () => {
  const data = { ...empty(), patents: [patent("8", 8), patent("2", 2)], sources: [source("s", 2)] };
  const answer = "资料[2]。代码`[专利2]`、[专利2](https://example.com)、[专利2][ref]。方案[专利8、2]及[发明8]。\n```\n[专利2]\n```";
  const normalized = renumberPatentCitations(answer, data);
  assert.equal(normalized.answer, answer.replace("资料[2]", "资料[1]").replace("[专利8、2]", "[专利1,2]").replace("[发明8]", "[发明1]"));
  assert.deepEqual(renumberPatentCitations(normalized.answer, normalized.result), normalized);
  const restored = restoreCitationSources([{ id: "a", role: "assistant", content: "甲[专利8]乙[专利2]甲[专利8]" }], { a: data });
  assert.equal(restored.a.fallbackAnswer, "甲[专利1]乙[专利2]甲[专利1]");
  assert.deepEqual(restored.a.patents.map((p) => p.id), ["8", "2"]);
  const mixed = renumberPatentCitations("术语[2]，方案[2,8]。", data);
  assert.equal(mixed.answer, "术语[1]，方案[1][专利1]。");
  assert.equal(mixed.result.patents[0].id, "8");
});

test("截图中的第二轮追问未调用工具，也必须附上引用专利的名称、号码及原始片段", () => {
  const result = completeCitationSources(
    "该专利的核心权利要求为……[专利1]",
    { ...empty(), question: "该专利核心权利要求是什么", turnNumber: 2 },
    prior(),
  );
  assert.equal(result.patents.length, 1);
  assert.equal(result.patents[0].docNumber, "117872165");
  assert.equal(result.patents[0].material, "原始权利要求片段");
  assert.equal(result.turnNumber, 2);
  assert.equal(result.inheritedSources, true);
});

test("知识库按首次引用连续编号，重复引用和历史恢复一致，原始来源不改动", () => {
  const sources = [source("a", 1), source("b", 3), source("c", 4)];
  const data = { ...empty(), sources };
  const answer = "海牙体系[3]，优先权[1][3]，其他途径[4]。代码`[1]`。";
  const normalized = renumberPatentCitations(answer, completeCitationSources(answer, data));
  assert.equal(normalized.answer, "海牙体系[1]，优先权[2][1]，其他途径[3]。代码`[1]`。");
  assert.deepEqual(normalized.result.sources.map((s) => [s.id, s.number]), [["b", 1], ["a", 2], ["c", 3]]);
  assert.deepEqual(sources.map((s) => s.number), [1, 3, 4]);
  assert.deepEqual(renumberPatentCitations(normalized.answer, normalized.result), normalized);
  const restored = restoreCitationSources([{ id: "a", role: "assistant", content: answer }], { a: data });
  assert.equal(restored.a.fallbackAnswer, normalized.answer);
  assert.deepEqual(restored.a.sources, normalized.result.sources);
});

test("当前证据优先，逐轮只保留实际引用的来源，编号不随列表过滤而改变", () => {
  const result = completeCitationSources(
    "这件专利采用……[专利2]",
    { ...empty(), patents: [patent("7", 2), patent("8", 3)] },
    prior(),
  );
  assert.equal(result.patents.length, 1);
  assert.equal(result.patents[0].id, "7");
  assert.equal(result.patents[0].number, 2);
});

test("最终引用筛选不删除本轮检索候选，保留未引用结果供展开核对", () => {
  const candidates = [patent("5", 1), patent("6", 2)];
  const result = completeCitationSources("分析[专利1]", {
    ...empty(),
    patents: candidates,
    retrievedPatents: candidates,
  });
  assert.equal(result.patents.length, 1);
  assert.equal(result.retrievedPatents.length, 2);
});

test("历史知识库引用、裸数字引用和发明编号同样可恢复，代码块中的编号忽略", () => {
  const before = { ...prior(), sources: [source("s1", 1), source("s2", 2)] };
  const result = completeCitationSources(
    "该资料说明……[1,2]，专利方案见[发明1]。`[专利2]`",
    { ...empty(), question: "该资料具体说明什么" },
    before,
  );
  assert.deepEqual(
    result.sources.map((item) => item.number),
    [1, 2],
  );
  assert.equal(result.patents.length, 1);
  assert.equal(result.status, "ready");
});

test("无法核对的引用明确提示；换话题时不能把上轮无关专利当作新来源", () => {
  const missing = completeCitationSources("内容[专利9]", empty(), prior());
  assert.equal(missing.patents.length, 0);
  assert.match(missing.notices[0], /未找到可核对的来源/);
  const unrelated = completeCitationSources(
    "法国首都是巴黎[专利1]",
    { ...empty(), question: "法国首都是哪里" },
    prior(),
  );
  assert.equal(unrelated.patents.length, 0);
  const anotherRound = completeCitationSources(
    "专利117872165的方案[专利1]",
    { ...empty(), question: "第三轮第一件专利的方案是什么" },
    prior(),
  );
  assert.equal(anotherRound.patents.length, 0);
});

test("刷新旧对话可按消息顺序补回第二轮、第三轮缺失的来源", () => {
  const records = { a1: prior(), a2: { ...empty(), turnNumber: 2 } };
  const messages = [
    { id: "u1", role: "user", content: "解释专利117872165" },
    { id: "a1", role: "assistant", content: "专利117872165的方案[专利1]" },
    { id: "u2", role: "user", content: "该专利核心权利要求是什么" },
    {
      id: "a2",
      role: "assistant",
      content: { parts: [{ type: "text", text: "核心权利要求[专利1]" }] },
    },
    { id: "u3", role: "user", content: "它的创新点是什么" },
    { id: "a3", role: "assistant", content: "创新点[专利1]" },
  ];
  const restored = restoreCitationSources(messages, records);
  assert.equal(restored.a2.patents[0].id, "5");
  assert.equal(restored.a3.patents[0].material, "原始权利要求片段");
  assert.equal(restored.a2.turnNumber, 2);
  assert.equal(records.a2.patents.length, 0);
  assert.equal(
    restoreCitationSources(messages.slice(2), {}).a2?.patents.length || 0,
    0,
  );
});

test("沿用非连续编号后再次检索不能产生重复编号", async () => {
  const deps = {
    search: async () => ({
      total: 1,
      items: [{ ...patent("8", 0), kind: "B", ipcCodes: [], appDate: "" }],
      limit: 5,
      offset: 0,
    }),
    materials: async () => new Map(),
    knowledge: async () => ({
      ...empty(),
      status: "ready",
      sources: [source("new", 1)],
    }),
  };
  const session = new QaEvidenceSession(deps, [], [], () => {});
  session.inheritEvidence({
    ...empty(),
    patents: [patent("5", 2)],
    sources: [source("old", 4)],
  });
  await session.search({ keywords: ["电池"] });
  await session.knowledge("继续查阅资料");
  assert.deepEqual(
    session.result.patents.map((item) => item.number),
    [2, 3],
  );
  assert.deepEqual(
    session.result.sources.map((item) => item.number),
    [4, 5],
  );
});

test("独立评估其创新性沿用用户明确的两件，不扩大到上轮全部候选", () => {
  const before = { ...prior(), patents: [...prior().patents, patent("7", 3)] };
  const scoped = scopeQaPatentEvidence(
    "独立评估其创新性和应用价值。",
    [
      { role: "user", content: "比较专利117872165与117872166" },
      { role: "user", content: "继续获取" },
    ],
    before,
  );
  assert.deepEqual(
    scoped.patents.map((p) => p.docNumber),
    ["117872165", "117872166"],
  );
});

test("回答无编号但明确分析两件时，不把十件宽泛候选当引用；旧对话刷新也可恢复", () => {
  const wrong = Array.from({ length: 10 }, (_, i) => ({
    ...patent(`wrong${i}`, i + 1),
    docNumber: `1141679${String(i).padStart(2, "0")}`,
  }));
  const answer = "专利117872165创新性评估；专利117872166应用价值评估。";
  const current = {
    ...empty(),
    question: "独立评估其创新性和应用价值。",
    patents: wrong,
  };
  const result = completeCitationSources(answer, current, prior());
  assert.deepEqual(
    result.patents.map((p) => p.docNumber),
    ["117872165", "117872166"],
  );
  assert.equal(
    completeCitationSources("这是一般性建议。", current).patents.length,
    0,
  );
  const records = { a1: prior(), a2: current };
  const restored = restoreCitationSources(
    [
      { id: "a1", role: "assistant", content: "只解释专利117872165。" },
      { role: "user", content: current.question },
      { id: "a2", role: "assistant", content: answer },
    ],
    records,
  );
  assert.equal(restored.a2.patents.length, 2);
  assert.equal(records.a2.patents.length, 10);
});
