const { readFileSync } = require("node:fs");
const { normalize, hash } = require("./samples.cjs");
const { extract } = require("./association-store.cjs");
const unique = (items) => [...new Set(items)];
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function clean(value) {
  return value
    .normalize("NFKC")
    .replace(
      /(?:CN|WO|EP|US|JP|KR|GB|DE|FR)\s*\d[\d.,/-]{5,}[A-Z]?\d?|[A-HY]\s*\d{2}\s*[A-Z](?:\s*\d+\s*\/\s*\d+)?/gi,
      " ",
    )
    .replace(/(?:公开号|申请号|专利号|公告号)\s*[:：]?\s*[\d.\s-]+[A-Z]?\d?/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Only hydrate the frozen holdout. No IPC, target id, annotations or inferred answers in model input.
async function questions({ db, columns, store, bank, limit, includeClaim }) {
  const { patentPlainText } = await import("../../src/modules/patent-search/server/search/indexing.ts");
  const cases = bank.rows.slice(0, limit || bank.rows.length);
  const docs = new Map();
  for (let offset = 0; offset < cases.length; offset += 100) {
    const page = cases.slice(offset, offset + 100);
    const { rows } = await db.query(
      `SELECT p.id,p.title,p.abstract,${includeClaim ? columns.claims : "NULL::text"} AS claims,
        ARRAY(SELECT x.patent_id FROM recommendation.patent_keywords x
          WHERE x.build_id=d.build_id AND (x.title_key=d.title_key OR x.family_id=d.family_id)) AS suppressed
       FROM cnipa.patent p JOIN recommendation.patent_keywords d ON d.patent_id=p.id
       WHERE d.build_id=$1 AND d.held AND p.id=ANY($2::uuid[])`,
      [store.id, page.map((x) => x.id)],
    );
    for (const doc of rows) docs.set(doc.id, doc);
  }
  return cases.map((row) => {
    const d = docs.get(row.id);
    if (!d) throw Error("留出题与专利库不一致，请核对知识库版本。");
    const title = clean(patentPlainText(d.title)).slice(0, 160);
    const abstract = clean(patentPlainText(d.abstract)).slice(0, 800);
    const claim = includeClaim
      ? clean(patentPlainText(d.claims).split(/(?:^|\s|[。；;])2\s*[.、．]/u)[0]).slice(0, 600)
      : "";
    const material = { title, abstract, claim };
    const text = normalize([title, abstract, claim].join("。"));
    const weak = unique([...row.input.keywords, ...row.gold].map(normalize)).filter((x) => text.includes(x));
    const excluded = unique([row.id, ...d.suppressed]).sort();
    return { ...row, material, excluded, weak, key: hash(JSON.stringify(material)) };
  });
}

function template(buildId, cases) {
  return {
    buildId,
    cases: cases.map(({ id, key, material }) => ({
      id,
      key,
      material,
      group: "",
      expected: { features: [], core: [], patents: [], irrelevantPatents: [], citations: [] },
    })),
  };
}

function annotations(file, buildId, rows) {
  if (!file) return rows;
  const input = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/u, ""));
  if (input.buildId !== buildId || !Array.isArray(input.cases)) throw Error("请使用当前知识库导出的标注模板。");
  const byId = new Map(rows.map((r) => [r.id, r])),
    labels = new Map();
  const word = (v) => typeof v === "string" && v.trim() && v.length <= 100;
  const list = (v) => Array.isArray(v) && v.every(word);
  for (const sample of input.cases) {
    const row = byId.get(sample?.id);
    const {
      features = [],
      core = [],
      patents = [],
      irrelevantPatents = [],
      citations = [],
    } = sample?.expected || {};
    if (
      !row ||
      labels.has(row.id) ||
      row.key !== sample.key ||
      (sample.group && !word(sample.group)) ||
      !Array.isArray(features) ||
      !features.every((f) => list(f) && f.length) ||
      ![core, patents, irrelevantPatents, citations].every(list)
    )
      throw Error("标注题号、材料版本、分组或答案格式无效，请核对模板和题量。");
    const ids = (items) => unique(items.map((x) => x.trim().toLowerCase()));
    const yes = ids(patents),
      no = ids(irrelevantPatents),
      weakRefs = ids(citations);
    if (
      [...yes, ...no, ...weakRefs].some((id) => !uuid.test(id) || row.excluded.includes(id)) ||
      no.some((x) => yes.includes(x))
    )
      throw Error("请使用专利 UUID，去掉题目自身、同族、同标题和矛盾的相关性标注。");
    labels.set(row.id, {
      group: sample.group?.trim(),
      expected: {
        features: features.map((group) => unique(group.map(normalize))),
        core: unique(core.map(normalize)),
        patents: yes,
        irrelevantPatents: no,
        citations: weakRefs,
      },
    });
  }
  return rows.map((row) => ({ ...row, ...labels.get(row.id) }));
}

