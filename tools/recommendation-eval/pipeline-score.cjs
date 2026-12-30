const { normalize, partition } = require("./samples.cjs");
const { variants } = require("./optimize.cjs");
const { candidates } = require("./pipeline-model.cjs");
const names = {
  impact: "发明点贡献代理",
  specificity: "IDF",
  semantic: "语义相关度",
  domain: "IPC 集中度",
  association: "共现",
  integrity: "完整性",
};
const unique = (items) => [...new Set(items)];
const avg = (values) => {
  const numbers = values.filter(Number.isFinite);
  return numbers.length ? numbers.reduce((n, x) => n + x, 0) / numbers.length : null;
};
const termsOf = (groups) => unique(groups.flat(2));
const rawGroups = (features) =>
  features
    .map((f) => (f.groups.length ? f.groups.map((g) => g.keywords) : f.keywords.map((w) => [w])))
    .filter((f) => f.length);

function coverage(features, expected) {
  const texts = features.map((f) => normalize(f.text));
  const located = features.filter((f) => f.quotes.length > 0).length;
  const missing = (expected || []).filter(
    (anchors) => !texts.some((text) => anchors.every((word) => text.includes(word))),
  );
  return {
    omission: expected?.length ? missing.length / expected.length : null,
    duplicate: texts.length ? 1 - unique(texts).length / texts.length : null,
    grounded: texts.length ? located / texts.length : 0,
    pending: features.filter((f) => f.pending).length,
    missing,
  };
}
function coreMetrics(groups, answers) {
  if (!answers?.length) return { precision: null, recall: null, f1: null };
  const actual = unique(termsOf(groups).map(normalize));
  const hit = actual.filter((x) => answers.includes(x)).length;
  return {
    precision: hit / Math.max(1, actual.length),
    recall: hit / answers.length,
    f1: (2 * hit) / (actual.length + answers.length),
  };
}
function retrieval(row, { count, hits }) {
  const top = hits.slice(0, 20);
  const { patents = [], irrelevantPatents = [], citations = [] } = row.expected || {};
  const judged = new Set([...patents, ...irrelevantPatents]);
  const recall = (refs) => (refs.length ? hits.filter((h) => refs.includes(h.id)).length / refs.length : null);
  const subclasses = new Set(row.codes.map((k) => k.slice(0, 4)));
  return {
    count,
    zero: Number(count === 0),
    recall50: recall(patents),
    precision20:
      judged.size && top.every((h) => judged.has(h.id))
        ? top.filter((h) => patents.includes(h.id)).length / 20
        : null,
    judged20: top.filter((h) => judged.has(h.id)).length,
    citation50: recall(citations),
    sameIPC20: top.filter((h) => h.ipc.some((code) => subclasses.has(code))).length / 20,
  };
}
function delta(a, b) {
  return Object.fromEntries(
    ["count", "recall50", "precision20", "citation50", "sameIPC20"].map((k) => [
      k,
      Number.isFinite(a[k]) && Number.isFinite(b[k]) ? a[k] - b[k] : null,
    ]),
  );
}

async function trial(row, groups, search, ablate = false) {
  const result = await search(row, groups);
  const metrics = retrieval(row, result);
  const marginal = [];
  if (ablate)
    for (const term of termsOf(groups)) {
      const without = groups
        .map((f) => f.map((g) => g.filter((w) => normalize(w) !== normalize(term))).filter((g) => g.length))
        .filter((f) => f.length);
      if (!without.length) {
        marginal.push({ term, without: null, delta: null });
        continue;
      }
      const other = retrieval(row, await search(row, without));
      marginal.push({ term, without: other, delta: delta(metrics, other) });
    }
  return { groups, metrics, marginal, hits: result.hits };
}

