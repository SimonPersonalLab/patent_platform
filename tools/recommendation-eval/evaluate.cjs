const { readFileSync } = require("node:fs");

const unique = list => [...new Set(list.map(s => s.normalize("NFKC").toUpperCase().replace(/\s+/g, "")).filter(Boolean))];
const ratio = (hits, all) => all ? hits / all : null;
const overlap = (items, expected) => items.filter(x => expected.includes(x)).length;
function score({ expected, actual }) {
  const core = unique(expected.core || []);
  const useful = unique([...core, ...(expected.expansions || [])]);
  const keywords = unique(actual.keywords || []);
  const codes = unique(expected.ipc || []);
  const ipc = unique(actual.ipc || []).slice(0, 5);
  const rank = ipc.findIndex(code => codes.includes(code)) + 1;
  const known = unique(expected.patents || []);
  const patents = unique(actual.patents || []).slice(0, 50);
  const top = patents.slice(0, 20);
  const rejected = unique(expected.irrelevantPatents || []);
  const offered = unique(actual.offered || []);
  return {
    keywordPrecision: useful.length && actual.keywords ? ratio(overlap(keywords, useful), keywords.length) : null,
    coreRecall: actual.keywords ? ratio(overlap(core, keywords), core.length) : null,
    ipcRecall5: actual.ipc ? ratio(overlap(ipc, codes), codes.length) : null,
    ipcMRR: codes.length && actual.ipc ? (rank ? 1 / rank : 0) : null,
    negativeIpcHits5: actual.ipc && expected.negativeIpc?.length ? overlap(ipc, unique(expected.negativeIpc)) : null,
    patentRecall50: actual.patents ? ratio(overlap(patents, known), known.length) : null,
    // 只有前排结果逐篇判过相关性时才报告精度，避免把未标注文献当成负例。
    patentPrecision20: top.every(p => known.includes(p) || rejected.includes(p)) ? ratio(overlap(top, known), top.length) : null,
    adoption: actual.accepted ? ratio(overlap(offered, unique(actual.accepted)), offered.length) : null,
  };
}
function evaluate(rows) {
  const results = rows.map(score);
  const metrics = {};
  for (const name of Object.keys(results[0] || {})) {
    const values = results.map(item => item[name]).filter(Number.isFinite);
    metrics[name] = { n: values.length, mean: ratio(values.reduce((a, b) => a + b, 0), values.length) };
  }
  const times = rows.map(row => row.actual.ms).filter(Number.isFinite).sort((a,b) => a-b);
  return { samples: rows.length, metrics, p95Ms: times[Math.ceil(times.length * .95) - 1] ?? null };
}
module.exports = { score, evaluate };
if (require.main === module) {
  (async () => {
    const rows = JSON.parse(readFileSync(process.argv[2], "utf8"));
    if (process.argv.includes("--live-ipc")) {
      const url = "http://127.0.0.1:3000/api/report/ipc-recommendations";
      if (rows.some(row => !row.input?.keywords?.length)) throw Error("请先填写每个样本的 input.keywords。");
      const query = async input => {
        const response = await fetch(url, {
          method: "POST", body: JSON.stringify(input), headers: {"content-type":"application/json"},
        });
        if (!response.ok) throw Error("IPC HTTP " + response.status);
        return response.json();
      };
      // 计时不包括编译与向量预热，预热期间不反复触发模型。
      const warmup = await query(rows[0].input);
      if (warmup.refreshing) {
        for (let attempt = 0; attempt < 60; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 2500));
          const status = await (await fetch(url)).json();
          if (status.state === "ready") break;
          if (status.state === "failed" || attempt === 59) throw Error("IPC 向量未就绪");
        }
      }
      for (const row of rows) {
        const start = Date.now();
        const data = await query(row.input);
        if ((data.warning && data.items?.length) || data.refreshing || data.unverified) throw Error(data.warning || "未核实推荐");
        row.actual = { ipc: data.items.map(i => i.code), ms: Date.now() - start };
      }
    }
    console.log(JSON.stringify({ ...evaluate(rows), results: rows.map(r => ({ id:r.id, ...r.actual })) }, null, 2));
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}
