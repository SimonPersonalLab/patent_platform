const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const labels = {
  keywords: "关键词扩展", ipc: "IPC 分类", semantic: "语义相似", specificity: "区分度",
  cooccurrence: "共现", domain: "领域", source: "来源", feature: "特征语义", neighbors: "相似专利",
  lexical: "字典匹配", core: "核心词语义", score: "综合分", precision: "Precision@5", recall: "Recall@5",
  mrr: "MRR@5", ndcg: "nDCG@5", negative: "误荐数 / 题",
};
const escape = value => String(value).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const number = n => Number.isFinite(n) ? n.toFixed(4) : "—";
const diff = n => `<span class="${n > 0 ? "up" : n < 0 ? "down" : ""}">${n > 0 ? "+" : ""}${number(n)}</span>`;
const table = (headers, body) => `<div class="scroll"><table><thead><tr>${headers.map(h => "<th>" + h + "</th>").join("")}</tr></thead><tbody>${body.join("")}</tbody></table></div>`;
const tr = values => "<tr>" + values.map(v => "<td>" + v + "</td>").join("") + "</tr>";
const pct = value => +(value * 100).toFixed(2) + "%";

function section(result) {
  const { kind, train, validation, base, candidate, reasons, approved, details, failures } = result;
  const heading = `<h2>${labels[kind]} <small class="${approved ? "up" : ""}">${approved ? "通过验证，建议采用" : "保留现有权重"}</small></h2>`;
  const note = reasons.length ? `<p>${escape(reasons.join("。"))}。</p>` : "";
  if (!validation) return heading + note;
  const changes = Object.keys(base).map(key =>
    tr([labels[key], pct(base[key]), pct(candidate[key]), pct(approved ? candidate[key] : base[key])]));
  const scores = [validation,train].flatMap(set =>
    Object.keys(set.baseline || {}).map(key => tr([
      set === train ? "训练" : "验证", labels[key], number(set.baseline[key]), number(set.candidate[key]),
      diff(set.candidate[key] - set.baseline[key]),
    ])));
  const examples = [...details].sort((a,b) => a.phase.localeCompare(b.phase) * -1 || a.delta - b.delta)
    .map(row => tr([row.phase === "train" ? "训练" : "验证", escape(row.query), escape(row.answers.join("、")),
      escape(row.before.join("、") || "—"), escape(row.after.join("、") || "—"), diff(row.delta)]));
  return heading + note + `<p>有效 ${details.length} / ${result.size} 题 · 训练 ${train.groups} 组 · 验证 ${validation.groups} 组 · 比较 ${result.variants} 组权重 · 取候选 P95 ${result.p95Ms ?? "—"} ms</p>`
    + table(["题组","指标","当前","候选","变化"], scores)
    + table(["评分项","当前权重","候选权重","建议权重"], changes)
    + `<details><summary>查看逐题结果 · 验证集退步项优先</summary>${table(["题组","主题","参考答案","当前前五","候选前五","分差"], examples)}</details>`
    + (failures.length ? `<details open><summary>未计入的 ${failures.length} 题</summary>${table(["编号","原因"], failures.map(f => tr([escape(f.id),escape(f.reason)])))}</details>` : "");
}

