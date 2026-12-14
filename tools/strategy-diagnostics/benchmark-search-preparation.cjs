#!/usr/bin/env node
// 正式保留的可复用基准工具：仅发送内置虚构材料，不执行专利检索或写业务数据库。
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const root = path.resolve(__dirname, "../..");
const { safeError } = require("./core.cjs");
require("../../tests/helpers/register.cjs");

async function main() {
  const args = process.argv.slice(2);
  const arg = (name, fallback) =>
    args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
  const method = arg("--method", "current");
  if (!args.includes("--live") || !["current", "both"].includes(method)) {
    console.log(
      "仅测虚构材料：node tools/strategy-diagnostics/benchmark-search-preparation.cjs --live [--method both --baseline-parse 路径.ts --baseline-strategy 路径.ts] [--rounds 2] [--out 报告.json]",
    );
    return;
  }
  const rounds = Number(arg("--rounds", "1"));
  const pauseMs = Number(arg("--pause-ms", "30000"));
  if (!Number.isInteger(pauseMs) || pauseMs < 0 || pauseMs > 60000)
    throw new Error("pause-ms 必须为0—60000");
  const selectedSamples = arg("--samples", "").split(",").filter(Boolean);
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 3)
    throw new Error("rounds 必须为 1—3");
  const out = path.resolve(
    arg("--out", "output/diagnostics/search-preparation-comparison.json"),
  );
  if (!out.endsWith(".json")) throw new Error("报告必须为 JSON 文件");
  const nextRoot = path.dirname(require.resolve("next/package.json"));
  require(require.resolve("@next/env", { paths: [nextRoot] })).loadEnvConfig(
    root,
    process.env.NODE_ENV !== "production",
    { info() {}, error() {} },
  );
  let calls = [],
    mode = "current";
  const { ChatOpenAI } = require("@langchain/openai");
  const invoke = ChatOpenAI.prototype.invoke;
  ChatOpenAI.prototype.invoke = async function (...args) {
    const item = { kind: "structured-model", ms: 0 },
      start = performance.now();
    calls.push(item);
    try {
      const response = await invoke.apply(this, args);
      item.outputCharacters = JSON.stringify(response.content).length;
      return response;
    } catch (error) {
      item.error = safeError(error);
      item.causeCode = error.cause?.code;
      item.missingKey = /api.key.*(?:missing|empty|provide|set)/i.test(
        error.message,
      );
      item.errorType = error.name;
      item.httpStatus = error.status;
      item.timeout = /timeout|abort/i.test(error.name + error.message);
      throw error;
    } finally {
      item.ms = Math.round(performance.now() - start);
    }
  };
  const currentParser = require(
    path.join(
      root,
      "src/modules/disclosure/server/services/disclosure-parse/service.ts",
    ),
  );
  const baselineParser =
    method === "both" ? require(path.resolve(arg("--baseline-parse"))) : null;
  const oldLoad = Module._load;
  Module._load = function (name, ...rest) {
    if (
      name ===
        "@/modules/disclosure/server/services/disclosure-parse/service" &&
      mode === "baseline"
    )
      return baselineParser;
    if (name.endsWith("infrastructure/ai/memory"))
      return { patentMemory: undefined };
    return oldLoad.call(this, name, ...rest);
  };
  mode = "baseline";
  const baselineStrategy =
    method === "both"
      ? require(path.resolve(arg("--baseline-strategy")))
      : null;
  mode = "current";
  const currentStrategy = require(
    path.join(
      root,
      "src/modules/patent-search/server/search-strategy/service.ts",
    ),
  );
  const agent = require(
    path.join(
      root,
      "src/modules/patent-search/server/agents/search-formula-agent.ts",
    ),
  ).searchFormulaAgent;
  const generate = agent.generate.bind(agent);
  agent.generate = async (...args) => {
    const item = { kind: "grouping-agent", ms: 0 },
      start = performance.now();
    calls.push(item);
    try {
      const response = await generate(...args);
      item.outputCharacters = JSON.stringify(response.object).length;
      return response;
    } catch (error) {
      item.errorType = error.name;
      item.timeout = /timeout|abort/i.test(error.name + error.message);
      throw error;
    } finally {
      item.ms = Math.round(performance.now() - start);
    }
  };
  const { withPreparationBudget } = require(
    path.join(root, "src/modules/patent-search/server/preparation-budget.ts"),
  );
  const { buildPatentSearchFormula } = require(
    path.join(root, "src/modules/patent-search/domain/formula-builder.ts"),
  );
  const scheme =
    "温度传感器采集电池模组温度并连接控制器。控制器通过数据总线接收温度信号，当温度低于5℃时打开电磁阀并启动循环水泵；温度达到10℃时关闭电磁阀。循环水泵通过管路连接液冷板。";
  const background = "现有电池装置采用固定功率，存在预热时间长的问题。";
  const effects = "本装置通过上述温度控制减少不必要的持续加热。";
  const protection = "关键点为温度传感器、控制器、电磁阀与循环水泵的连接关系。";
  const steps = Array.from(
    { length: 45 },
    (_, i) =>
      `第${i + 1}号电池模组设置独立温度传感器，传感器通过数据总线连接控制器，控制器将对应通道的温度与${i + 5}℃阈值比较，低于阈值时打开该通道电磁阀并启动循环水泵，达到阈值时关闭对应电磁阀，保留其他通道原有状态。`,
  );
  const fixtures = [
    {
      name: "headed-template",
      text: `发明名称：电池温控装置\n技术领域：电池热管理\n技术背景：${background}\n技术方案：${scheme}\n有益效果：${effects}\n技术关键点和欲保护点：${protection}`,
      expected: ["5℃", "10℃", "电磁阀", "液冷板"],
    },
    {
      name: "unheaded-short",
      text: background + scheme + effects + protection,
      expected: ["5℃", "10℃", "电磁阀", "液冷板"],
    },
    {
      name: "unheaded-long",
      text: background + steps.join("") + effects + protection,
      expected: steps,
    },
  ];
  const report = {
    createdAt: new Date().toISOString(),
    syntheticOnly: true,
    rounds,
    scope:
      "同材料对照修改前后解析及策略服务；基线智能体关闭记忆以避免业务写入，新版使用短输出分组工具。排除业务数据库和HTTP上传耗时",
    runs: [],
  };
  const save = () => {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
  };
  const originalWarn = console.warn,
    originalError = console.error;
  console.warn = () => {};
  console.error = () => {};
  try {
    for (let round = 0; round < rounds; round++)
      for (const fixture of fixtures.filter(
        (item) =>
          !selectedSamples.length || selectedSamples.includes(item.name),
      ))
        for (const selected of method === "both"
          ? round % 2
            ? ["current", "baseline"]
            : ["baseline", "current"]
          : ["current"]) {
          if (report.runs.length && pauseMs)
            await new Promise((resolve) => setTimeout(resolve, pauseMs));
          mode = selected;
          calls = [];
          const row = {
              round: round + 1,
              sample: fixture.name,
              method: mode,
              inputCharacters: fixture.text.length,
              stages: [],
            },
            start = performance.now();
          console.log(`[开始] ${row.sample} ${mode}`);
          const runStage = async (name, action) => {
            const at = performance.now();
            try {
              return await action();
            } finally {
              row.stages.push({ name, ms: Math.round(performance.now() - at) });
            }
          };
          try {
            await withPreparationBudget(async () => {
              const parser =
                mode === "baseline" ? baselineParser : currentParser;
              const service =
                mode === "baseline" ? baselineStrategy : currentStrategy;
              const parsed = await runStage("parse_file", () =>
                parser.parseDisclosureFile({
                  fileName: "synthetic.txt",
                  buffer: Buffer.from(fixture.text),
                  extractKeywords: false,
                }),
              );
              row.coverage =
                fixture.expected.filter((text) =>
                  parsed.technicalSolution.includes(text),
                ).length / fixture.expected.length;
              row.backgroundMixed =
                parsed.technicalSolution.includes(background);
              row.parseWarnings = parsed.parseWarnings?.length || 0;
              const strategy = await service.generatePatentSearchStrategy(
                { disclosure: parsed },
                { run: runStage },
              );
              const formula = buildPatentSearchFormula(
                strategy.keywords,
                strategy.ipcCodes,
                strategy.keywordGroups,
              );
              const source = [
                parsed.inventionName,
                parsed.technicalSolution,
                parsed.protectionPoints,
              ].join(" ");
              row.groundedKeywords = strategy.keywords.every((word) =>
                source.includes(word),
              );
              row.keywordCount = strategy.keywords.length;
              row.ipcCount = strategy.ipcCodes.length;
              row.formulaValid = Boolean(formula);
          row.degraded = /未完成|超时|失败/.test(strategy.rationale) || calls.some(item => item.errorType);
              row.applicationDeadline = /超时/.test(strategy.rationale);
              row.status =
                row.coverage === 1 &&
                !row.backgroundMixed &&
                !row.parseWarnings &&
                !row.degraded &&
                row.groundedKeywords &&
                row.formulaValid
                  ? "passed"
                  : "review_required";
            });
          } catch (error) {
            row.status = "failed";
            row.errorType = error.name;
            row.httpStatus = error.status;
          }
          row.ms = Math.round(performance.now() - start);
          row.calls = calls;
          row.timeouts = Math.max(
            calls.filter((item) => item.timeout).length,
            row.applicationDeadline ? 1 : 0,
          );
          report.runs.push(row);
          save();
          console.log(
            `[完成] ${row.sample} ${row.method} ${row.ms}ms 覆盖${row.coverage ?? 0} 超时${row.timeouts} ${row.status}`,
          );
        }
  } finally {
    console.warn = originalWarn;
    console.error = originalError;
    ChatOpenAI.prototype.invoke = invoke;
    agent.generate = generate;
    Module._load = oldLoad;
  }
  console.log(`结果：${out}`);
}
if (require.main === module)
  main().catch((error) => {
    console.error(error.name, "基准测试未完成");
    process.exitCode = 1;
  });