async function scoreFeatures(row, features, engine) {
  const all = features.map((f) => candidates(f, engine.policy));
  const statistics = new Map();
  for (const term of termsOf(all)) {
    const hits = await engine.search(row, [[[term]]], true);
    const codes = await engine.lookup(normalize(term), "ipc");
    const relations = await engine.lookup(normalize(term), "keywords");
    const prefix = new Map();
    for (const { term: code, n } of codes) {
      const key = code.slice(0, 4);
      prefix.set(key, (prefix.get(key) || 0) + n);
    }
    const total = codes.reduce((sum, r) => sum + r.n, 0);
    const dist = total ? Math.max(...prefix.values()) / (total + 3) : 0;
    const size = Math.max(1, engine.population - row.excluded.length);
    const idf = hits.count ? Math.max(0, Math.log((1 + size) / (1 + hits.count)) / Math.log(1 + size)) : 0;
    statistics.set(term, { count: hits.count, specificity: idf, domain: dist, relations });
  }
  const scored = [];
  for (const [i, f] of features.entries()) {
    const words = all[i].flat().map(normalize);
    const groups = [];
    for (const group of all[i]) {
      const members = [];
      for (const term of group) {
        const { count, specificity, domain, relations } = statistics.get(term);
        const key = normalize(term);
        const concept = f.concepts.find((c) => normalize(c.term) === key);
        const selected = f.keywords.some((w) => normalize(w) === key);
        const impact = { 核心: 1, 重要: 0.75, 补充: 0.3, 背景: 0 }[concept?.priority] ?? (selected ? 0.7 : 0.4);
        const association = Math.max(
          0,
          ...relations.filter((x) => x.term !== key && words.includes(x.term)).map((x) => x.score),
        );
        const integrity = words.some((x) => x !== key && x.includes(key)) ? 0.35 : 1;
        const semantic = engine.similarity ? await engine.similarity(f.text, term) : null;
        members.push({ term, count, signals: { impact, specificity, semantic, domain, association, integrity } });
      }
      groups.push(members);
    }
    scored.push(groups);
  }
  return scored;
}

