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
  isClosingOnlyAnswer,
  createQaTaskProcessor,
  buildEvidenceAnswer,
  sanitizeQaAnswer,
  publicQaMessages,
} = require("../../src/modules/qa/server/rag/qa-answer.ts");
const question = "请解释专利117872165的技术方案。";
test("去掉附加的证据范围说明，保留名词解释、引用及具体资料缺失说明", () => {
  const answer = "BP 可指反向传播，具体含义取决于使用领域。[1]";
  assert.equal(sanitizeQaAnswer(answer + "\n\n**证据范围说明：** 本次知识库检索执行失败，未取得术语定义类资料，因此上述一般含义属于公开技术常识，不能作为公司术语规范引用。"), answer);
  const limitation = "现有资料没有给出该专利的具体计算公式，暂时无法解释公式推导。[专利1]";
  assert.equal(sanitizeQaAnswer(limitation), limitation);
  assert.equal(publicQaMessages([
    { id: "answer", role: "assistant", content: answer + "\n证据范围说明：本次知识库检索执行失败。" },
  ], new Set(["answer"]))[0].content, answer);
});
test("过滤截图中的执行计划及混入正文的推理标签，保留技术答复", () => {
  const answer = '基于三件专利，以下是技术对比。\n检测仪测量电压与电量。[专利1]';
  assert.equal(sanitizeQaAnswer([
    '我来为您检索本地专利库中关于汽车电池检测技术的相关专利。',
    '对了，还要注意，我需要把核心专利读一遍，看有没有和漏液和电芯温度相关的描述。请对下面的专利进行筛选并精读核心专利。',
    ']', answer,
  ].join('\n')), answer);
  assert.equal(sanitizeQaAnswer('<think>内部分析\n读取资料</think>\n' + answer), answer);
  assert.equal(sanitizeQaAnswer(answer + '\n<analysis>未完成的内部分析'), answer);
  assert.equal(sanitizeQaAnswer('温度检测需要读取传感器数据。[专利1]'), '温度检测需要读取传感器数据。[专利1]');
});
const rag = () => ({
  status: "disabled",
  query: "",
  context: "",
  sources: [],
  patents: [
    {
      id: "one",
      number: 1,
      docNumber: "117872165",
      title: "固态电池性能测试系统",
      applicant: "测试",
      pubDate: "",
      abstract: "根据反馈调整电学和物理测试任务比例。",
      material: "权利要求：性能测试分配单元根据反馈调整检测比例。",
    },
  ],
});

test("截图中的结束语不能当作解释任务完成，真实技术回答和正常寒暄不误拦截", () => {
  assert.equal(
    isClosingOnlyAnswer(
      question,
      "请问还有其他问题需要帮助吗？例如关于这篇专利的其他技术细节、相关领域的专利检索，或者其他专利申请方面的问题？",
    ),
    true,
  );
  assert.equal(
    isClosingOnlyAnswer(
      question,
      "您好！有什么专利相关的问题需要我帮您解答吗？",
    ),
    true,
  );
  assert.equal(
    isClosingOnlyAnswer(question, "已找到专利，让我读取完整技术方案。"),
    true,
  );
  assert.equal(
    isClosingOnlyAnswer(
      question,
      "该系统根据测试结果调整电学与物理检测的任务比例，形成反馈闭环。[专利1]",
    ),
    false,
  );
  assert.equal(
    isClosingOnlyAnswer("你好", "您好！有什么问题需要帮助？"),
    false,
  );
});

test("在最终模型请求中保留当前用户问题、工具结果和最新证据，不写入重复历史消息", () => {
  const evidence = rag();
  const processor = createQaTaskProcessor(question, () => evidence);
  const prompt = [
    { role: "system", content: "旧摘要：上轮任务已完成，可以结束。" },
    {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: "t1", toolName: "read" }],
    },
    {
      role: "tool",
      content: [{ type: "tool-result", toolCallId: "t1", result: {} }],
    },
  ];
  const first = processor.processLLMRequest({ prompt });
  assert.equal(prompt.length, 3);
  assert.equal(first.prompt.length, 4);
  assert.deepEqual(first.prompt.slice(0, 3), prompt);
  assert.match(first.prompt.at(-1).content, /请解释专利117872165的技术方案/);
  assert.match(first.prompt.at(-1).content, /当前这轮用户问题尚待回答/);
  evidence.patents[0].material = "工具新返回的正文";
  assert.match(
    processor.processLLMRequest({ prompt }).prompt.at(-1).content,
    /工具新返回的正文/,
  );
});

