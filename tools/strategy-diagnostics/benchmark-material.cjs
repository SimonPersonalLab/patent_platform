#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const root = path.resolve(__dirname, "../..");
function fixtures() {
  const background = "现有电池预热采用固定功率，低温下预热时间较长。";
  const scheme = "NTC温度传感器采集电池温度T1，控制器比较温度与5℃阈值；当T1低于5℃时，控制器将PTC加热功率设置为1kW，并将水泵占空比设置为30%；当T1达到10℃时，关闭PTC加热器并继续运行水泵。";
  const effects = "通过上述分段控制，减少不必要的持续加热。";
  const protection = "本方案的关键点为温度传感器、控制器与PTC加热器的连接，以及依据温度阈值切换加热功率的控制关系。";
  const short = { name: "short-unheaded", text: background + scheme + effects + protection, expected: ["NTC温度传感器", "5℃", "1kW", "30%", "10℃"], forbidden: [background] };
  const headed = { name: "complete-template", text: `发明名称：电池预热装置\n联系人：虚构测试人员\n申请类型：发明\n技术领域：电池热管理\n技术背景\n${background}\n技术方案\n${scheme}\n有益效果\n${effects}\n技术关键点和欲保护点\n${protection}`, expected: short.expected, forbidden: [background] };
  const steps = Array.from({ length: 70 }, (_, i) => {
    const n = i + 1;
    return `第${n}号通道中，温度传感器连接对应电池模组，实时采集该模组的表面温度并向控制器发送温度信号。控制器通过数据总线接收第${n}号通道的温度信号，将测得温度与设定的${n + 5}℃阈值进行比较。当温度低于该阈值时，控制器输出控制信号，打开对应支路的电磁阀并启动循环水泵；当温度达到阈值时，关闭该支路电磁阀，保留其他通道的原有控制状态。`;
  });
  const long = { name: "long-unheaded", text: background + steps.join("") + effects + protection, expected: steps, forbidden: [background] };
  return [short, headed, long];
}
async function main() {
  const args = process.argv.slice(2);
  const selectedMethod = args.includes("--method") ? args[args.indexOf("--method") + 1] : "both";
  if (!["both", "baseline", "indexed"].includes(selectedMethod)) throw new Error("method 必须为 both、baseline 或 indexed");
  if (!args.includes("--live") || (selectedMethod !== "indexed" && !args.includes("--baseline"))) {
    console.log("仅使用内置虚构材料：node tools/strategy-diagnostics/benchmark-material.cjs --live --baseline 基线.ts [--rounds 2] [--out 报告.json]\n只测当前版：--live --method indexed --rounds 1");
    return;
  }
  const arg = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
  const rounds = Number(arg("--rounds", "2"));
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 5) throw new Error("rounds 必须为 1—5");
  const baselinePath = args.includes("--baseline") ? path.resolve(arg("--baseline")) : undefined;
  const out = path.resolve(arg("--out", path.join(root, "output/diagnostics/material-benchmark.json")));
  if (!out.endsWith(".json") || baselinePath?.toLowerCase() === out.toLowerCase()) throw new Error("输出必须是独立 JSON 文件");
  const nextRoot = path.dirname(require.resolve("next/package.json"));
  require(require.resolve("@next/env", { paths: [nextRoot] })).loadEnvConfig(root, process.env.NODE_ENV !== "production", { info() {}, error() {} });
  const priorResolve = Module._resolveFilename, priorLoad = Module._load;
  require.extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file);
  Module._resolveFilename = function (name, ...rest) { return priorResolve.call(this, name.startsWith("@/") ? path.join(root, "src", name.slice(2)) : name, ...rest); };
  const { ChatOpenAI } = require("@langchain/openai");
  let calls = [];
  Module._load = function (name, ...rest) {
    if (name === "@langchain/openai") return { ChatOpenAI: class extends ChatOpenAI {
      withStructuredOutput(...options) {
        const runnable = super.withStructuredOutput(...options);
        return { invoke: async (...input) => {
          const start = performance.now();
          const entry = { ms: 0, outputCharacters: 0, timedOut: false };
          calls.push(entry);
          try { const output = await runnable.invoke(...input); entry.outputCharacters = JSON.stringify(output).length; return output; }
          catch (error) { entry.timedOut = /timeout|timed out|abort/i.test(`${error.name} ${error.message}`); entry.errorType = error.name; entry.httpStatus = error.status; entry.code = error.code; throw error; }
          finally { entry.ms = Math.round(performance.now() - start); }
        } };
      }
    } };
    if (name === "@langfuse/langchain") return { CallbackHandler: class {} };
    return priorLoad.call(this, name, ...rest);
  };
  const { initialState } = require(path.join(root, "src/modules/disclosure/contracts.ts"));
  const { resolveTechnicalSolutionQuotes } = require(path.join(root, "src/modules/disclosure/domain/technical-solution-policy.ts"));
  const services = {
    baseline: baselinePath ? require(baselinePath).organizeDisclosureMaterials : undefined,
    indexed: require(path.join(root, "src/modules/disclosure/server/services/material-organization/service.ts")).organizeDisclosureMaterials,
  };
  const report = { createdAt: new Date().toISOString(), syntheticOnly: true, rounds, coverageMetric: "长材料逐条核对完整技术步骤（包含参数与条件），短材料核对关键技术描述，排除背景混入", runs: [], summary: {} };
  const persist = () => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(report, null, 2) + "\n"); };
  for (let round = 0; round < rounds; round++) for (const fixture of fixtures()) for (const method of round % 2 ? ["indexed", "baseline"] : ["baseline", "indexed"]) {
    if (selectedMethod !== "both" && method !== selectedMethod) continue;
    const state = initialState();
    state.sources = [{ id: "synthetic-material", label: "synthetic.docx", text: fixture.text }];
    calls = [];
    const entry = { round: round + 1, sample: fixture.name, method, inputCharacters: fixture.text.length };
    const start = performance.now();
    console.log(`[开始] 第${round + 1}轮 ${fixture.name} ${method} ${fixture.text.length}字符`);
    try {
      const result = await services[method]({ state, instruction: "仅按语义提取测试材料原文，不生成缺失内容" });
      const core = resolveTechnicalSolutionQuotes(state, result.technicalSolutionQuotes);
      entry.coverage = fixture.expected.filter((word) => core.includes(word)).length / fixture.expected.length;
      entry.unrelated = fixture.forbidden.filter((word) => core.includes(word)).length;
      entry.partial = result.issues.some((issue) => /未完成|失败/.test(issue.message));
      entry.status = entry.coverage === 1 && entry.unrelated === 0 && !entry.partial ? "passed" : "review_required";
      entry.chapterCount = result.patches.filter((patch) => ["techBackground", "beneficialEffects", "protectionPoints"].includes(patch.section)).length;
    } catch (error) { entry.status = "failed"; entry.errorType = error.name; }
    entry.ms = Math.round(performance.now() - start);
    entry.calls = calls;
    entry.timeoutCount = calls.filter((call) => call.timedOut).length;
    report.runs.push(entry);
    persist();
    console.log(`[完成] ${fixture.name} ${method} ${entry.ms}ms 覆盖率${entry.coverage ?? 0} 超时${entry.timeoutCount} ${entry.status}`);
  }
  for (const method of ["baseline", "indexed"]) {
    const rows = report.runs.filter((row) => row.method === method);
    if (!rows.length) continue;
    const durations = rows.map((row) => row.ms).sort((a, b) => a - b);
    report.summary[method] = {
      runs: rows.length, averageMs: Math.round(rows.reduce((sum, row) => sum + row.ms, 0) / rows.length),
      medianMs: durations.length % 2 ? durations[Math.floor(durations.length / 2)] : Math.round((durations[durations.length / 2 - 1] + durations[durations.length / 2]) / 2),
      maxMs: durations.at(-1), modelCalls: rows.reduce((sum, row) => sum + row.calls.length, 0),
      outputCharacters: rows.reduce((sum, row) => sum + row.calls.reduce((total, call) => total + call.outputCharacters, 0), 0),
      timeoutCount: rows.reduce((sum, row) => sum + row.timeoutCount, 0), completeRuns: rows.filter((row) => row.status === "passed").length,
    };
  }
  persist();
  console.log(JSON.stringify(report.summary));
  console.log(`报告：${out}`);
}
if (require.main === module) main().catch((error) => { console.error(error.name, "基准测试未完成"); process.exitCode = 1; });
module.exports = { fixtures };
