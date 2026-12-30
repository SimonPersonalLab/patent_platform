const { names, avg, coreMetrics } = require("./pipeline-score.cjs");
const { strategies } = require("./pipeline-model.cjs");
const esc = (value) =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const pct = (n) => (Number.isFinite(n) ? (100 * n).toFixed(1) + "%" : "—");
const number = (n) => (Number.isFinite(n) ? n.toFixed(3) : "—");
const phaseName = (phase) => (phase === "train" ? "训练" : "验证");
const table = (headers, rows) =>
  `<div class="scroll"><table><thead><tr>${headers.map((x) => "<th>" + esc(x) + "</th>").join("")}</tr></thead><tbody>${rows.map((r) => "<tr>" + r.map((x) => "<td>" + esc(x) + "</td>").join("") + "</tr>").join("")}</tbody></table></div>`;
const formula = (groups) =>
  groups
    .map((f) => "(" + f.map((g) => (g.length > 1 ? "(" + g.join(" OR ") + ")" : g[0])).join(" AND ") + ")")
    .join(" OR ") || "无可用检索词";

function summarize(rows, versions) {
  const result = [];
  for (const phase of ["validation", "train"]) {
    const data = rows.filter((r) => r.phase === phase && r.after);
    for (const v of [...versions, "equal", "after"]) {
      const metrics = data.map((r) => {
        const trial = r.raw[v] || r[v];
        const core = coreMetrics(trial.groups, r.expected?.core);
        return { ...trial.metrics, ...trial.coverage, ...core, weak: coreMetrics(trial.groups, r.weak).f1 };
      });
      const summary = { phase, v, n: data.length };
      for (const key of [
        "omission",
        "duplicate",
        "grounded",
        "precision",
        "recall",
        "f1",
        "weak",
        "count",
        "zero",
        "precision20",
        "recall50",
        "citation50",
        "sameIPC20",
      ]) {
        const present = metrics.map((x) => x[key]).filter(Number.isFinite);
        summary[key] = avg(present);
        summary[key + "N"] = present.length;
      }
      result.push(summary);
    }
  }
  return result;
}

function detail(row, chosen) {
  const title = phaseName(row.phase) + " · " + row.cls + " · " + row.material.title;
  if (!row.after) return "<p>" + esc(title + " · " + row.error) + "</p>";
  const features = Object.entries(row.raw).flatMap(([v, item]) =>
    item.features.map((f) => [
      v,
      f.text,
      f.quotes.length ? "有" : "无",
      f.keywords.join("、"),
      f.pending ? "待确认" : "已提取",
    ]),
  );
  const signals = row.scored
    .flat(2)
    .map((w) => [w.term, w.count, ...Object.keys(names).map((k) => number(w.signals[k]))]);
  const marginal = row.after.marginal.map((m) => [
    m.term,
    m.without?.count ?? "—",
    m.delta?.count ?? "—",
    pct(m.delta?.recall50),
    pct(m.delta?.precision20),
    pct(m.delta?.sameIPC20),
  ]);
  const queries = [...Object.entries(row.raw), ["等权", row.equal], ["调优", row.after]].map(([v, x]) => [
    v,
    formula(x.groups),
    x.metrics.count,
    pct(x.metrics.recall50),
    pct(x.metrics.precision20),
    pct(x.metrics.citation50),
  ]);
  return `<details><summary>${esc(title)} · 命中 ${row.after.metrics.count} 篇</summary>
    <p>${esc(row.id)} · ${row.exclude.familyId ? "含同族号" : "无同族号"} · 排除 ${row.excluded.length} 篇</p>
    <p>${esc(row.material.abstract)} ${esc(row.material.claim)}</p>
    <p>人工核心词　${esc(row.expected?.core?.join("、") || "未标注")}　缺失特征锚点　${esc(row.raw[chosen].coverage.omission === null ? "未标注" : row.raw[chosen].coverage.missing.map((a) => a.join(" + ")).join("、") || "无")}</p>
    ${table(["版本", "特征", "引文", "原始核心词", "状态"], features)}
    ${table(["候选词", "全库命中", ...Object.values(names)], signals)}
    ${table(["版本", "检索式", "命中", "R@50", "P@20", "引证@50"], queries)}
    <h4>逐词移除 · 保留该词时的指标减去移除后的指标</h4>
    ${table(["移除词", "移除后命中", "命中差", "R@50 差", "P@20 差", "同小类占比差"], marginal)}
    <details><summary>调优检索结果前 50 篇</summary>
    ${table(
      ["位次", "公开号", "专利 UUID", "IPC 小类"],
      row.after.hits.map((h, i) => [i + 1, h.number, h.id, h.ipc.join("、")]),
    )}</details></details>`;
}

