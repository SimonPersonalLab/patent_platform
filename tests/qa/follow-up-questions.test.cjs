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
  extractQaFollowUps,
  selectQaFollowUps,
} = require("../../src/modules/qa/server/rag/follow-up-questions.ts");
const {
  sanitizeQaAnswer,
  publicQaMessages,
} = require("../../src/modules/qa/server/rag/qa-answer.ts");
const questions = [
  "海牙体系与巴黎公约有哪些差异？",
  "通过海牙体系提交申请需要哪些材料？",
  "海牙体系的保护期限如何计算？",
];
test("提取三个相关追问，正文与历史展示均不泄露元数据", () => {
  const text =
    "这是正文。[1]\n<qa_followups>" +
    JSON.stringify(questions) +
    "</qa_followups>";
  assert.deepEqual(extractQaFollowUps(text), {
    answer: "这是正文。[1]",
    questions,
  });
  assert.deepEqual(
    selectQaFollowUps("什么是海牙体系？", "这是正文。", questions),
    questions,
  );
  assert.equal(sanitizeQaAnswer(text), "这是正文。[1]");
  assert.equal(
    publicQaMessages(
      [{ id: "a", role: "assistant", content: text }],
      new Set(["a"]),
    )[0].content,
    "这是正文。[1]",
  );
});
test("推荐去重、长度校验和内部信息过滤；缺少推荐时补齐，寒暄和空回答不展示", () => {
  const result = selectQaFollowUps(questions[0], "答复", [
    questions[0],
    questions[1],
    questions[1],
    42,
    "短",
    "x".repeat(101),
    "请使用 readQaPatentTool 继续查询",
    "请解释[专利1]的技术方案",
    "请读取 e02056be-f433-400d-a80f-d468bbd39c67 信息",
  ]);
  assert.equal(result.length, 3);
  assert.equal(result[0], questions[1]);
  assert.equal(new Set(result).size, 3);
  assert.doesNotMatch(result.join(""), /Tool|e02056be|专利1/);
  assert.deepEqual(selectQaFollowUps("谢谢！", "不客气", questions), []);
  assert.deepEqual(selectQaFollowUps("海牙体系", "", questions), []);
  const fallback = selectQaFollowUps(
    "介绍电池专利",
    "已有摘要",
    [],
    [{ docNumber: "117872165" }, { docNumber: "117691095" }],
  );
  assert.equal(fallback.length, 3);
  assert.match(fallback[2], /117872165.*117691095/);
});
test("格式错误和未闭合附录不进入正文，普通代码及没有附录的回答保持原样", () => {
  assert.deepEqual(extractQaFollowUps("答复\n<qa_followups>not-json"), {
    answer: "答复",
    questions: [],
  });
  assert.deepEqual(
    extractQaFollowUps("答复\n<qa_followups>{}</qa_followups>"),
    { answer: "答复", questions: [] },
  );
  const code =
    "代码示例\n" +
    String.fromCharCode(96).repeat(3) +
    "\n<qa_followups>[1]</qa_followups>\n" +
    String.fromCharCode(96).repeat(3);
  assert.equal(extractQaFollowUps(code).answer, code);
  assert.equal(extractQaFollowUps("普通正文").answer, "普通正文");
});
test("继续问按钮点击传递完整问题，忙碌时禁用，用户消息不展示", () => {
  const vm = require("node:vm");
  const { renderToStaticMarkup } = require("react-dom/server");
  const React = require("react");
  const exports = {};
  const code = ts.transpileModule(
    fs.readFileSync("src/modules/qa/components/chat-message.tsx", "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  vm.runInNewContext(code, {
    exports,
    require(name) {
      if (name === "@/shared/utils")
        return { cn: (...items) => items.filter(Boolean).join(" ") };
      if (name === "react-markdown") return { default: () => null };
      if (name === "remark-gfm") return { default: () => {} };
      if (name === "../../../shared/markdown/citations")
        return { remarkCitationSuperscript: () => {} };
      if (name === "@/modules/patents/components/patent-text")
        return { PatentText: ({ children }) => children };
      return require(name);
    },
  });
  const sent = [];
  const props = {
    message: {
      id: "a",
      role: "assistant",
      content: "答案",
      rag: {
        sources: [],
        patents: [],
        status: "disabled",
        query: "",
        context: "",
        followUpQuestions: questions,
      },
    },
    onAsk: (q) => sent.push(q),
  };
  const tree = exports.ChatMessage(props);
  const buttons = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    if (node.type === "button") buttons.push(node);
    visit(node.props?.children);
  };
  visit(tree);
  assert.equal(buttons.length, 3);
  buttons[1].props.onClick();
  assert.deepEqual(sent, [questions[1]]);
  const html = renderToStaticMarkup(
    React.createElement(exports.ChatMessage, { ...props, busy: true }),
  );
  assert.match(html, /继续问/);
  assert.equal((html.match(/disabled=""/g) || []).length, 3);
  const userHtml = renderToStaticMarkup(
    React.createElement(exports.ChatMessage, {
      ...props,
      message: { ...props.message, role: "user" },
    }),
  );
  assert.doesNotMatch(userHtml, /继续问/);
});
