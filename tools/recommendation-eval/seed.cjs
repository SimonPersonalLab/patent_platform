// 仅读取本地索引，生成未标注样本。原始分类仅供核对，不能作为验证集的人工答案。
require("../../tests/helpers/register.cjs");
const { getPatentSearchConfig } = require("../../src/modules/patent-search/server/search/config.ts");
const { createSearchRequest } = require("../../src/modules/patent-search/server/search/client.ts");
const { formatPublicationNumber } = require("../../src/modules/patents/domain/patent-number.ts");

async function seed() {
  const config = getPatentSearchConfig();
  if (!config) throw new Error("请配置本地 OpenSearch。");
  const data = await createSearchRequest(config)(config.textIndex + "/_search", {
    size: 500, _source: ["patent_id", "title", "abstract", "doc_number", "country", "kind", "ipc_codes", "family_id"],
    sort: [{ patent_id: "asc" }],
    query: { bool: { filter: ["title","abstract","ipc_codes"].map(field => ({ exists: { field } })) } },
  });
  const seen = new Set(), fields = new Map();
  for (const { _source: row } of data.hits.hits) {
    const number = formatPublicationNumber({ docNumber:row.doc_number, kind:row.kind, country:row.country });
    const id = row.family_id || number;
    const ipc = row.ipc_codes?.[0]?.slice(0,4);
    if (!ipc || !number || seen.has(id) || !row.title?.trim() || !row.abstract?.trim()) continue;
    seen.add(id);
    if (!fields.has(ipc)) fields.set(ipc,[]);
    fields.get(ipc).push({ id:number, reference:{ patentId:row.patent_id, familyId:row.family_id, title:row.title, recordedIpc:row.ipc_codes },
      input:{ keywords:[],featureText:row.abstract.slice(0,2000) },
      expected:{ core:[],expansions:[],ipc:[],negativeIpc:[],patents:[],irrelevantPatents:[] }, actual:{} });
  }
  const samples = [];
  while (fields.size && samples.length < 50) {
    for (const [code, group] of fields) {
      samples.push(group.shift());
      if (!group.length) fields.delete(code);
      if (samples.length === 50) break;
    }
  }
  if (!samples.length) throw new Error("索引无可用题录。");
  console.log(JSON.stringify(samples,null,2));
}
seed().catch(error=>{ console.error(error.message); process.exitCode=1; });