function render(report, embedded = false) {
  const { selection: s, rows, reasons, summary, versions } = report;
  const label = (v) => ({ equal: "入选策略等权", after: "入选策略调优" })[v] || v + " · " + strategies[v];
  const ids = (x) => [phaseName(x.phase), label(x.v), x.n];
  const value = (x, k) => (x[k + "N"] ? pct(x[k]) + " (" + x[k + "N"] + ")" : "—");
  const done = rows.filter((r) => r.after).length;
  const caption = report.local ? "本地联调" : reasons.length ? "仅供分析" : "符合离线复核条件";
  const scoreTable = table(
    ["策略", "训练综合分"],
    s.scores.map((x) => [label(x.version), number(x.score)]),
  );
  const title = "专利检索 · 三项联合评测";
  const content = `<header><strong>${caption}　/　${done} / ${rows.length}</strong>
  ${embedded ? "" : "<h1>" + title + "</h1>"}<p>${esc(report.model || "本地规则")}　${esc(report.embedding)}　·　${report.population} 篇　·　${rows.filter((r) => !r.exclude.familyId).length} 题缺少同族号</p>
  <small>知识库 ${esc(report.buildId)}　评测 ${esc(report.runId)}</small></header>
  <aside>${esc(reasons.join("。") || "可提交工程师复核")}。本报告不应用任何平台参数。</aside>
  <p>仅汇总三步都完成的同一批题。括号内为可计分题数，横线表示缺少依据。弱标签来自原题高频词，单独列示。</p>
  <h2>01　技术特征拆解</h2>
  <p>本轮对比使用 ${esc(label(s.chosen))}。${report.local ? "未比较五种提示词。" : "A 使用平台原拆解，其他版本仅改变拆解提示。"} 含权利要求片段 ${rows.filter((r) => r.material.claim).length} 题，E 有有效关联词对 ${rows.filter((r) => r.raw?.E?.hints.length).length} 题。</p>
  ${scoreTable}
  ${table(
    ["分组", "版本", "题数", "特征遗漏", "重复率", "有原文引文", "人工核心词召回"],
    summary
      .filter((x) => versions.includes(x.v))
      .map((x) => [...ids(x), value(x, "omission"), pct(x.duplicate), pct(x.grounded), value(x, "recall")]),
  )}
  <h2>02　核心词权重</h2>
  <p>用 ${s.trainingGroups} 个训练组的${s.manual ? "人工标注" : "弱标签"}比较 ${s.choices.length} 组权重。基准为工具内等权实验，发明点贡献用模型标记的重要程度估算。</p>
  ${table(
    ["维度", "等权起点", "实验候选"],
    Object.keys(s.base).map((k) => [names[k], pct(s.base[k]), pct(s.candidate[k])]),
  )}
  ${table(
    ["分组", "版本", "题数", "人工精确率", "人工召回率", "人工 F1", "弱标签 F1"],
    summary.map((x) => [...ids(x), ...["precision", "recall", "f1", "weak"].map((k) => value(x, k))]),
  )}
  <h2>03　实际检索表现</h2>
  <p>R@50 以标注的相关专利为分母。P@20 要求前 20 位已返回的文献均已判定，空位计零。引证和 IPC 小类重合单列，不能替代相关性判断。</p>
  ${table(
    ["分组", "版本", "题数", "平均命中", "零命中率", "R@50", "P@20", "引证@50", "同小类@20"],
    summary.map((x) => [
      ...ids(x),
      number(x.count),
      pct(x.zero),
      ...["recall50", "precision20", "citation50", "sameIPC20"].map((k) => value(x, k)),
    ]),
  )}
  <h2>逐题复核</h2><p>逐词移除时，正的召回差表示保留该词可提高本题召回。只有一个词时不做空查询。完整原始记录见版本目录中的 JSON。</p>
  ${rows.map((row) => detail(row, s.chosen)).join("")}`;
  if (embedded) return content;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title><style>
  *{box-sizing:border-box}body{margin:0;background:#f4f7fa;color:#142f42;font:15px/1.6 "Microsoft YaHei",system-ui,sans-serif}
  main{max-width:1320px;margin:auto;padding:28px 4%}header{background:#12334b;color:white;padding:24px 30px;border-radius:12px}
  h1,h2,p{margin:8px 0}h1{font-size:26px}h2{font-size:20px;margin-top:28px}h4{margin-bottom:6px}
  header small{color:#b7d9e7;overflow-wrap:anywhere}header strong{color:#90ebd7}aside{border-left:4px solid #c57a18;padding:12px 18px;background:#fff7e5;margin:14px 0}
  .scroll{overflow:auto;border-radius:8px;border:1px solid #d3e0e8;margin:12px 0}table{border-collapse:collapse;width:100%;background:white;font-size:14px;font-variant-numeric:tabular-nums}
  td,th{padding:9px 12px;text-align:left;min-width:85px;max-width:620px;overflow-wrap:anywhere;border-bottom:1px solid #e3ebf1}th{white-space:nowrap;background:#e7eff5}tr:hover{background:#ebfaf7}
  details{padding:10px 15px;background:white;border-bottom:1px solid #dee6ec}summary{cursor:pointer;font-weight:600}p{overflow-wrap:anywhere}
  </style><main>${content}</main></html>`;
}
module.exports = { render, summarize };
