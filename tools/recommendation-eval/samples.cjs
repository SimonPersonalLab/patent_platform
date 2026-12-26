const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const hash = text => createHash("sha256").update(text).digest("hex");
const normalize = s => s.normalize("NFKC").toUpperCase().replace(/\s+/gu, "");
const ipc = value => normalize(value).replace(/\(\d{4}\.\d{2}\)$/, "");
const ipcPattern = /^[A-HY]\d{2}[A-Z](?:\d{1,4}\/\d{2,6})?$/;
const list = a => [...new Set(a.filter(Boolean))];
const text = value => typeof value === "string" && value.trim().length > 0;

function loadCases(file) {
  const data = file ? JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
    : require("./keywords.json").map(([term, featureText, answers]) => ({
      id: term, input: { keywords: [term], featureText }, expected: { expansions: answers.split("|") },
    }));
  if (!Array.isArray(data) || !data.length) throw Error("题库须为非空 JSON 数组");
  const ids = new Set();
  const cases = { keywords: [], ipc: [] };
  for (const [index, row] of data.entries()) {
    const id = String(row?.id ?? index + 1);
    const { keywords, featureText = "" } = row?.input || {};
    const { expansions = [], ipc: codes = [], negativeIpc = [] } = row?.expected || {};
    const ref = row?.reference || {};
    if (ids.has(id) || !Array.isArray(keywords) || !keywords.length || keywords.length > 10 ||
        !keywords.every(x => text(x) && x.length <= 100) || typeof featureText !== "string" || featureText.length > 2000 ||
        ![expansions, codes, negativeIpc].every(a => Array.isArray(a) && a.every(text)) ||
        [...codes, ...negativeIpc].some(s => !ipcPattern.test(ipc(s))) ||
        negativeIpc.some(s => codes.map(ipc).includes(ipc(s))) || (!expansions.length && !codes.length))
      throw Error(`第 ${index + 1} 题的编号、输入或参考答案无效。请填写 expected.expansions 或 expected.ipc。`);
    ids.add(id);
    const input = { keywords: keywords.map(s => s.trim()), featureText: featureText.trim() };
    const exclude = ref.patentId || ref.familyId || ref.id
      ? { id: ref.id, patentId: ref.patentId, familyId: ref.familyId } : undefined;
    if (ref.recordedIpc && !exclude) throw Error(`第 ${index + 1} 题缺少排除原专利所需的 reference.patentId，请使用新版抽样脚本。`);
    const sample = { id, input, exclude, group: row.group };
    if (expansions.length) {
      const answers = list(expansions.map(normalize)).filter(s => !keywords.map(normalize).includes(s));
      if (keywords.length !== 1 || !answers.length) throw Error(`第 ${index + 1} 题需要一个核心词及不同于原词的参考扩展词。`);
      cases.keywords.push({ ...sample, answers });
    }
    if (codes.length) cases.ipc.push({ ...sample, answers: list(codes.map(ipc)), negative: negativeIpc.map(ipc) });
  }
  return cases;
}

// 从随机命中的文献中按小类轮取。只用标题构造查询，分类号只作为评测答案。
function fromHits(hits, size) {
  const groups = new Map(), seen = new Set(), titles = new Set();
  const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
  for (const hit of hits) {
    const source = hit._source || {};
    const title = String(source.title || "").replace(/[A-HY]\s*\d{2}\s*[A-Z]\s*\d+\s*\/\s*\d+|CN\d{7,}[A-Z]?\d?/gi, " ")
      .replace(/^\s*(一种|用于)/, "").trim().slice(0, 160);
    const answers = list([source.ipc_codes].flat().filter(text).map(ipc).filter(c => ipcPattern.test(c)));
    const familyId = source.family_id ? String(source.family_id) : undefined;
    const patentId = String(source.patent_id || hit._id || "");
    if (!answers.length || !patentId || !title || seen.has(familyId || patentId) || titles.has(normalize(title))) continue;
    const words = [...segmenter.segment(title)].filter(s => s.isWordLike && /^[\p{Script=Han}a-zA-Z]{2,12}$/u.test(s.segment))
      .map(s => s.segment).filter(word => !/^(一种|用于|及其|具有|基于|包括|方法|装置|系统|设备|结构|制作|工艺|技术|用途|应用|制备|新型|控制|处理|组件|模块|连接|检测|测量|实现|使用|生产|制造)$/.test(word));
    if (!words.length) continue;
    seen.add(familyId || patentId);
    titles.add(normalize(title));
    const code = answers[0].slice(0, 4);
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push({
      id: patentId, input: { keywords: list(words).slice(-3), featureText: title }, answers,
      exclude: { id: hit._id, patentId, familyId },
    });
  }
  const rows = [];
  while (groups.size) {
    for (const [code, entries] of groups) {
      rows.push(entries.shift());
      if (rows.length === size) return rows;
      if (!entries.length) groups.delete(code);
    }
  }
  return rows;
}

async function sampleIpc(search, size, seed) {
  const result = await search({
    size: Math.min(4000, size * 8), track_total_hits: false,
    _source: ["patent_id", "title", "ipc_codes", "family_id"],
    query: { function_score: {
      query: { bool: { filter: ["title", "ipc_codes"].map(field => ({ exists: { field } })) } },
      random_score: { seed, field: "_seq_no" }, boost_mode: "replace",
    } },
  });
  const rows = fromHits(result.hits.hits, size);
  if (!rows.length) throw Error("索引中未找到可评测的标题与 IPC 编号。");
  return rows;
}

// 同主题、同族、同文献或同一标注组的样本不可横跨训练和验证集。
function partition(rows, seed) {
  const parent = rows.map((_, i) => i), seen = new Map();
  function root(i) {
    while (parent[i] !== i) i = parent[i];
    return i;
  }
  rows.forEach((row, i) => {
    const keys = { family: row.exclude?.familyId, patent: row.exclude?.patentId, group: row.group,
      query: row.input.keywords.map(normalize).sort().join("|") };
    for (const [name, value] of Object.entries(keys)) {
      if (!value) continue;
      const key = name + ":" + value;
      if (seen.has(key)) parent[root(i)] = root(seen.get(key));
      seen.set(key, i);
    }
  });
  const groups = new Map();
  rows.forEach((row, i) => {
    const key = root(i);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  });
  const ordered = [...groups.values()].map(group => ({
    key: hash(String(seed) + ":" + group.map(row => row.id).sort().join("|")), group,
  })).sort((a,b) => a.key.localeCompare(b.key));
  const split = Math.ceil(ordered.length / 4);
  return { train: ordered.slice(split), validation: ordered.slice(0, split) };
}

module.exports = { loadCases, sampleIpc, fromHits, partition, normalize, hash };
