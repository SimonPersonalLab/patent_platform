#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const labels = {
  "request.start": "请求开始", "request.end": "请求结束",
  "stage.start": "开始", "stage.end": "完成", "stage.error": "异常", "stage.snapshot": "提取快照",
  "report.features.input": "技术特征输入", "report.technical_units.result": "独立技术单元结果",
  "report.feature_hierarchy.initial": "初次分层结果", "report.repair_feature_hierarchy": "局部分层修复",
  "report.features.final": "最终技术特征", "report.feature_model.request": "特征模型请求摘要",
  "report.features.boundaries": "技术特征拆分与层级",
  "report.feature_model.response": "特征模型响应摘要",
  "upload.read_form": "接收上传文件", "upload.extract_text": "提取文件正文",
  "upload.docx_text": "解析 DOCX 正文", "strategy.parse_disclosure_file": "解析交底书文件",
  "strategy.parse_sections": "AI 解析栏目", "strategy.extract_keywords": "提取关键词",
  "strategy.keyword_model_request": "关键词模型请求",
  "strategy.classify_fragments": "按原文编号分类栏目",
  "strategy.recommend_ipc": "推荐分类号", "strategy.strategy_agent": "生成检索策略",
  "strategy.validate_strategy": "校验策略", "strategy.workflow": "检索策略工作流",
  "disclosure.load_task": "读取交底书任务", "disclosure.read_current_version": "读取当前版本",
  "disclosure.claim_task": "获取任务执行锁", "disclosure.commit_version": "保存文稿版本",
  "disclosure.workflow": "交底书工作流", "disclosure.material.local_extract": "本地提取栏目",
  "disclosure.material.model_batch": "AI 分段提取", "disclosure.material.model_retry": "AI 提取复核",
  "disclosure.material.model_timeout_retry": "超时分段拆小重试",
};
function readEvents(directory) {
  if (!fs.existsSync(directory)) return [];
  const files = fs.readdirSync(directory).filter((file) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(file)).sort().slice(-3);
  return files.flatMap((file) => {
    const fd = fs.openSync(path.join(directory, file), "r");
    try {
      const size = fs.fstatSync(fd).size, start = Math.max(0, size - 1024 * 1024);
      const bytes = Buffer.alloc(size - start);
      fs.readSync(fd, bytes, 0, bytes.length, start);
      const lines = bytes.toString("utf8").split("\n");
      if (start) lines.shift();
      return lines.flatMap((line) => {
        try { const data = JSON.parse(line); return typeof data.traceId === "string" && typeof data.event === "string" ? [data] : []; }
        catch { return []; }
      });
    } finally { fs.closeSync(fd); }
  });
}
function main(args = process.argv.slice(2)) {
  if (args.includes("--help")) {
    console.log("npm run logs:process\nnpm run logs:process -- --trace 请求编号\n可选 --dir 日志目录；默认读取最近三个日志文件，每个最多读取末尾 1 MB。");
    return;
  }
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!["--trace", "--dir"].includes(args[i]) || !args[i + 1]) throw new Error("参数应为 --trace 请求编号 或 --dir 日志目录");
    options[args[i]] = args[i + 1];
  }
  const nextRoot = path.dirname(require.resolve("next/package.json"));
  require(require.resolve("@next/env", { paths: [nextRoot] })).loadEnvConfig(root, process.env.NODE_ENV !== "production", { info() {}, error() {} });
  const dir = path.resolve(options["--dir"] || process.env.PROCESS_TRACE_DIR || path.join(root, "logs/process"));
  const events = readEvents(dir);
  const id = options["--trace"] || events.at(-1)?.traceId;
  const selected = events.filter((event) => event.traceId === id);
  if (!selected.length) { console.log(`未找到运行记录。请先在网页执行上传或交底书操作。日志目录：${dir}`); return; }
  console.log(`请求编号：${id}\n流程：${selected[0].operation}`);
  for (const item of selected) {
    const time = new Date(item.time).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
    if (item.event === "stage.snapshot") {
      const details = [item.policyVersion && `规则${item.policyVersion}`, item.inputHash && `输入摘要${item.inputHash.slice(0, 16)}`, item.configHash && `配置摘要${item.configHash.slice(0, 16)}`, item.outputHash && `输出摘要${item.outputHash.slice(0, 16)}`, item.itemCount !== undefined && `${item.itemCount}项`].filter(Boolean).join(" ");
      console.log(`${time} 提取快照 ${labels[item.stage] || item.stage} ${details}`);
      continue;
    }
    console.log(`${time} ${labels[item.event] || item.event} ${labels[item.stage] || item.stage || ""}${item.batch ? ` 分段请求#${item.batch}` : ""}${item.inputCharacters !== undefined ? ` ${item.inputCharacters} 字符` : ""}${item.timeoutMs !== undefined ? ` 时限${item.timeoutMs} ms` : ""}${item.promptJson !== undefined ? ` ${item.promptJson ? "提示词JSON" : "非提示词JSON"}` : ""}${item.status ? ` [${item.status}]` : ""}${item.ms !== undefined ? ` ${item.ms} ms` : ""}${item.reason ? ` ${item.reason}` : ""}${item.deadlineScope ? ` ${item.deadlineScope === "overall" ? "整体预算" : "单次调用"}超时` : ""}${item.httpStatus ? ` HTTP ${item.httpStatus}` : ""}`);
  }
  if (!selected.some((item) => item.event === "request.end")) console.log("该请求尚无结束记录，可能仍在执行或进程已中断，请检查最后一个开始阶段。");
}
if (require.main === module) { try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; } }
module.exports = { readEvents, main };
