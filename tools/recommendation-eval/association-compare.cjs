const { loadCases, normalize } = require("./samples.cjs");
const { measure } = require("./optimize.cjs");
const { extract } = require("./association-store.cjs");

const sections = "ABCDEFGH".split("");
const labels = {
  ipc: "IPC · 真实专利",
  probes: "IPC · 八部固定题",
  keywords: "关键词 · 固定参考词",
  related: "关键词 · 专利关联词弱标签",
};
const probes = [
  ["滴灌", "农田沿植株铺设带孔水管向根部供水", "A01G25/02"],
  ["焊缝跟踪", "机器人弧焊时实时纠正焊枪偏移", "B23K9/127"],
  ["化学镀铜", "无外加电流在工件表面还原铜层", "C23C18/38"],
  ["洗衣机", "用刷毛去除衣物上的污渍", "D06F9/00"],
  ["脚手架", "将外架锚固到建筑物的连墙构件", "E04G5/04"],
  ["离心泵", "输送液体的叶轮设计", "F04D29/22"],
  ["指纹识别", "对手指纹理图像的特征点作匹配", "G06V40/12"],
  ["无线供电", "不用导线向终端传输电能的电路", "H02J50/00"],
].map(([id, featureText, code]) => ({
  id,
  input: { keywords: [id], featureText },
  answers: [code],
  section: code[0],
}));
// Section denotes the topic of the question. It is never sent to the ranker.
const topics = {
  A: "滴灌 育苗盘 收割机 洗碗机 吸尘器",
  B: "焊缝跟踪 无人机 安全气囊 制动卡钳 转向节 反渗透膜 除尘器 土壤修复 输送带 堆垛机 机械抓手 注塑模具 超声波焊接 激光切割",
  C: "活性炭 污泥脱水 聚氨酯",
  D: "碳纤维",
  E: "脚手架 预制梁 防水卷材 隔音板",
  F: "换热器 滚珠丝杠 行星减速器 密封圈 离心泵",
  G: "激光雷达 压力传感器 光纤连接器 射频识别 指纹识别",
  H: "液冷板 充电桩 光伏组件 同步电动机 印刷电路板 电磁屏蔽 无线充电 柔性显示屏 耳机 锂电池隔膜 永磁体",
};
const extra = [
  ["D", "织机", "纺织车间经纬纱交织", "织布机|织造机|无梭织机|喷气织机|剑杆织机|织造设备|loom"],
  ["D", "纺纱机", "棉纤维加捻成纱", "细纱机|纺纱设备|环锭纺纱机|转杯纺纱机|纺机|锭子|spinning machine"],
  ["D", "染色机", "织物浸染处理", "染布机|染整设备|染色设备|溢流染色机|气流染色机|染缸|dyeing machine"],
  ["C", "电镀液", "金属制品表面镀铜", "镀液|电镀溶液|镀铜液|电镀浴|镀铜溶液|电解液|plating solution"],
];
function questionSets(bank) {
  const sectionByName = new Map(
    Object.entries(topics).flatMap(([s, topics]) => topics.split(" ").map((t) => [t, s])),
  );
  const keywords = loadCases().keywords.map((row) => ({ ...row, section: sectionByName.get(row.id) }));
  if (keywords.some((r) => !r.section)) throw Error("内置参考题缺少技术部。");
  for (const [section, id, featureText, answers] of extra)
    keywords.push({
      section,
      id,
      input: { keywords: [id], featureText },
      answers: answers.split("|").map(normalize),
    });
  const ipc = [],
    related = [];
  for (const { cls, id, input, exclude, codes, gold } of bank.rows) {
    const question = {
      cls,
      classes: [...new Set(codes.map((x) => x.slice(0, 3)))],
      section: cls[0],
      id,
      input,
      exclude,
    };
    ipc.push({ ...question, answers: codes });
    related.push({ ...question, answers: gold.map(normalize) });
  }
  return { ipc, probes, keywords, related };
}

