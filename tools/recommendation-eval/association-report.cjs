const { sections, labels, summarize } = require("./association-compare.cjs");
const esc = (x) =>
  String(x ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const pct = (n) => (Number.isFinite(n) ? (100 * n).toFixed(2) + "%" : "—");
const table = (header, rows) =>
  '<div class="scroll"><table><thead><tr>' +
  header.map((s) => "<th>" + esc(s) + "</th>").join("") +
  "</tr></thead><tbody>" +
  rows.map((cols) => "<tr>" + cols.map((s) => "<td>" + esc(s) + "</td>").join("") + "</tr>").join("") +
  "</tbody></table></div>";
function render(report, embedded = false) {
  const { state, mode, sample, index, groups, classes, results, semantic, held, stale } = report;
  const available = groups.map((g) => g.cls);
  const missing = classes.filter((c) => !available.includes(c));
  const tested = new Set(results.ipc.details.filter((r) => !r.failure).flatMap((r) => r.classes));
  const gaps = available.filter((c) => !tested.has(c));
  function section([kind, r]) {
    const ipc = kind === "ipc" || kind === "probes";
    const fields = ipc
      ? ["hit", "first", "recall", "mrr", "group", "subclass", "score"]
      : ["precision", "hit", "recall", "ndcg", "mrr", "score"];
    const names = {
      hit: "前五命中率",
      first: "首位命中率",
      recall: "前五召回率",
      precision: "前五准确率",
      ndcg: "nDCG@5",
      mrr: "MRR@5",
      score: "综合分",
      group: "大组命中率",
      subclass: "小类命中率",
    };
    const a = r.overall;
    const row = (name, s) => [
      name,
      s.n + "/" + s.total,
      ...fields.slice(0, 3).map((k) => pct(s.before?.[k]) + " → " + pct(s.after?.[k])),
      [s.wins, s.ties, s.losses].join(" / "),
    ];
    const cols = ["分组", "有效题", ...fields.slice(0, 3).map((k) => names[k]), "升 / 平 / 降"];
    const detail = [...r.details].sort((x, y) => (x.delta ?? -2) - (y.delta ?? -2));
    const valid = new Set(detail.filter((x) => !x.failure).flatMap((x) => x.classes));
    return `<section><h2>${labels[kind]}</h2><p>有效 ${a.n} / ${a.total} 题，原排序空结果 ${a.emptyBefore} 题，新排序空结果 ${a.emptyAfter} 题。前五中有关联证据 ${a.withEvidence} 题，顺序或内容改变 ${a.changed} 题。
    ${kind === "probes" ? "按 IPC 字典核对的示例，每部一题，单独展示。" : ipc ? "按登记分类号评分，任意一个完整号进入前五即计为命中。" : kind === "keywords" ? "固定题按主题分部，仅精确匹配参考词。" : "按标题以外的摘要或权利要求短语评分，仅反映相关词重合程度，不能证明同义关系。"}</p>
    ${table(
      ["指标", "原排序", "加入知识库", "变化（百分点）"],
      fields.map((k) => [
        names[k],
        pct(a.before?.[k]),
        pct(a.after?.[k]),
        a.n ? ((a.after[k] - a.before[k]) * 100).toFixed(2) : "—",
      ]),
    )}
    ${table(
      cols,
      sections.map((s) => row(s, r.sections[s])),
    )}
    ${
      kind === "keywords" || kind === "probes"
        ? ""
        : `<details><summary>按题目涉及的大类查看 · 多标签题分组可重叠，总分只计一次 · 有效覆盖 ${valid.size}/${available.length}</summary>${table(
            cols,
            [...available].sort().map((cls) => row(cls, summarize(detail.filter((d) => d.classes.includes(cls))))),
          )}</details>`
    }
    <details><summary>逐题对照 · 失败和退步项优先</summary>
    ${table(
      ["部或大类", "核心词与语境", "参考答案", "原前五", "新前五", "关联依据及共现篇数", "分差或异常"],
      detail.map((d) => [
        d.cls || d.section,
        d.input.keywords.join("、") + " · " + d.input.featureText,
        d.answers.join("、"),
        d.before?.join("、"),
        d.after?.join("、"),
        d.evidence?.map((x) => x.reason + " → " + x.term + " (" + x.n + ")").join("、"),
        d.failure || d.delta.toFixed(4),
      ]),
    )}</details></section>`;
  }
  const warnings = [
    report.textCount !== undefined &&
      report.textCount !== state.total &&
      "PostgreSQL 与文本索引篇数不同，本轮仅供排查。",
    sample && "样本库联调，不能据此判断全库效果。",
    mode !== "live" && "本地模式，未调用生成模型或向量模型。",
    stale && "评测期间源表或索引版本变化，本轮无效。",
    state.family < state.scanned && "部分文献缺少同族号，可能存在未识别的同族。",
    Object.values(results).some((s) => s.overall.n < s.overall.total) &&
      "存在失败题，重跑将仅补算失败或未完成题。",
  ].filter(Boolean);
  const content = `${embedded ? "" : "<h1>技术关联知识库 · 同题对比</h1>"}<p>${esc(index)} · 扫描 ${state.scanned} / ${state.total} 篇 · 含权利要求 ${state.claims} 篇 · 含同族号 ${state.family} 篇</p>
  <p>知识库版本 ${esc(report.buildId)} · 评测编号 ${esc(report.runId?.slice(0, 12))} · 文本索引 ${esc(report.textIndex)} · ${esc(report.textCount)} 篇</p>
  ${warnings.length ? "<aside>" + warnings.join(" ") + "</aside>" : ""}
  <p>${semantic ? esc(semantic.model) + " · 4096 维 · 同版本向量记录 " + semantic.count + " 条。" : ""}
  已排除 ${held} 篇留出文献及可识别的同族、同标题文献。每道题只采集一次推荐结果，使用固定参数对比。未应用到线上。</p>
  <p>缺少有效 IPC 的文献 ${state.noIpc} 篇，缺少可提取术语 ${state.noWords} 篇。语料包含 ${available.length} 个大类，IPC 有效覆盖 ${tested.size} 个。</p>
  <details><summary>查看覆盖缺口</summary><p>库内有文献但无有效 IPC 题 · ${esc(gaps.join("、") || "无")}</p><p>字典存在但专利表无文献 · ${esc(missing.join("、") || "无")}</p></details>
  ${Object.entries(results).map(section).join("")}
  <p>升平降按逐题综合分计算。IPC 综合分按 65% 召回率与 35% MRR 计算。关键词综合分按 60% nDCG 与 40% 准确率计算。无题或全部失败显示为 —。</p>`;
  if (embedded) return content;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>技术关联知识库 · 同题对比</title><style>
  *{box-sizing:border-box}body{background:#f1f5f8;color:#152f42;margin:0;font:15px/1.7 system-ui,"Microsoft YaHei",sans-serif}
  main{max-width:1100px;margin:24px auto;padding:3vw;background:white;border-top:6px solid #126864}h1{font-size:26px}h2{font-size:20px}
  section{margin-top:32px;border-top:1px solid #cadae2}aside{padding:12px 20px;background:#fff4df;color:#824b08}
  .scroll{overflow:auto;max-height:70vh;margin:12px 0}table{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums}
  th,td{padding:8px;border-bottom:1px solid #dde7ec;text-align:left;min-width:70px;overflow-wrap:anywhere}
  th{background:#e6f3f2;position:sticky;top:0}tr:hover{background:#f1f8fa}summary{cursor:pointer;color:#006361;padding:6px}
  </style><main>${content}</main></html>`;
}
module.exports = { render };