function html(report) {
  const { info, results, run, seed } = report;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>推荐评测 · ${escape(run)}</title>
<style>
*{box-sizing:border-box}body{background:#f2f5fa;color:#1c3452;font:15px/1.7 "Microsoft YaHei",sans-serif;margin:0}
main{max-width:1040px;margin:32px auto;padding:4vw;background:white;border-top:5px solid #235985}
h1{margin:0;font-size:27px}h2{border-top:1px solid #c4d4e5;padding-top:20px;margin-top:36px}
p,small{color:#526983}small{font-size:14px;margin-left:12px}b{color:#153956}header{padding:14px 18px;background:#edf4fa;border-left:4px solid #3775ad}
.scroll{overflow:auto;max-height:68vh;margin:16px 0}table{width:100%;border-collapse:collapse;text-align:left;font-variant-numeric:tabular-nums;font-size:14px}
td,th{min-width:88px;padding:8px 12px;border-bottom:1px solid #e3eaf1;overflow-wrap:anywhere}th{background:#edf4fa;position:sticky;top:0}tr:hover{background:#f7fafc}
.up{color:#087255}.down{color:#a24122}summary{cursor:pointer;color:#205a90;font-weight:bold}details{margin:20px 0}details td{min-width:122px}
@media print{body,main{margin:0;background:white}.scroll{max-height:none}details{display:none}h2{break-before:auto}tr{break-inside:avoid}}
</style><main><h1>关键词与 IPC 推荐评测</h1>
<p>${escape(run)} · 抽样种子 ${seed} · ${report.custom ? "自备题库" : "内置参考词与专利库抽样"}</p>
<header><b>${escape(info.index)} · ${info.population.toLocaleString("zh-CN")} 篇专利 · ${info.ipc.toLocaleString("zh-CN")} 条 IPC 向量</b><br>
${escape(info.embedding)}${info.model ? " · " + escape(info.model) : ""}<br>
${info.sample ? "样本库诊断，不可应用。" : results.some(r => r.approved) ? "有候选通过验证。确认应用并重启服务后生效。" : "本轮没有建议变更的权重。"}
</header>
${results.map(section).join("")}
<h2>如何阅读</h2>
<p>候选权重由训练集选出，验证集只用于决定是否建议采用。关键词按参考扩展词精确匹配，IPC 按完整分类号匹配。前五未返回的位置按未命中计。参考答案不一定覆盖所有合理结果。误荐数越低越好，其余质量指标越高越好。</p>
<p>${report.custom ? "请独立复核自备题库的标注。" : `关键词使用示例参考词。IPC 使用已公开文献的登记分类作弱标签，排除题目自身。其中 ${report.familyCount} 题有同族号，可额外排除同族。缺少同族号的题目可能高估效果。`}</p>
<p>推荐分数不代表正式检索召回率。逐题比较复用相同的候选和统计数据，不包含模型备用分类。应用前请复核退步项。</p></main></html>`;
}

function atomic(file, contents) {
  fs.mkdirSync(path.dirname(file), {recursive:true});
  const tmp = file + "." + randomUUID() + ".tmp";
  fs.writeFileSync(tmp, contents, "utf8");
  fs.renameSync(tmp, file);
}
const json = data => JSON.stringify(data, null, 2) + "\n";
const read = file => JSON.parse(fs.readFileSync(file,"utf8"));

function save(dir, report, base) {
  const folder = path.join(dir, report.run);
  const approved = report.results.filter(r => r.approved && !report.info.sample);
  const weights = structuredClone(base);
  for (const r of approved) weights[r.kind] = r.candidate;
  const profile = { version:1, run:report.run, fingerprint:report.info.fingerprint, base, weights, approved:approved.map(r => r.kind) };
  const page = html(report);
  atomic(path.join(folder,"report.json"), json(report));
  atomic(path.join(folder,"report.html"),page);
  atomic(path.join(folder,"proposed.json"),json(profile));
  atomic(path.join(dir,"latest.html"),page);
  atomic(path.join(dir,"latest.json"),json(profile));
  return profile;
}

function apply(runtime, rollback = false, expectedRun) {
  const file = runtime.weightsPath;
  const dir = path.dirname(file);
  const backup = path.join(dir, "previous.json");
  if (rollback) {
    if (!fs.existsSync(backup)) throw Error("没有可以恢复的上一版权重。");
    const previous = read(backup);
    runtime.parseWeights(previous);
    atomic(file,json(previous));
    fs.unlinkSync(backup);
    return;
  }
  const proposal = path.join(dir,"latest.json");
  if (!fs.existsSync(proposal)) throw Error("请先完成评测。");
  const profile = read(proposal);
  if (!profile.approved?.length) throw Error("本轮没有通过验证的候选。");
  if (expectedRun && profile.run !== expectedRun) throw Error("最新评测记录已改变，请重新查看。");
  const weights = runtime.parseWeights(profile);
  const base = runtime.readWeights();
  if (profile.fingerprint !== runtime.fingerprint || JSON.stringify(profile.base) !== JSON.stringify(base))
    throw Error("索引、模型配置或当前权重已变化，请重新评测。");
  for (const kind of ["ipc","keywords"]) {
    if (!profile.approved.includes(kind) && JSON.stringify(weights[kind]) !== JSON.stringify(base[kind]))
      throw Error("未通过验证的参数被修改。");
  }
  atomic(backup,json({ version:1, weights:base }));
  atomic(file,json({ version:1, run:profile.run, weights }));
}
module.exports = { save, apply, html, labels, atomic, section };