test("异常回答兜底只提供实际证据，不把资料摘录冒充完整解读", () => {
  const answer = buildEvidenceAnswer(question, rag());
  assert.match(answer, /调整检测比例/);
  assert.match(answer, /\[专利1\]/);
  assert.match(answer, /模型未完成所要求的解读/);
  assert.match(answer, /资料摘录/);
  assert.doesNotMatch(answer, /还有其他问题/);
  assert.equal(
    isClosingOnlyAnswer("谢谢你的解释", "如需进一步帮助请告诉我。"),
    false,
  );
  const sourcesOnly = buildEvidenceAnswer("申请需要哪些材料", {
    ...rag(),
    patents: [],
    sources: [
      { number: 1, title: "申请规范", content: "须准备请求书和说明书。" },
    ],
  });
  assert.match(sourcesOnly, /请求书和说明书/);
  assert.match(sourcesOnly, /\[1\]/);
});

test("最终模型输入超预算时保留明确错误，供流式包装之后展示", () => {
  let captured;
  const processor = createQaTaskProcessor(
    question,
    rag,
    (error) => (captured = error),
  );
  assert.throws(
    () =>
      processor.processLLMRequest({
        prompt: [{ role: "user", content: "中文".repeat(30000) }],
      }),
    /超出问答输入预算/,
  );
  assert.equal(captured.code, "qa_input_budget_exceeded");
});

test("最终模型请求直接约束公用答复，不输出UUID、工具参数或调用过程", () => {
  const result = createQaTaskProcessor(question, rag).processLLMRequest({
    prompt: [],
  });
  assert.match(result.prompt.at(-1).content, /内部UUID/);
  assert.match(
    result.prompt.at(-1).content,
    /一般介绍、列举专利或概览只依据标题和摘要/,
  );
});

test("截图中的ID映射和工具运行叙述被清理，保留技术结论、公开号、数值和表格", () => {
  const text =
    "CN220447829 → id: e02056be-f433-400d-a80f-d468bbd39c67\n工具限制：每次最多两件。我先调用 readQaPatentTool。\n累计3次工具调用。\n我先读取第三件专利的权利要求。\n\n## 三件专利权利要求对比\n| 专利 | 核心特征 |\n|---|---|\n| CN220447829 | 每次最多两件电芯，电压5.5V [专利1] |\n\n基于权利要求，该装置通过反馈调节检测比例。";
  const safe = sanitizeQaAnswer(text);
  assert.doesNotMatch(safe, /e02056be|readQaPatentTool|工具限制|累计3|我先/);
  assert.match(safe, /CN220447829/);
  assert.match(safe, /每次最多两件电芯/);
  assert.match(safe, /5\.5V \[专利1\]/);
  assert.match(safe, /反馈调节/);
});

test("刷新历史仅呈现最终答复，原始工具元数据和用户消息不改动", () => {
  const messages = [
    { id: "u", role: "user", content: question },
    {
      id: "step",
      role: "assistant",
      content: {
        parts: [
          { type: "text", text: "我先读取正文。" },
          {
            type: "tool-invocation",
            toolInvocation: { toolName: "readQaPatentTool" },
          },
        ],
      },
    },
    {
      id: "final",
      role: "assistant",
      content: {
        parts: [
          {
            type: "text",
            text: "CN220447829 → id: e02056be-f433-400d-a80f-d468bbd39c67\n技术方案采用反馈控制。[专利1]",
          },
        ],
      },
    },
  ];
  const displayed = publicQaMessages(messages, new Set(["final"]));
  assert.deepEqual(
    displayed.map((m) => m.id),
    ["u", "final"],
  );
  assert.match(displayed[1].content.parts.at(-1).text, /反馈控制/);
  assert.doesNotMatch(displayed[1].content.parts.at(-1).text, /e02056be/);
  assert.equal(
    messages[1].content.parts[1].toolInvocation.toolName,
    "readQaPatentTool",
  );
  assert.match(messages[2].content.parts[0].text, /e02056be/);
});
