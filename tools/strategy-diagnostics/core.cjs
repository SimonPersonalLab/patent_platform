const fs = require("node:fs");
const path = require("node:path");

const labels = {
  read_file: "读取文件",
  check_config: "检查模型配置",
  load_services: "加载项目服务（不启用会话记忆）",
  extract_text: "提取文件正文",
  parse_sections: "AI 解析交底书栏目",
  extract_keywords: "提取检索关键词",
  recommend_ipc: "推荐 IPC/CPC 分类号（允许降级）",
  strategy_agent: "AI 生成关键词分组策略",
  validate_strategy: "校验检索策略结构",
  strategy_service: "检索策略整体流程",
  build_formula: "构建检索式",
  validate_result: "校验最终返回结构",
};

function safeError(error) {
  const status = Number(error?.status || error?.statusCode) || undefined;
  const name = String(error?.name || "Error").slice(0, 100);
  const message = String(error?.message || "");
  let reason = "服务执行异常，请检查该步骤的模型配置或返回格式";
  if (name === "ConfigurationError") reason = "项目模型配置缺失或格式不正确";
  else if (/timeout|timed out|abort/i.test(name + message)) reason = "请求超时";
  else if (status === 401 || status === 403) reason = "模型服务鉴权失败";
  else if (status === 429) reason = "模型服务限流或繁忙";
  else if (/ENOENT/.test(error?.code)) reason = "文件不存在";
  else if (/EACCES|EPERM/.test(error?.code)) reason = "没有读取文件或网络的权限";
  else if (/connect|network|fetch|ENOTFOUND|ECONN/i.test(name + message + error?.code)) reason = "网络或模型服务连接失败";
  else if (/DisclosureKeywordsMissing/.test(name)) reason = "未从标题、核心方案和保护点获得有效关键词";
  else if (/Zod|Syntax|parse|schema|json|structured/i.test(name + message)) reason = "返回内容不符合 JSON 或字段结构要求";
  else if (/DisclosureParseInput/.test(name)) reason = "文档类型、大小或可提取正文不符合要求";
  return {
    name, status, code: typeof error?.code === "string" ? error.code.slice(0, 100) : undefined,
    reason,
    fields: Array.isArray(error?.issues) ? error.issues.slice(0, 15).map((item) => ({ path: item.path, code: item.code })) : undefined,
  };
}

function createRecorder(write = console.log) {
  const report = { startedAt: new Date().toISOString(), stages: [] };
  const started = Date.now();
  const run = async (stage, action) => {
    const item = { stage, label: labels[stage] || stage, status: "running", startedAt: new Date().toISOString(), ms: 0 };
    const clock = performance.now();
    report.stages.push(item);
    write(`[开始] ${item.label}`);
    try {
      const value = await action();
      item.status = "passed";
      if (Array.isArray(value)) item.count = value.length;
      if (typeof value === "string") item.characters = value.length;
      return value;
    } catch (error) {
      item.status = "failed";
      item.error = safeError(error);
      throw error;
    } finally {
      item.ms = Math.round(performance.now() - clock);
      write(`[${item.status === "passed" ? "成功" : "失败"}] ${item.label} · ${item.ms} ms${item.count !== undefined ? ` · ${item.count} 项` : ""}${item.error ? ` · ${item.error.reason} (${item.error.name})` : ""}`);
    }
  };
  const finish = (error, timedOut = false) => {
    for (const stage of report.stages) if (stage.status === "running") {
      stage.status = "timeout";
      stage.error = { reason: "诊断总时限已到，尚未完成此阶段" };
      stage.ms = Date.now() - Date.parse(stage.startedAt);
    }
    const failed = report.stages.filter((item) => ["failed", "timeout"].includes(item.status));
    const blocking = failed.find((item) => !["recommend_ipc", "strategy_service"].includes(item.stage))
      || failed.find((item) => item.stage === "strategy_service");
    report.status = timedOut ? "timeout" : error ? "failed" : failed.length ? "degraded" : "passed";
    report.primaryFailure = blocking?.stage || (error ? "initialization" : null);
    if (error) report.error = safeError(error);
    report.ms = Date.now() - started;
    report.notExecuted = Object.keys(labels).filter((stage) => !report.stages.some((item) => item.stage === stage));
    report.summary = error || timedOut
      ? `失败位置：${labels[report.primaryFailure] || report.primaryFailure}`
      : failed.length ? "核心流程成功，分类号推荐发生降级，请检查该步骤" : "所有已运行阶段成功";
    return report;
  };
  return { run, finish, report };
}

function saveReport(file, report) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(report, null, 2) + "\n", "utf8");
}

async function diagnose({ bytes, fileName, live, services, recorder }) {
  if (!/\.(docx|txt)$/i.test(fileName)) throw Object.assign(new Error("Unsupported file"), { name: "DisclosureParseInputError" });
  if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw Object.assign(new Error("Invalid file size"), { name: "DisclosureParseInputError" });
  const text = await recorder.run("extract_text", async () => /\.docx$/i.test(fileName) ? services.extractDisclosureText(bytes) : bytes.toString("utf8"));
  if (!live) {
    recorder.report.mode = "local-only";
    return;
  }
  const disclosure = await recorder.run("parse_sections", () => services.parseDisclosureText(text, { extractKeywords: false }));
  recorder.report.sectionCharacters = Object.fromEntries(["inventionName", "technicalSolution", "protectionPoints"].map((key) => [key, disclosure[key]?.length || 0]));
  const strategy = await recorder.run("strategy_service", () => services.generatePatentSearchStrategy({ disclosure }, { run: recorder.run }));
  const generatedFormula = await recorder.run("build_formula", async () => services.buildPatentSearchFormula(strategy.keywords, strategy.ipcCodes, strategy.keywordGroups));
  await recorder.run("validate_result", async () => services.searchFormulaWorkflowOutputSchema.parse({ disclosure, template: "ipc-keywords", strategy, generatedFormula }));
}

module.exports = { createRecorder, saveReport, diagnose, safeError, labels };
