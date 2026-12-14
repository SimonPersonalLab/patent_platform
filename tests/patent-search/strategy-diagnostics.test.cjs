const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  createRecorder,
  diagnose,
  safeError,
} = require("../../tools/strategy-diagnostics/core.cjs");

function services({ parseError, keywordError, ipcError, agentError } = {}) {
  return {
    parseDisclosureText: async () => {
      if (parseError) throw parseError;
      return {
        inventionName: "电池冷却装置",
        technicalSolution: "控制器调节水泵",
        protectionPoints: "温控关系",
      };
    },
    generatePatentSearchStrategy: async (_input, { run }) => {
      const results = await Promise.allSettled([
        run("extract_keywords", async () => {
          if (keywordError) throw keywordError;
          return ["电池", "水泵"];
        }),
        run("recommend_ipc", async () => {
          if (ipcError) throw ipcError;
          return ["H01M"];
        }),
      ]);
      if (results[0].status === "rejected") throw results[0].reason;
      await run("strategy_agent", async () => {
        if (agentError) throw agentError;
        return {};
      });
      return run("validate_strategy", async () => ({
        keywords: results[0].value,
        ipcCodes: results[1].status === "fulfilled" ? results[1].value : [],
        keywordGroups: [],
      }));
    },
    buildPatentSearchFormula: () => "电池 AND 水泵",
    searchFormulaWorkflowOutputSchema: { parse: (value) => value },
  };
}
async function execute(overrides = {}, live = true) {
  const recorder = createRecorder(() => {});
  let error;
  try {
    await diagnose({
      bytes: Buffer.from("虚构材料"),
      fileName: "synthetic.txt",
      live,
      services: services(overrides),
      recorder,
    });
  } catch (cause) {
    error = cause;
  }
  return recorder.finish(error);
}

test("诊断准确定位栏目解析失败，后续阶段标为未执行", async () => {
  const report = await execute({
    parseError: new SyntaxError("含有私有正文和 API key 的原始模型错误"),
  });
  assert.equal(report.primaryFailure, "parse_sections");
  assert.ok(report.notExecuted.includes("strategy_agent"));
  assert.ok(!JSON.stringify(report).includes("私有正文"));
  assert.equal(report.error.reason, "返回内容不符合 JSON 或字段结构要求");
});
test("策略模型超时定位到具体子步骤，不仅报告整体策略失败", async () => {
  const report = await execute({
    agentError: Object.assign(new Error("timeout"), { name: "TimeoutError" }),
  });
  assert.equal(report.primaryFailure, "strategy_agent");
  assert.ok(report.notExecuted.includes("build_formula"));
});
test("IPC 失败允许降级，关键词失败阻止后续策略模型调用", async () => {
  let report = await execute({
    ipcError: Object.assign(new Error("limit"), { status: 429 }),
  });
  assert.equal(report.status, "degraded");
  assert.equal(report.primaryFailure, null);
  assert.equal(
    report.stages.find((item) => item.stage === "validate_result").status,
    "passed",
  );
  report = await execute({
    keywordError: Object.assign(new Error("missing"), {
      name: "DisclosureKeywordsMissingError",
    }),
  });
  assert.equal(report.primaryFailure, "extract_keywords");
  assert.ok(report.notExecuted.includes("strategy_agent"));
});
test("本地模式不调用任何 AI 服务；总超时记录当前步骤", async () => {
  const report = await execute({ parseError: new Error("不应调用") }, false);
  assert.equal(report.status, "passed");
  assert.equal(report.mode, "local-only");
  assert.ok(report.notExecuted.includes("parse_sections"));
  const recorder = createRecorder(() => {});
  void recorder.run("parse_sections", () => new Promise(() => {}));
  const timeout = recorder.finish(
    Object.assign(new Error("timeout"), { name: "TimeoutError" }),
    true,
  );
  assert.equal(timeout.status, "timeout");
  assert.equal(timeout.primaryFailure, "parse_sections");
});
test("真实命令行本地自检生成报告，参数错误有非零退出码", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "strategy-diagnostic-"));
  try {
    const file = path.join(dir, "report.json");
    const result = spawnSync(
      process.execPath,
      ["tools/strategy-diagnostics/run.cjs", "--sample", "--out", file],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(report.mode, "local-only");
    assert.equal(report.input.sha256.length, 64);
    assert.ok(!JSON.stringify(report).includes("湿度传感器"));
    const bad = spawnSync(
      process.execPath,
      ["tools/strategy-diagnostics/run.cjs", "--file"],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(bad.status, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("错误报告保留字段路径，不带异常原文和堆栈", () => {
  const data = safeError({
    name: "ZodError",
    message: "private-token",
    stack: "private-content",
    issues: [
      { path: ["keywords", 0], code: "invalid_type", received: "secret" },
    ],
  });
  assert.deepEqual(data.fields, [
    { path: ["keywords", 0], code: "invalid_type" },
  ]);
  assert.ok(!JSON.stringify(data).includes("private"));
});