// Fixed comparison, never fit on evaluation answers. Keep query-only input explicit.
async function augment(kind, input, baseline, links, allow) {
  const core = input.keywords.map(normalize);
  const pieces = [...new Set(core.flatMap((w) => [w, ...extract(w).keys()]))];
  const context =
    kind === "ipc"
      ? [...extract(input.featureText).keys()].filter((x) => x.length >= 3 && !pieces.includes(x))
      : [];
  const evidence = new Map();
  function add(term, score, n, reason) {
    if (core.includes(term) || !allow(kind, term, core)) return;
    const old = evidence.get(term);
    if (!old || old.score < score) evidence.set(term, { term, score, n, reason });
  }
  for (const key of [...pieces, ...context].slice(0, 8)) {
    const factor = core.includes(key) ? 1 : pieces.includes(key) ? 0.55 : 0.4;
    const ipc = await links(key, "ipc");
    if (kind === "ipc") {
      for (const { term, score, n } of ipc) add(term, factor * score, n, key);
    } else {
      for (const { term, score, n } of await links(key, "keywords")) add(term, factor * score, n, key);
      for (const via of ipc.slice(0, 3)) {
        if (via.score < 0.08) continue;
        for (const { term, score, n } of await links("#" + via.term, "keywords"))
          add(term, factor * 0.65 * Math.sqrt(score * via.score), Math.min(n, via.n), via.term);
      }
    }
  }
  const scores = new Map();
  for (const [i, term] of baseline.slice(0, 12).entries()) {
    const key = normalize(term);
    if (!scores.has(key)) scores.set(key, { term, prior: 1 - i * 0.05 });
  }
  for (const [key, link] of evidence) {
    if (link.n >= 3 && link.score >= 0.18 && !scores.has(key)) scores.set(key, { term: link.term, prior: 0.67 });
  }
  const top = [...scores]
    .map(([key, row]) => ({
      ...row,
      link: evidence.get(key),
      score: row.prior + Math.min(0.42, (evidence.get(key)?.score || 0) * 0.78),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
  return { after: top.map((x) => x.term), evidence: top.flatMap((x) => (x.link ? [x.link] : [])) };
}

function metrics(kind, row, items) {
  const ipc = kind === "ipc";
  const m = measure(ipc ? "ipc" : "keywords", row, items);
  delete m.negative;
  const hit = (fn) => Number(items.slice(0, 5).some((s) => row.answers.some((a) => fn(a) === fn(normalize(s)))));
  return {
    ...m,
    hit: hit((s) => s),
    ...(ipc
      ? {
          first: Number(!!items[0] && row.answers.includes(normalize(items[0]))),
          group: hit((s) => s.split("/")[0]),
          subclass: hit((s) => s.slice(0, 4)),
        }
      : {}),
  };
}
function summarize(rows) {
  const valid = rows.filter((r) => !r.failure);
  const mean = (side) =>
    valid.length
      ? Object.fromEntries(
          Object.keys(valid[0][side]).map((k) => [
            k,
            valid.reduce((sum, row) => sum + row[side][k], 0) / valid.length,
          ]),
        )
      : null;
  const wins = valid.filter((r) => r.delta > 1e-9).length,
    losses = valid.filter((r) => r.delta < -1e-9).length;
  return {
    total: rows.length,
    n: valid.length,
    withEvidence: valid.filter((r) => r.evidence.length).length,
    emptyBefore: valid.filter((r) => !r.before.length).length,
    emptyAfter: valid.filter((r) => !r.after.length).length,
    before: mean("base"),
    after: mean("trial"),
    wins,
    losses,
    ties: valid.length - wins - losses,
    changed: valid.filter((r) => JSON.stringify(r.before) !== JSON.stringify(r.after)).length,
  };
}
async function compare({ sets, collect, links, allow, cache, ranking, progress = () => {} }) {
  const results = {};
  let paused = false;
  for (const [kind, rows] of Object.entries(sets)) {
    const details = [];
    for (const row of rows) {
      const key = kind + ":" + row.id;
      const track = ranking && (kind === "ipc" || kind === "keywords");
      let record = paused ? { ...row, failure: "暂停，等待续跑" } : await cache?.get(key);
      if (!paused && track && ranking.required && !ranking.compatible(kind, record?.grid)) record = undefined;
      if (!record) {
        const query = { id: row.id, input: row.input, exclude: row.exclude };
        const info = { ...query, section: row.section, cls: row.cls, classes: row.classes, answers: row.answers };
        const mode = kind === "ipc" || kind === "probes" ? "ipc" : "keywords";
        let baseline, grid;
        try {
          if (track) {
            ({ baseline, grid } = await ranking.collect(kind, query));
          } else baseline = await collect(mode, query);
        } catch (e) {
          record = { ...info, failure: e.reason || "采集失败，请核查模型、索引或连接" };
        }
        if (!record) {
          const { after, evidence } = await augment(mode, query.input, baseline, links, allow);
          const before = baseline.slice(0, 5);
          const base = metrics(mode, row, before),
            trial = metrics(mode, row, after);
          record = { ...info, before, after, evidence, base, trial, delta: trial.score - base.score, grid };
          await cache?.put(key, record);
        }
      }
      const { grid, ...detail } = record;
      if (track && grid) ranking.remember(kind, row.id, grid);
      details.push(detail);
      if (!paused && progress(kind, details.length, rows.length, record.failure) === false) paused = true;
    }
    results[kind] = {
      overall: summarize(details),
      sections: Object.fromEntries(sections.map((s) => [s, summarize(details.filter((r) => r.section === s))])),
      details,
    };
  }
  return results;
}
module.exports = { sections, labels, questionSets, augment, metrics, summarize, compare };
