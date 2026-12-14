require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
require.extensions[".ts"] = (m, f) =>
  m._compile(
    ts.transpileModule(fs.readFileSync(f, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    f,
  );
const {
  chunkPatent,
  selectPatentPassages,
} = require("../../src/modules/qa/server/rag/patent-passages.ts");
const {
  tokenBudget,
  fitTokenBudget,
  boundQaPrompt,
  getQaInputBudget,
} = require("../../src/modules/qa/server/rag/input-budget.ts");

test("分块完整保留原文及字符位置，包括跨段权利要求和Unicode", () => {
  const material = {
    claims:
      "1.一种电池系统，其特征在于：\n" +
      "检测😀电芯".repeat(2000) +
      "\n2.根据权利要求1的系统。",
    description: "技术领域\n实施例\n反馈调节。",
  };
  const chunks = chunkPatent(material);
  for (const section of ["claims", "description"]) {
    const parts = chunks.filter((p) => p.section === section);
    assert.equal(parts.map((p) => p.text).join(""), material[section]);
    for (const p of parts)
      assert.equal(material[section].slice(p.start, p.end), p.text);
  }
  const fitted = fitTokenBudget("😀中", tokenBudget("😀"));
  assert.ok(tokenBudget(fitted) <= tokenBudget("😀"));
  assert.ok(!/[\ud800-\udbff]$/.test(fitted));
});

test("按问题找到4500字符后的实施例，分页能读完所有原文且每页不超预算", () => {
  const material = {
    claims: "1.一种电池。",
    description:
      "常规背景。\n".repeat(1600) + "具体实施例：超声波检测定位裂纹。",
  };
  const selected = selectPatentPassages(
    material,
    "超声波检测如何定位裂纹实施例",
    { budget: 3000 },
  );
  assert.ok(selected.selected.some((p) => p.text.includes("超声波")));
  assert.equal(selected.complete, false);
  const chunks = new Set();
  let cursor = 0;
  for (let count = 0; count < 100; count++) {
    const page = selectPatentPassages(material, "", {
      budget: 3000,
      startChunk: cursor,
    });
    assert.ok(page.tokensEstimate <= 3000);
    for (const p of page.selected) chunks.add(p.chunk);
    if (page.nextChunk === null) break;
    assert.ok(page.nextChunk > cursor);
    cursor = page.nextChunk;
  }
  assert.equal(chunks.size, chunkPatent(material).length);
});

test("短文全量读取，权利要求优先于长说明书", () => {
  const short = {
    claims: "1.反馈检测系统。",
    description: "实施例：根据结果调节。",
  };
  assert.equal(selectPatentPassages(short, "技术方案").complete, true);
  const reading = selectPatentPassages(
    { ...short, description: "背景。".repeat(5000) },
    "核心权利要求是什么",
    { budget: 3000 },
  );
  assert.ok(reading.selected.some((p) => p.section === "claims"));
});

test("核心权利要求从独立项连续读取，不因后段关键词更多跳过前段", () => {
  const reading = selectPatentPassages(
    {
      claims:
        "1.一种系统，其特征在于：" +
        "连续控制机制。".repeat(1500) +
        "核心权利要求保护范围",
      description: "说明书",
    },
    "核心权利要求是什么",
    { budget: 4000 },
  );
  assert.equal(reading.selected[0].start, 0);
  for (let index = 1; index < reading.selected.length; index++)
    assert.equal(
      reading.selected[index].start,
      reading.selected[index - 1].end,
    );
  assert.equal(reading.nextChunk, reading.selected.at(-1).chunk + 1);
});

test("中文请求使用token估算，避免UTF8字节导致正常单专利输入被误拦截", () => {
  const prompt = [
    { role: "system", content: "系统指令".repeat(700) },
    { role: "user", content: "请解释专利117872165的技术方案" },
    { role: "tool", content: "反馈检测机制".repeat(1300) },
  ];
  assert.ok(
    new TextEncoder().encode(JSON.stringify(prompt)).length >
      getQaInputBudget().input,
  );
  assert.ok(tokenBudget(JSON.stringify(prompt)) < getQaInputBudget().input);
  assert.deepEqual(boundQaPrompt(prompt), prompt);
});

test("总输入预算按整轮裁剪，保留当前问题和工具配对，过长当前任务拒绝发送", () => {
  const prompt = [
    { role: "system", content: "当前记忆" },
    { role: "user", content: "旧问题" + "x".repeat(150000) },
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "old" }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "old" }] },
    { role: "user", content: "当前问题" },
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "new" }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "new" }] },
  ];
  const bounded = boundQaPrompt(prompt);
  assert.equal(bounded.length, 4);
  assert.equal(prompt.length, 7);
  assert.ok(tokenBudget(JSON.stringify(bounded)) <= getQaInputBudget().input);
  assert.throws(
    () => boundQaPrompt([{ role: "user", content: "x".repeat(200000) }]),
    /超出问答输入预算/,
  );
});
