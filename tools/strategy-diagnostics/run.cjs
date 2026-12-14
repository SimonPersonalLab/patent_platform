#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const { createHash } = require("node:crypto");
const { createRecorder, saveReport, diagnose } = require("./core.cjs");
const root = path.resolve(__dirname, "../..");
const sample = `发明名称：土壤湿度控制灌溉装置
技术领域：农业灌溉
技术背景：现有灌溉设备需要人工开关，容易出现过量灌溉。
技术方案：湿度传感器采集土壤湿度并连接控制器。控制器将测得湿度与设定阈值比较，低于阈值时打开电磁水阀，高于阈值时关闭电磁水阀。水阀连接供水管路。
有益效果：有助于减少人工操作和过量供水。
技术关键点和欲保护点：湿度传感器、控制器与电磁水阀的连接，以及依据土壤湿度控制水阀开闭的关系。`;

function loadServices() {
  const ts = require("typescript");
  const oldExtension = require.extensions[".ts"];
  const oldResolve = Module._resolveFilename;
  const oldLoad = Module._load;
  require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, filename);
  Module._resolveFilename = function (name, ...args) {
    return oldResolve.call(this, name.startsWith("@/") ? path.join(root, "src", name.slice(2)) : name, ...args);
  };
  Module._load = function (name, parent, ...args) {
    // 独立测试不启用会话记忆，避免创建或修改业务历史记录。
    if (name.endsWith("infrastructure/ai/memory")) return { patentMemory: undefined };
    return oldLoad.call(this, name, parent, ...args);
  };
  try {
    return {
      ...require(path.join(root, "src/modules/disclosure/server/services/disclosure-parse/service.ts")),
      ...require(path.join(root, "src/modules/patent-search/server/search-strategy/service.ts")),
      ...require(path.join(root, "src/modules/patent-search/domain/formula-builder.ts")),
      ...require(path.join(root, "src/modules/patent-search/contracts/search-formula.ts")),
    };
  } finally {
    Module._resolveFilename = oldResolve;
    Module._load = oldLoad;
    if (oldExtension) require.extensions[".ts"] = oldExtension;
    else delete require.extensions[".ts"];
  }
}

async function main(args = process.argv.slice(2)) {
  if (!args.length || args.includes("--help")) {
    console.log('本地检查：node tools/strategy-diagnostics/run.cjs --sample\n完整测试：node tools/strategy-diagnostics/run.cjs --sample --live\n测试文件：node tools/strategy-diagnostics/run.cjs --file "D:\\材料.docx" --live\n可选：--out "报告.json" --timeout-ms 180000\n--live 会将材料发送到项目配置的模型服务；不执行专利检索、不写业务数据库。');
    return;
  }
  const value = (key) => args[args.indexOf(key) + 1];
  for (let i = 0; i < args.length; i++) {
    if (["--file", "--out", "--timeout-ms"].includes(args[i])) {
      if (!args[i + 1] || args[i + 1].startsWith("--")) throw new Error(`${args[i]} 缺少参数`);
      i++;
    } else if (!["--sample", "--live"].includes(args[i])) throw new Error(`未知参数：${args[i]}`);
  }
  if (args.includes("--file") === args.includes("--sample")) throw new Error("请使用 --sample 或 --file，二选一");
  const timeout = args.includes("--timeout-ms") ? Number(value("--timeout-ms")) : 180000;
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 600000) throw new Error("诊断时限必须为 1000—600000 毫秒");
  // 使用 Next 相同的环境文件优先级，避免诊断与网页读取到不同配置。
  const nextRoot = path.dirname(require.resolve("next/package.json"));
  require(require.resolve("@next/env", { paths: [nextRoot] })).loadEnvConfig(root, process.env.NODE_ENV !== "production", { info() {}, error() {} });
  const output = path.resolve(args.includes("--out") ? value("--out") : path.join(root, "output/diagnostics", `search-strategy-${new Date().toISOString().replace(/[:.]/g, "-")}.json`));
  if (!/\.json$/i.test(output)) throw new Error("诊断报告必须使用 .json 扩展名");
  if (args.includes("--file") && path.resolve(value("--file")).toLowerCase() === output.toLowerCase()) throw new Error("诊断报告不能覆盖输入文件");
  const log = console.log.bind(console);
  const recorder = createRecorder(log);
  const live = args.includes("--live");
  recorder.report.mode = live ? "live" : "local-only";
  const originalWarn = console.warn, originalError = console.error;
  // 依赖库可能打印模型原始响应；报告只记录错误类别、结构字段路径和耗时。
  console.warn = () => {};
  console.error = () => {};
  const timer = setTimeout(() => {
    saveReport(output, recorder.finish(Object.assign(new Error("timeout"), { name: "TimeoutError" }), true));
    log(`诊断已到总时限，报告：${output}`);
    process.exit(2);
  }, timeout);
  try {
    const fileName = args.includes("--sample") ? "synthetic.txt" : path.basename(value("--file"));
    const bytes = await recorder.run("read_file", async () => args.includes("--sample") ? Buffer.from(sample) : fs.readFileSync(path.resolve(value("--file"))));
    recorder.report.input = { type: path.extname(fileName).toLowerCase(), bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    if (live) await recorder.run("check_config", async () => {
      if (!process.env.OPENAI_API_KEY || !process.env.OPENAI_BASE_URL) throw Object.assign(new Error("缺少模型配置"), { name: "ConfigurationError" });
      try {
        const url = new URL(process.env.OPENAI_BASE_URL);
        if (!["http:", "https:"].includes(url.protocol)) throw new Error("invalid protocol");
      } catch { throw Object.assign(new Error("模型地址无效"), { name: "ConfigurationError" }); }
    });
    if (live) log("完整诊断：调用项目模型服务；材料正文和模型响应不会写入报告。");
    const services = !live && /\.txt$/i.test(fileName) ? {} : await recorder.run("load_services", async () => loadServices());
    await diagnose({ bytes, fileName, live, services, recorder });
    const report = recorder.finish();
    saveReport(output, report);
    log(`${live ? report.summary : "文件读取成功；AI 阶段未运行，请加 --live 测试完整流程"}\n报告：${output}`);
  } catch (error) {
    const report = recorder.finish(error);
    saveReport(output, report);
    log(`${report.summary} · ${report.error.reason} (${report.error.name})\n报告：${output}`);
    process.exitCode = 1;
  } finally {
    clearTimeout(timer);
    console.warn = originalWarn;
    console.error = originalError;
  }
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
module.exports = { main, loadServices };
