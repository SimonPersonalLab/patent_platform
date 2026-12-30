const path = require("node:path");
const { parseArgs } = require("node:util");
const { runtime } = require("./runtime.cjs");
const { optimize } = require("./optimize.cjs");
const { loadCases, sampleIpc } = require("./samples.cjs");
const { save, apply, labels, atomic } = require("./report.cjs");

function options(args) {
  const { values } = parseArgs({args, options: {
    check:{type:"boolean"}, apply:{type:"boolean"}, rollback:{type:"boolean"}, interactive:{type:"boolean"},
    cases:{type:"string"}, seed:{type:"string", default:"20261216"}, count:{type:"string",default:"100"},
    "allow-sample":{type:"boolean"},
  }});
  if ([values.check,values.apply,values.rollback].filter(Boolean).length > 1) throw Error("每次只能选择一种操作。");
  const count = Number(values.count), seed = Number(values.seed);
  if (!Number.isInteger(count) || count < 1 || count > 500 || !Number.isSafeInteger(seed) || seed < 0 || seed > 2147483647)
    throw Error("--count 请填 1～500 的整数，--seed 请填非负的 32 位整数。");
  return { ...values,count,seed };
}

async function main(args, create = runtime) {
  if (args[0] === "--associations") return require("./association.cjs").main(args.slice(1));
  if (args.some(arg=>["--pipeline","--pipeline-local","--export-cases","--all","--all-local"].includes(arg)))
    return require("./association.cjs").main(args);
  const opt = options(args);
  const engine = await create();
  const dir = path.dirname(engine.weightsPath);
  if (opt.apply || opt.rollback) {
    apply(engine, opt.rollback);
    console.log((opt.rollback ? "已恢复上一版权重。" : "已备份旧值并应用通过验证的权重。") + "请重启专利平台服务。");
    return 0;
  }
  const cases = loadCases(opt.cases);
  const base = engine.readWeights();
  if (opt.check) console.log("只读检查专利索引和 IPC 向量，不调用模型。");
  else console.log("正在检查专利索引和 IPC 向量。复测会调用已配置的模型服务，可能产生费用。");
  const { info, search } = await engine.check({
    checkOnly:opt.check, needsKeywords:cases.keywords.length > 0,
  });
  if (opt.check) {
    console.log("依赖和索引检查完成。未调用生成或向量模型。");
    console.log("当前权重",JSON.stringify(base));
    return 0;
  }
  if (info.sample && !opt["allow-sample"]) throw Error("请切换到完整专利库。仅做联调可使用 --allow-sample。");
  const run = new Date().toISOString().replaceAll(":","-");
  atomic(path.join(dir,"latest.json"), JSON.stringify({run,approved:[]}));
  if (!opt.cases) {
    console.log("正在按固定种子抽取 IPC 题目…");
    cases.ipc = await sampleIpc(search,opt.count,opt.seed);
  }
  // 保存公开样本的最小输入，以便跨机器、跨版本固定题目重测。自备题库不再复制。
  if (!opt.cases) {
    const replay = [
      ...cases.keywords.map(r => ({ id:r.id, input:r.input, expected:{ expansions:r.answers } })),
      ...cases.ipc.map(r => ({ id:r.id, input:r.input, reference:r.exclude, expected:{ ipc:r.answers } })),
    ];
    atomic(path.join(dir,run,"cases.json"),JSON.stringify(replay,null,2));
  }
  const results = [];
  const familyCount = cases.ipc.filter(row => row.exclude?.familyId).length;
  console.log(`共 ${cases.keywords.length} 道关键词题、${cases.ipc.length} 道 IPC 题。会调用配置的文字与向量服务，按服务商规则计费。`);
  if (cases.ipc.length && familyCount !== cases.ipc.length)
    console.warn(`其中 ${cases.ipc.length-familyCount} 道 IPC 题缺少同族号，无法自动排除同族。`);
  let failed = false;
  for (const kind of ["keywords","ipc"]) {
    const rows = cases[kind];
    if (!rows.length) continue;
    const name = labels[kind];
    try {
      const result = await optimize({ kind, rows, seed: opt.seed, base: base[kind],
        defaults: engine.defaultWeights[kind], collect:engine.collect,
        progress: (phase,i,total,reason) => {
          console.log(`[${name} · ${phase === "train" ? "训练" : "验证"}] ${i}/${total}${reason ? " 跳过，" + reason : ""}`);
        },
      });
      if (info.sample) {
        result.approved = false;
        result.reasons.push("样本库仅用于联调");
      }
      results.push(result);
      const { baseline,candidate } = result.validation;
      if (baseline) console.log(`${name}验证集综合分 ${baseline.score.toFixed(4)} → ${candidate.score.toFixed(4)}`);
      console.log(result.approved ? "通过验证，生成建议权重。" : "保留当前权重。" + result.reasons.join("。"));
    } catch (error) {
      failed = true;
      console.error(name + "评测失败。",error.message);
      results.push({kind, approved:false, reasons:[error.message]});
    }
  }
  const profile = save(dir, { run, seed:opt.seed, custom:!!opt.cases, info, familyCount, results }, base);
  console.log("报告已保存到",path.join(dir,run,"report.html"));
  if (opt.interactive && process.platform === "win32") {
    const opened = require("node:child_process").spawnSync("cmd.exe",
      ["/d", "/c", "start", "", "output\\recommendation-eval\\latest.html"], { stdio:"inherit" });
    if (opened.status !== 0) console.log("请手动打开以上报告。");
  }
  if (profile.approved.length) {
    console.log("可应用的参数：" + profile.approved.map(k => labels[k]).join("、") + "。其余维持原值。");
    if (opt.interactive && process.stdin.isTTY) {
      const readline = require("node:readline/promises").createInterface({input:process.stdin,output:process.stdout});
      try {
        const reply = await readline.question("是否备份并应用本轮通过验证的权重？输入 Y 确认，按回车仅保存报告 [y/N] ");
        if (reply.trim().toUpperCase() === "Y") {
          apply(engine,false,run);
          console.log("应用成功。请重启平台服务，若要回退请执行 tune-recommendations.cmd --rollback");
        } else console.log("未改变当前权重。之后可运行 tune-recommendations.cmd --apply");
      } finally { readline.close(); }
    }
  }
  return failed ? 2 : 0;
}

module.exports = { main, options };
if (require.main === module) {
  process.chdir(path.resolve(__dirname, "../.."));
  main(process.argv.slice(2)).then(code => process.exit(code)).catch(error => {
    const message = error.diagnosticCode || (error.code === "ERR_MODULE_NOT_FOUND" || error.code === "MODULE_NOT_FOUND"
      ? "缺少源码或依赖，请使用完整项目或带源码的 Windows 更新包。"
      : error instanceof SyntaxError ? "请核对 JSON 格式与 Node 版本，建议通过 CMD 启动。"
      : error.message);
    console.error("未完成。", message);
    process.exit(1);
  });
}
