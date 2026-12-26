const { partition, normalize } = require("./samples.cjs");

// 基准排在首位；同分时保留原权重。每次仅在两个维度间转移 5 或 10 个百分点。
function variants(base, defaults) {
  const result = [base];
  const keys = Object.keys(base);
  for (const delta of [5, 10]) for (const from of keys) for (const to of keys) {
    if (from === to || base[from] * 100 < delta + 1 || base[to] * 100 + delta > 60) continue;
    const w = { ...base };
    w[from] = Number((base[from] - delta / 100).toFixed(8));
    w[to] = Number((base[to] + delta / 100).toFixed(8));
    result.push(w);
  }
  if (!result.some(w => keys.every(key => w[key] === defaults[key]))) result.push(defaults);
  return result;
}

const gain = (_, index) => 1 / Math.log2(index + 2);
const sum = (a,b) => a + b;
function measure(kind, row, predictions) {
  const top = [...new Set(predictions.map(normalize))].slice(0, 5);
  const hits = top.map(s => row.answers.includes(s));
  const count = hits.filter(Boolean).length;
  const recall = count / row.answers.length;
  const mrr = count ? 1 / (hits.indexOf(true) + 1) : 0;
  if (kind === "keywords") {
    const ideal = row.answers.slice(0, 5).map(gain).reduce(sum, 0);
    const ndcg = hits.map((hit,i) => hit ? gain(hit,i) : 0).reduce(sum,0) / ideal;
    const precision = count / 5;
    return { score: .6 * ndcg + .4 * precision, precision, ndcg, recall, mrr };
  }
  const negative = top.filter(s => row.negative?.includes(s)).length;
  return { score: .65 * recall + .35 * mrr - .1 * negative, recall, mrr, negative };
}

function average(rows) {
  if (!rows.length) return null;
  return Object.fromEntries(Object.keys(rows[0]).map(key => [key, rows.reduce((total, row) => total + row[key], 0) / rows.length]));
}

async function optimize({ kind, rows, seed, base, defaults, collect, progress = () => {} }) {
  const sets = partition(rows, seed);
  const weights = variants(base, defaults);
  const details = [], failures = [];
  const train = [], validation = [];
  let chosen = 0, consecutive = 0;
  const summary = {};
  for (const [phase, groups] of Object.entries(sets)) {
    const options = phase === "train" ? weights : [base, weights[chosen]];
    const records = phase === "train" ? train : validation;
    for (const { key, group } of groups) for (const row of group) {
      const start = Date.now();
      let data;
      try {
        data = await collect(kind, row);
      } catch (error) {
        // 只保存分类后的故障，不记录外部接口响应或携带凭据的地址。
        const reason = error.reason || "请求失败，请检查模型、索引与网络";
        failures.push({ id: row.id, phase, reason });
        progress(phase, details.length + failures.length, rows.length, reason);
        if (++consecutive >= 4) throw Error(`${kind} 连续 4 题失败，已停止该项评测。最近原因为${reason}。`);
        continue;
      }
      consecutive = 0;
      const ms = Date.now() - start;
      const predictions = options.map(w => data.replay(w).slice(0, 5));
      const metrics = predictions.map(items => measure(kind, row, items));
      const record = {
        id: row.id, group: key, phase, query: row.input.keywords.join("、"), answers: row.answers,
        before: predictions[0], ms, sample: data.sample,
      };
      details.push(record);
      records.push({ record, predictions, metrics });
      progress(phase, details.length + failures.length, rows.length);
    }
    const means = options.map((_, i) => average(records.map(r => r.metrics[i])));
    if (phase === "train") {
      for (let i = 1; i < means.length; i++) {
        if (means[i]?.score > means[chosen]?.score + 1e-9) chosen = i;
      }
    }
    const trial = phase === "train" ? chosen : 1;
    summary[phase] = { n: records.length, groups: new Set(records.map(r => r.record.group)).size,
      baseline: means[0], candidate: means[trial] };
    for (const { record, predictions, metrics } of records) {
      record.after = predictions[trial];
      record.delta = metrics[trial].score - metrics[0].score;
    }
  }
  const reasons = [];
  const { baseline, candidate } = summary.validation;
  if (kind === "ipc" && details.filter(row => row.sample > 0).length < details.length / 2) reasons.push("至少一半题目缺少相似专利证据");
  if (!chosen) reasons.push("训练集没有优于当前权重的组合");
  if (summary.train.groups < 20 || summary.validation.groups < 10) reasons.push("有效独立题组不足（训练至少 20 组，验证至少 10 组）");
  for (const [phase, groups] of Object.entries(sets)) {
    if (summary[phase].n < groups.reduce((n, group) => n + group.group.length, 0) * .90)
      reasons.push(phase === "train" ? "训练集有效率不足 90%" : "验证集有效率不足 90%");
  }
  if (baseline && candidate) {
    if (candidate.score - baseline.score < .005 - 1e-9) reasons.push("验证集综合分提升不足 0.005");
    const guard = kind === "keywords" ? "precision" : "recall";
    if (candidate[guard] + 1e-9 < baseline[guard]) reasons.push(kind === "keywords" ? "前五参考词命中率下降" : "前五分类召回率下降");
    if (kind === "ipc" && candidate.negative > baseline.negative + 1e-9) reasons.push("验证集误荐分类增多");
    const wins = validation.filter(r => r.record.delta > 1e-9);
    if (new Set(wins.map(r => r.record.group)).size < 2) reasons.push("改善不足两个独立验证题组");
  }
  const times = details.map(d => d.ms).sort((a,b) => a-b);
  return {
    kind, size: rows.length, variants: weights.length, base, candidate: weights[chosen],
    approved: !reasons.length, reasons, ...summary, p95Ms: times[Math.ceil(times.length * .95)-1] ?? null,
    details, failures,
  };
}
module.exports = { variants, measure, optimize };
