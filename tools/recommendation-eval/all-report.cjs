const { labels: titles } = require("./association-compare.cjs");
const { labels, section } = require("./report.cjs");
const { avg, coreMetrics } = require("./pipeline-score.cjs");
const { strategies } = require("./pipeline-model.cjs");
const esc = (v) =>
  String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const pct = (n) => (Number.isFinite(n) ? (100 * n).toFixed(2) + "%" : "—");

function overview({ association, tuning, flow }) {
  const metrics = [];
  for (const [key, result] of Object.entries(association.results)) {
    const { n, before, after } = result.overall;
    const field = key === "ipc" || key === "probes" ? "hit" : "precision";
    metrics.push({
      name: titles[key],
      metric: field === "hit" ? "前五命中率" : "前五准确率",
      n,
      before: before?.[field],
      after: after?.[field],
      experiment: "加入知识库",
      higher: true,
    });
  }
  for (const r of tuning) {
    const val = r.validation;
    metrics.push({
      name: labels[r.kind] + "权重",
      metric: "验证综合分",
      n: val?.n || 0,
      before: val?.baseline?.score,
      after: val?.candidate?.score,
      experiment: "候选权重",
      higher: true,
    });
  }
  if (flow) {
    // Compare identical eligible validation questions, in particular when only part of the top 20 was judged.
    const valid = flow.rows.filter((r) => r.phase === "validation" && r.after);
    function pair(name, metric, values, higher = true) {
      const pairs = valid
        .map((row) => values(row.raw[flow.versions[0]], row.after, row))
        .filter((pair) => pair.every(Number.isFinite));
      metrics.push({
        name,
        metric,
        n: pairs.length,
        experiment: "联合方案",
        higher,
        before: avg(pairs.map((x) => x[0])),
        after: avg(pairs.map((x) => x[1])),
      });
    }
    pair(
      "特征拆解",
      "特征遗漏率",
      (a, b, row) => [a.coverage.omission, row.raw[flow.selection.chosen].coverage.omission],
      false,
    );
    pair("核心词", "人工 F1", (a, b, row) => [a, b].map((x) => coreMetrics(x.groups, row.expected?.core).f1));
    for (const [field, label] of [
      ["recall50", "Recall@50"],
      ["precision20", "Precision@20"],
      ["zero", "零命中率"],
    ])
      pair("专利检索", label, (a, b) => [a.metrics[field], b.metrics[field]], field !== "zero");
  }
  return metrics;
}

function row(m) {
  const diff = m.n && Number.isFinite(m.before) && Number.isFinite(m.after) ? 100 * (m.after - m.before) : null;
  const up = diff !== null && Math.abs(diff) > 0.00001;
  const cls = up ? (diff > 0 === m.higher ? "up" : "down") : "";
  return `<tr><td>${esc(m.name)}</td><td>${m.experiment}</td><td>${esc(m.metric)} ${m.higher ? "↑" : "↓"}</td><td>${m.n}</td>
    <td>${pct(m.before)}</td><td>${pct(m.after)}</td><td class="${cls}">${diff === null ? "—" : (diff > 0 ? "+" : "") + diff.toFixed(2)}</td></tr>`;
}

