'use strict';

// 创建独立物理索引；不写入文档、不切换业务别名。
const fs = require('node:fs');
const path = require('node:path');
const { textMapping, validateMapping } = require('../patent-vectorizer/text-indexer.cjs');
const { mapping, indexName } = require('../patent-vectorizer/vectorizer.cjs');

async function main() {
  const file = path.join(__dirname, '../patent-vectorizer/config.json');
  if (!fs.existsSync(file)) throw new Error('缺少 tools/patent-vectorizer/config.json，请先按使用说明配置。');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  const url = new URL(config.opensearch?.url);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('OpenSearch 地址无效。');
  const textIndex = config.text?.buildIndex;
  const vectorIndex = config.opensearch?.buildIndex;
  const dimension = config.embedding?.dimension;
  if (![textIndex, vectorIndex, config.text?.alias, config.opensearch?.alias].every(indexName) ||
      new Set([textIndex, vectorIndex, config.text.alias, config.opensearch.alias]).size !== 4)
    throw new Error('文本索引、向量索引及其别名必须是四个不同的有效名称。');
  if (!Number.isInteger(dimension) || dimension < 1 || dimension > 16000)
    throw new Error('请在 config.json 的 embedding.dimension 填写实际模型向量维度，再创建索引。');
  const headers = {};
  if (config.opensearch.apiKey) headers.Authorization = `ApiKey ${config.opensearch.apiKey}`;
  else if (config.opensearch.username) headers.Authorization = `Basic ${Buffer.from(`${config.opensearch.username}:${config.opensearch.password || ''}`).toString('base64')}`;
  const base = url.toString().replace(/\/$/, '');
  async function request(endpoint, method = 'GET', body) {
    const res = await fetch(`${base}/${endpoint}`, {
      method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000), redirect: 'error',
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`OpenSearch 请求失败：HTTP ${res.status}（${endpoint}）`);
    return method === 'HEAD' ? true : res.json();
  }
  async function verify(name, kind) {
    const result = await request(`${name}/_mapping`);
    if (!result) return false;
    if (Object.keys(result).length !== 1 || !result[name]) throw new Error(`${name} 不是独立物理索引。`);
    if (kind === 'text') validateMapping(result[name]);
    else {
      const m = result[name].mappings;
      const v = m?.properties?.title_abstract_vector;
      if (m?.dynamic !== 'strict' || v?.type !== 'knn_vector' || v.dimension !== dimension ||
          v.method?.engine !== 'lucene' || v.method?.name !== 'hnsw' || v.method?.space_type !== 'cosinesimil')
        throw new Error(`${name} 的向量映射或维度与配置不符。`);
    }
    return true;
  }
  // 先检查所有已存在索引，再创建缺失项。
  const presentText = await verify(textIndex, 'text');
  const presentVector = await verify(vectorIndex, 'vector');
  for (const [name, kind, present, definition] of [
    [textIndex, 'text', presentText, textMapping()],
    [vectorIndex, 'vector', presentVector, mapping(dimension)],
  ]) {
    if (!present) {
      const created = await request(name, 'PUT', definition);
      if (!created?.acknowledged || !(await verify(name, kind))) throw new Error(`${name} 创建后未通过校验。`);
      console.log(`已创建：${name}`);
    } else console.log(`已存在且映射校验通过：${name}`);
    const count = await request(`${name}/_count`);
    console.log(`  当前文档数：${count.count}`);
  }
  console.log(`向量维度：${dimension}；未导入数据，未发布别名。`);
}

main().catch(error => { console.error(`建立索引失败：${error.message}`); process.exitCode = 1; });