async function checkReferences(db, buildId, rows) {
  const ids = unique(
    rows.flatMap(({ expected: e }) => (e ? [...e.patents, ...e.irrelevantPatents, ...e.citations] : [])),
  );
  for (let i = 0; i < ids.length; i += 1000) {
    const page = ids.slice(i, i + 1000);
    const result = await db.query(
      "SELECT patent_id FROM recommendation.patent_keywords WHERE build_id=$1 AND patent_id=ANY($2::uuid[])",
      [buildId, page],
    );
    if (result.rows.length !== page.length)
      throw Error("标注引用了当前知识库不存在的专利 UUID，请核对版本和文献。");
  }
}

function queryBody(groups, excluded, countOnly = false) {
  const phrase = (query) => ({
    multi_match: { query, fields: ["title^4", "abstract^2", "claims_text", "description_text"], type: "phrase" },
  });
  const any = (should) => ({ bool: { should, minimum_should_match: 1 } });
  const features = groups.map((group) => ({ bool: { must: group.map((words) => any(words.map(phrase))) } }));
  return {
    track_total_hits: true,
    timeout: "60s",
    ...(countOnly
      ? { size: 0 }
      : {
          size: 50,
          _source: ["patent_id", "ipc_codes", "doc_number", "kind", "country"],
          sort: ["_score", { patent_id: "asc" }],
        }),
    query: {
      bool: {
        must: [any(features)],
        must_not: [{ ids: { values: excluded } }, { terms: { patent_id: excluded } }],
      },
    },
  };
}
function readHits(result, excluded, countOnly = false) {
  const total = result?.hits?.total;
  const count = typeof total === "number" ? total : total?.value;
  const raw = result?.hits?.hits;
  if (
    result?.timed_out ||
    result?._shards?.failed ||
    total?.relation === "gte" ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    !Array.isArray(raw) ||
    raw.length !== (countOnly ? 0 : Math.min(50, count))
  )
    throw Error("检索超时、分片失败或结果不完整。");
  const hits = raw.map(({ _source: s, _id }) => ({
    id: s?.patent_id || _id,
    number: [s?.country, s?.doc_number, s?.kind].filter(Boolean).join(""),
    ipc: unique(
      [s?.ipc_codes]
        .flat()
        .filter(Boolean)
        .map((x) => normalize(x).slice(0, 4)),
    ),
  }));
  if (hits.some((x) => !x.id || excluded.includes(x.id)) || unique(hits.map((x) => x.id)).length !== hits.length)
    throw Error("命中记录缺失、重复或包含已排除的专利。");
  return { count, hits };
}

function services({ request, config, store, cache }) {
  const lookup = store.lookup(true);
  const memo = new Map();
  const cached = async (key, fn) => {
    if (!memo.has(key)) {
      const value = await cache.get(key);
      if (value) memo.set(key, value);
      else {
        const data = await fn();
        await cache.put(key, data);
        memo.set(key, data);
      }
    }
    return memo.get(key);
  };
  const search = (row, groups, countOnly = false) =>
    cached((countOnly ? "count:" : "search:") + row.id + ":" + hash(JSON.stringify(groups)), async () => {
      if (!groups.length) return { count: 0, hits: [] };
      const result = await request(config.textIndex + "/_search", queryBody(groups, row.excluded, countOnly));
      return readHits(result, row.excluded, countOnly);
    });
  async function hints({ title, abstract }) {
    const text = normalize([title, abstract].join("。"));
    const seeds = unique([...extract(title).keys(), ...extract(abstract).keys()]).slice(0, 8);
    const terms = [];
    for (const seed of seeds) {
      const matches = (await lookup(seed, "keywords")).filter((x) => x.n >= 3 && text.includes(x.term));
      for (const match of matches.slice(0, 3)) terms.push([seed, match.term]);
    }
    return terms;
  }
  return { search, lookup, hints, clear: () => memo.clear() };
}
module.exports = { clean, questions, template, annotations, checkReferences, queryBody, readHits, services };