function render(data) {
  const { association: a, tuning, flow, status, flowTotal, flowDone } = data;
  const local = a.mode === "offline";
  const label = status.invalid
    ? "数据需复查"
    : status.incomplete
      ? "未全部完成"
      : local
        ? "联调完成"
        : a.sample
          ? "样本评测完成"
          : "评测完成";
  const count = Object.values(a.results).reduce(
    (s, v) => ({ n: s.n + v.overall.n, total: s.total + v.overall.total }),
    { n: 0, total: 0 },
  );
  const summary = data.overview || overview(data);
  const title = "专利检索调优报告";
  const chosen = flow?.selection.chosen;
  const prompt = chosen ? chosen + " · " + strategies[chosen] : "—";
  const failCount = count.total - count.n + flowTotal - flowDone;
  const reasons = [...status.issues];
  if (!flow) reasons.push("推荐阶段连续失败，已暂停技术特征、核心词与检索评测");
  else if (!flow.selection.manual) reasons.push("核心词选参没有人工训练标注，请补充标注后复核");
  if (data.limit) reasons.push("每个题组最多 " + data.limit + " 题，结果仅代表本次范围");
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title><style>
  *{box-sizing:border-box}body{margin:0;background:#f3f6f8;color:#173347;font:15px/1.65 "Microsoft YaHei",system-ui,sans-serif}
  main{width:min(1260px,95vw);margin:24px auto 60px}h1,h2,h3,p{margin:8px 0}h1{font-size:30px}h2{font-size:20px;margin-top:24px}
  h3{font-size:24px;color:#105f5c}p,small{overflow-wrap:anywhere}.banner{background:#11384b;color:white;padding:26px 3%;border-radius:14px 14px 0 0}
  .banner small,.banner p{color:#d2e5ee}.banner b{color:#92e6cf}nav{display:flex;flex-wrap:wrap;gap:8px 24px;padding:14px 3%;background:#ddefed}
  a{color:#075e59;font-weight:600;text-decoration:none}a:hover{text-decoration:underline}
  .panel{background:#fff;padding:18px 3%;margin-bottom:14px;border-radius:0 0 12px 12px}.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(165px,1fr));gap:10px}
  .stats p{background:#f0f5f8;padding:12px 16px;border-radius:8px}.stats b{display:block;font-size:22px}aside{padding:12px 16px;background:#fff4df;color:#7f4b09;margin:14px 0}
  .scroll{overflow:auto;max-height:68vh;margin:14px 0;border:1px solid #dee8ed;border-radius:7px}
  table{width:100%;border-collapse:collapse;font-size:14px;font-variant-numeric:tabular-nums}th,td{min-width:78px;padding:9px 12px;text-align:left;border-bottom:1px solid #e0e9ec;overflow-wrap:anywhere}
  th{background:#e9f1f6;position:sticky;top:0;white-space:nowrap}tr:hover{background:#edf9f5}.up{color:#047563}.down{color:#b03f27}
  details{border-top:1px solid #dae6eb;padding:8px 0}summary{color:#105f5c;cursor:pointer;font-weight:600}header small{color:#52687b}h2 small{margin-left:12px}
  @media print{body{background:white;font-size:11pt}main{width:auto}nav,.back{display:none}.scroll{max-height:none;overflow:visible}h2,h3{break-after:avoid}tr{break-inside:avoid}}
  </style></head><body><main id="top"><div class="banner"><b>${label} · ${local ? "本地模式" : "4096 维"}</b>
  <h1>${title}</h1><p>${esc(data.finishedAt)}　·　抽样种子 ${esc(data.seed)}　·　评测编号 ${esc(data.runId.slice(0, 12))}</p>
  <small>知识库 ${esc(data.buildId)}　·　文本索引 ${esc(a.textIndex)}　·　${esc(flow?.model || (local ? "本地规则" : "拆解未运行"))}</small></div>
  <nav><a href="#summary">结果概览</a><a href="#kb">关联知识库</a><a href="#weights">扩展词与 IPC 权重</a><a href="#flow">特征、核心词与检索</a></nav>
  <div class="panel" id="summary"><div class="stats">
  <p>专利库文献<b>${a.state.total.toLocaleString("zh-CN")}</b></p>
  <p>推荐对比题次<b>${count.n} / ${count.total}</b></p>
  <p>技术方案题<b>${flowDone} / ${flowTotal}</b></p><p>未完成题次<b>${failCount}</b></p></div>
  ${reasons.length ? "<aside>" + esc(reasons.join("。")) + "。</aside>" : ""}
  <h2>结果概览</h2>
  <p>${tuning.map((r) => esc(labels[r.kind]) + "权重" + (r.approved ? "可提交复核" : "保留当前值")).join("，")}${tuning.length ? "。" : ""}拆解候选为 ${esc(prompt)}。本轮只生成报告，未应用任何参数。</p>
  <div class="scroll"><table><thead><tr><th>项目</th><th>实验</th><th>指标</th><th>有效题次</th><th>基准</th><th>候选</th><th>变化（百分点）</th></tr></thead><tbody>${summary.map(row).join("")}</tbody></table></div>
  <p>↑ 越高越好，↓ 越低越好。横线表示缺少可比数据。知识库对比使用固定参数，候选权重只看独立验证题。联合方案比较原始提取与候选拆解、核心词组合在相同验证题上的表现。各实验分别计分，不将提升相加。</p>
  </div><div class="panel" id="kb"><h3>关联知识库与推荐效果</h3>${require("./association-report.cjs").render(a, true)}<a class="back" href="#top">返回概览</a></div>
  <div class="panel" id="weights"><h3>关键词扩展与 IPC 权重搜索</h3>
  ${tuning.length ? "<p>原候选固定，仅改变排序权重。使用固定扩展词题和真实专利 IPC 题，分组训练并独立验证。分差以原始分数表示。</p>" + tuning.map(section).join("") : "<p>本地模式未执行模型推荐权重搜索。</p>"}
  <a class="back" href="#top">返回概览</a></div>
  <div class="panel" id="flow"><h3>技术特征、核心词和实际检索</h3>
  ${flow ? require("./pipeline-report.cjs").render(flow, true) : "<p>尚未执行，重新运行可从已完成的题目继续。</p>"}<a class="back" href="#top">返回概览</a></div></main></body></html>`;
}
module.exports = { overview, render };