function rank(scored, weights) {
  const score = (word) => Object.entries(weights).reduce((s, [k, w]) => s + w * word.signals[k], 0);
  return scored
    .map((groups) =>
      groups
        .map((members) => ({
          words: members.map((w) => w.term),
          score: Math.max(...members.map(score)),
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .map((group) => group.words),
    )
    .filter((f) => f.length);
}
function splitRows(rows, seed) {
  const split = partition(rows, seed);
  return Object.entries(split).flatMap(([phase, groups]) =>
    groups.flatMap(({ key, group }) => group.map((row) => ({ ...row, phase, groupKey: key }))),
  );
}
function byGroup(rows, metric) {
  const grouped = new Map();
  for (const r of rows) {
    if (!grouped.has(r.groupKey)) grouped.set(r.groupKey, []);
    grouped.get(r.groupKey).push(metric(r));
  }
  return avg([...grouped.values()].map(avg));
}
const labeled = (row) => !!row.expected?.core?.length;
const answers = (row) => (labeled(row) ? row.expected.core : row.weak);

// Freeze the prompt and candidate weights using training groups only. No service calls while replaying.
function selectPrompt(rows, versions) {
  const train = rows.filter((r) => r.phase === "train" && r.raw && answers(r)?.length);
  const manual = train.some(labeled);
  const fitRows = train.filter((r) => labeled(r) === manual);
  const scores = versions.map((version) => {
    const score = byGroup(fitRows, (r) => {
      const raw = r.raw[version];
      const f1 = coreMetrics(raw.groups, answers(r)).f1;
      return avg([
        f1,
        1 - raw.coverage.duplicate,
        raw.coverage.grounded,
        raw.coverage.omission === null ? null : 1 - raw.coverage.omission,
      ]);
    });
    return { version, score };
  });
  const chosen = scores.reduce((best, s) => (s.score > best.score + 1e-9 ? s : best)).version;
  return { chosen, scores, manual };
}
function fit(rows, prompt, local) {
  const { manual } = prompt;
  const fitRows = rows.filter(
    (r) => r.phase === "train" && r.scored && labeled(r) === manual && answers(r)?.length,
  );
  const keys = Object.keys(names).filter((k) => !local || k !== "semantic");
  const base = Object.fromEntries(keys.map((k) => [k, 1 / keys.length]));
  const choices = variants(base, base).map((weights) => ({
    weights,
    score: byGroup(fitRows, (r) => coreMetrics(rank(r.scored, weights), answers(r)).f1),
  }));
  const best = choices.reduce((a, b) => (b.score > a.score + 1e-9 ? b : a));
  return {
    ...prompt,
    base,
    choices,
    candidate: best.weights,
    trainingGroups: new Set(fitRows.map((r) => r.groupKey)).size,
  };
}
function assessment(rows, selection, { sample, stale, local, mismatch }) {
  const reasons = [];
  const valid = rows.filter((r) => r.phase === "validation" && r.after && labeled(r));
  const train = rows.filter((r) => r.phase === "train" && r.after && labeled(r));
  const groups = (set) => new Set(set.map((r) => r.groupKey)).size;
  const adjusted = (r) => coreMetrics(r.after.groups, answers(r)).f1;
  const baseline = (r) => coreMetrics(r.raw.A.groups, answers(r)).f1;
  const equal = (r) => coreMetrics(r.equal.groups, answers(r)).f1;
  if (local) reasons.push("本地联调未运行文字模型或向量模型");
  if (sample) reasons.push("样本库仅供联调");
  if (stale || mismatch) reasons.push("数据版本变化或文献数不一致");
  if (rows.some((r) => r.error)) reasons.push("有未完成题，请续跑");
  if (groups(train) < 20 || groups(valid) < 10)
    reasons.push("独立人工核心词标注不足，训练至少 20 组，验证至少 10 组");
  if (!selection.manual) reasons.push("未使用人工标注选参，弱标签仅作探索");
  if (local || !valid.length) return reasons;
  if (selection.choices.every((c) => c.score <= selection.choices[0].score + 1e-9))
    reasons.push("训练集没有优于等权的组合");
  const annotated = valid.filter((r) => r.expected.features?.length);
  if (groups(annotated) < 10) reasons.push("标注特征锚点的独立验证组少于 10 组");
  else if (
    byGroup(annotated, (r) => r.raw[selection.chosen].coverage.omission) >
    byGroup(annotated, (r) => r.raw.A.coverage.omission)
  )
    reasons.push("候选策略特征遗漏率上升");
  if (
    byGroup(valid, adjusted) < byGroup(valid, baseline) + 0.005 ||
    byGroup(valid, adjusted) < byGroup(valid, equal) + 0.005 ||
    groups(valid.filter((r) => adjusted(r) > baseline(r))) < 2
  )
    reasons.push("验证集核心词 F1 提升不足或改善组数不足");
  const matched = valid.filter(
    (r) => r.expected.patents?.length && [r.raw.A, r.after].every((x) => Number.isFinite(x.metrics.precision20)),
  );
  if (groups(matched) < 10) reasons.push("完整相关性标注的验证组少于 10 组");
  else if (
    ["recall50", "precision20"].some(
      (k) => byGroup(matched, (r) => r.after.metrics[k]) < byGroup(matched, (r) => r.raw.A.metrics[k]),
    )
  )
    reasons.push("标注题的专利召回或精确率下降");
  if (byGroup(valid, (r) => r.after.metrics.zero) > byGroup(valid, (r) => r.raw.A.metrics.zero))
    reasons.push("零命中率升高");
  return reasons;
}
module.exports = {
  names,
  avg,
  coverage,
  rawGroups,
  coreMetrics,
  retrieval,
  trial,
  scoreFeatures,
  rank,
  splitRows,
  selectPrompt,
  fit,
  assessment,
  answers,
  labeled,
};
