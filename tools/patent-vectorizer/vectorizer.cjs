'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const indexName = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_.-]{0,199}$/.test(value);
let stopping = false;

function plain(value) {
    if (typeof value === 'string') {
      const text = value.trim();
      if (/^[\[{]/.test(text)) { try { return plain(JSON.parse(text)); } catch {} }
      return text;
    }
    if (Array.isArray(value)) return value.map(plain).filter(Boolean).join('\n');
    if (value && typeof value === 'object') return Object.values(value).map(plain).filter(Boolean).join('\n');
    return '';
  }
const list = value => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[;,，、\n]/) : []).map(v => String(v).trim()).filter(Boolean);
const date = value => {
    let s = value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '').trim();
    if (/^\d{8}$/.test(s)) s = `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6)}`;
    const d = new Date(`${s}T00:00:00Z`);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === s ? s : undefined;
  };
function normalize(row) {
  return {
    patent_id: String(row.id), title: plain(row.title), abstract: plain(row.abstract),
    content_version: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at || ''),
    kind: String(row.kind || ''), country: String(row.pub_country || 'CN'),
    applicant: list(row.applicants), ipc_codes: [...new Set(list(row.ipc_codes).map(v => v.replace(/\s/g,'').replace(/\(\d{4}\.\d{2}\)$/,'').toUpperCase()))], pub_date: date(row.pub_date),
  };
}

function validateConfig(c) {
  if (!c.database?.host || !c.database?.database || !c.database?.user) throw new Error('请填写 database 的 host、database、user 和 password。');
  if (!indexName(c.opensearch?.buildIndex) || !indexName(c.opensearch?.alias) || c.opensearch.buildIndex === c.opensearch.alias) throw new Error('buildIndex 必须是独立物理索引名，且与 alias 不同。');
  if (!c.embedding?.model || !c.embedding?.version || !c.embedding?.baseUrl || /请填写|YOUR_|实际/.test(c.embedding.model)) throw new Error('请填写 embedding.baseUrl、model 和 version。');
  for (const raw of [c.opensearch.url, c.embedding.baseUrl]) {
    const u = new URL(raw);
    if (!['http:','https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) throw new Error('服务 URL 仅支持 http/https，不得包含账号、查询参数或片段。');
  }
  if (c.embedding.baseUrl.replace(/\/$/,'').endsWith('/embeddings')) throw new Error('baseUrl 填到 /v1 等 API 根路径，不要包含 /embeddings。');
  for (const [key,def,max] of [['batchSize',8,128],['timeoutSeconds',120,1800],['retries',3,8]]) {
    c[key] ??= def;
    if (!Number.isInteger(c[key]) || c[key] < (key === 'retries' ? 0 : 1) || c[key] > max) throw new Error(`${key} 数值不合法。`);
  }
  return c;
}

function mapping(dimension) {
  const keyword = {type:'keyword'};
  return {settings:{number_of_shards:1,number_of_replicas:0,'index.knn':true},mappings:{dynamic:'strict',properties:{
    patent_id:keyword,content_version:keyword,embedding_model_version:keyword,content_hash:keyword,
    kind:keyword,country:keyword,ipc_codes:keyword,applicant:{type:'text',analyzer:'cjk',fields:{keyword:{type:'keyword',ignore_above:2048}}},pub_date:{type:'date',format:'strict_date'},
    title_abstract_vector:{type:'knn_vector',dimension,method:{name:'hnsw',engine:'lucene',space_type:'cosinesimil'}},
  }}};
}

async function atomic(file, value) {
  await fs.mkdir(path.dirname(file), {recursive:true});
  const temp = `${file}.${process.pid}.pending`;
  try {
    await fs.writeFile(temp, JSON.stringify(value,null,2)+'\n');
    // Windows 文件索引或防病毒软件可能短暂占用目标文件；保留旧进度并重试原子替换。
    for (let attempt=0;;attempt++) {
      try { await fs.rename(temp,file); break; }
      catch (e) {
        if (!['EPERM','EACCES','EBUSY'].includes(e.code) || attempt>=8) throw e;
        await sleep(Math.min(2000,100*2**attempt));
      }
    }
  }
  finally { await fs.unlink(temp).catch(()=>{}); }
}
async function optionalJson(file) {
  try { return JSON.parse(await fs.readFile(file,'utf8')); } catch(e) { if(e.code === 'ENOENT') return null; throw new Error(`进度文件无法读取，请保留原文件排查：${path.basename(file)}`); }
}
async function lock(file) {
  for (let n=0;n<2;n++) {
    try {
      const h=await fs.open(file,'wx');
      await h.writeFile(JSON.stringify({pid:process.pid}));
      return async()=>{await h.close();await fs.unlink(file);};
    } catch(e) {
      if(e.code!=='EEXIST') throw e;
      const old=await optionalJson(file);
      if(!Number.isInteger(old?.pid)||old.pid<1) throw new Error('锁文件无效，请确认没有任务运行后排查。');
      try {process.kill(old.pid,0);} catch(probe) {
        if(probe.code==='ESRCH') {await fs.unlink(file);continue;}
        throw probe;
      }
      throw new Error(`已有任务运行，PID ${old.pid}，不能重复启动。`);
    }
  }
  throw new Error('无法取得任务锁。');
}

function clients(c, log) {
  async function http(url, body, headers, method, label, ndjson=false) {
    for(let attempt=0;;attempt++) {
      try {
        const response=await fetch(url,{method,headers:{'Content-Type':ndjson?'application/x-ndjson':'application/json',...headers},body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body),signal:AbortSignal.timeout(c.timeoutSeconds*1000),redirect:'error'});
        const data=await response.json().catch(()=>({}));
        if(!response.ok) {
          const e=new Error(`${label} HTTP ${response.status}${label==='OpenSearch'&&data.error?.type?' '+data.error.type:''}`);
          if (response.status===429 && url.endsWith('/embeddings/multimodal'))
            e.retryDelay=Math.min(120,Math.max(1,Number(response.headers?.get('retry-after'))||60))*1000;
          e.status=response.status;e.retryable=[408,429,500,502,503,504].includes(response.status);throw e;
        }
        if(data.timed_out||data._shards?.failed>0) throw new Error(`${label} 超时或分片失败。`);
        return data;
      } catch(e) {
        const transient=e.retryable===true || e.name==='TimeoutError' || e.name==='AbortError' || (e instanceof TypeError && !e.status);
        if(!transient||attempt>=c.retries) throw e;
        log(`${label} 暂时不可用，重试 ${attempt+1}/${c.retries}`);
        await sleep(e.retryDelay||Math.min(30000,1000*2**attempt));
      }
    }
  }
  const auth=c.opensearch.apiKey?{Authorization:`ApiKey ${c.opensearch.apiKey}`}:c.opensearch.username?{Authorization:`Basic ${Buffer.from(c.opensearch.username+':'+(c.opensearch.password||'')).toString('base64')}`} : {};
  const os=(route='',body,method=body===undefined?'GET':'POST')=>http(c.opensearch.url.replace(/\/$/,'')+'/'+route,body,auth,method,'OpenSearch',typeof body==='string');
  async function embedBatch(inputs, multimodal = false) {
    const input = multimodal ? [{type:'text',text:inputs[0]}] : inputs;
    const endpoint = multimodal ? '/embeddings/multimodal' : '/embeddings';
    const result=await http(c.embedding.baseUrl.replace(/\/+$/,'')+endpoint,{model:c.embedding.model,input,encoding_format:'float'},c.embedding.apiKey?{Authorization:`Bearer ${c.embedding.apiKey}`}:{},'POST','Embedding');
    if(!Array.isArray(result.data)||result.data.length!==inputs.length) throw new Error('Embedding 返回数量错误；若接口不支持批量输入，将 batchSize 改为 1。');
    const vectors=new Array(inputs.length);
    for(const item of result.data) {
      if(!Number.isInteger(item.index)||item.index<0||item.index>=inputs.length||vectors[item.index]) throw new Error('Embedding 返回 index 缺失、重复或越界。');
      const v=item.embedding;
      if(multimodal && v?.length !== 4096) throw new Error('腾讯 Kinfra-VL-8B 返回维度与预期 4096 不一致。');
      if(!Array.isArray(v)||v.length<1||v.length>16000||!v.every(Number.isFinite)||!v.some(x=>x!==0)) throw new Error('Embedding 返回无效维度、数值或全零向量。');
      vectors[item.index]=v;
    }
    if(new Set(vectors.map(v=>v.length)).size!==1) throw new Error('同一批次的向量维度不一致。');
    return vectors;
  }
  async function embed(inputs) {
    // 独立部署工具不依赖平台源码。TokenHub 的多模态接口每个请求只能产生一条向量。
    if(c.embedding.model !== 'kinfra-vl-embedding-8b' ||
        !/^https:\/\/tokenhub\.tencentmaas\.com\/v1\/*$/i.test(c.embedding.baseUrl)) return embedBatch(inputs);
    const vectors=[];
    for(let i=0;i<inputs.length;i+=8){
      const batch=await Promise.all(inputs.slice(i,i+8).map(text=>embedBatch([text],true)));
      vectors.push(...batch.map(row=>row[0]));
    }
    return vectors;
  }
  return {os,embed};
}

const columns=`p.id,p.title,p.abstract,p.kind,p.pub_country,p.pub_date,p.updated_at,
 (SELECT array_agg(a.name ORDER BY a.name) FROM cnipa.patent_applicant a WHERE a.patent_id=p.id) AS applicants,
 (SELECT array_agg(i.ipc_code ORDER BY i.ipc_code) FROM cnipa.patent_ipc i WHERE i.patent_id=p.id) AS ipc_codes`;
async function sourceInfo(pool) {
  const row=(await pool.query(`SELECT current_database() AS db,count(*)::text AS count,(SELECT id::text FROM cnipa.patent ORDER BY id DESC LIMIT 1) AS upper_id,max(updated_at)::text AS newest FROM cnipa.patent`)).rows[0];
  return {database:row.db,count:Number(row.count),upperId:row.upper_id||null,newest:row.newest||null};
}

async function execute(c,command,options={}) {
  validateConfig(c);
  const dir=path.resolve(options.directory||__dirname);
  const stateFile=path.join(dir,'progress.json');
  if(command==='status') {
    const state=await optionalJson(stateFile); (options.log||console.log)(JSON.stringify(state||{message:'尚未开始'},null,2));return state;
  }
  if(!['check','run','activate'].includes(command)) throw new Error('命令：check / run [--limit 100] / status / activate');
  const log=options.log||console.log;
  const {os,embed}=clients(c,log);
  await fs.mkdir(dir,{recursive:true});
  const release=await lock(stateFile+'.lock');
  let pool=options.pool;
  let state;
  const save=async()=>{state.updatedAt=new Date().toISOString();await atomic(stateFile,state);};
  try {
    if(!pool) {
      const {Pool}=require('./vendor/node_modules/pg');
      pool=new Pool({...c.database,max:1,connectionTimeoutMillis:10000,statement_timeout:c.database.statement_timeout||600000,application_name:'patent-title-abstract-vectorizer'});
    }
    await pool.query(`SELECT p.id,p.title,p.abstract,p.kind,p.pub_country,p.pub_date,p.updated_at FROM cnipa.patent p LIMIT 1`);
    await pool.query('SELECT name,patent_id FROM cnipa.patent_applicant LIMIT 0');
    await pool.query('SELECT ipc_code,patent_id FROM cnipa.patent_ipc LIMIT 0');
    const source=await sourceInfo(pool);
    const cluster=await os();
    if(!cluster.cluster_uuid) throw new Error('OpenSearch 没有返回 cluster_uuid。');
    const dimension=(await embed(['标题：新能源汽车\n摘要：动力电池和充电系统。']))[0].length;
    log(`连接检查成功：专利 ${source.count} 篇，向量维度 ${dimension}。`);
    if(c.embedding.dimension && c.embedding.dimension!==dimension) throw new Error('配置的 dimension 与接口实际输出不同。');
    const identity=hash({database:{host:c.database.host,port:c.database.port||5432,database:c.database.database},cluster:cluster.cluster_uuid,buildIndex:c.opensearch.buildIndex,alias:c.opensearch.alias,baseUrl:c.embedding.baseUrl.replace(/\/$/,''),model:c.embedding.model,version:c.embedding.version,dimension,format:'title-abstract-v1'});
    if(command==='check') return {source,dimension};
    state=await optionalJson(stateFile);
    if(state&&(state.identity!==identity||state.schemaVersion!==1)) throw new Error('进度与当前模型、维度、数据库或索引配置不同。请使用新的工具目录和新的 buildIndex，不要混用旧向量。');
    if(state&&hash(state.source)!==hash(source)) throw new Error('源数据库数量、最大 ID 或最新更新时间发生变化。为避免漏数据，请停止导入/修改，并用新目录、新 buildIndex 重新构建。');
    let definitions;
    try {definitions=await os(c.opensearch.buildIndex+'/_mapping');} catch(e) {
      if(e.status!==404) throw e;
      if(state) throw new Error('进度存在但目标索引丢失，请保留进度排查。');
      if(command==='activate') throw new Error('没有已完成的构建可启用。');
      await os(c.opensearch.buildIndex,mapping(dimension),'PUT');
      definitions=await os(c.opensearch.buildIndex+'/_mapping');
    }
    const names=Object.keys(definitions);
    const properties=definitions[c.opensearch.buildIndex]?.mappings?.properties;
    if(names.length!==1||names[0]!==c.opensearch.buildIndex||properties?.title_abstract_vector?.type!=='knn_vector'||properties.title_abstract_vector.dimension!==dimension||properties.title_abstract_vector.method?.engine!=='lucene'||properties.title_abstract_vector.method?.name!=='hnsw'||properties.title_abstract_vector.method?.space_type!=='cosinesimil') throw new Error('目标必须是相同维度的独立 Lucene HNSW 余弦向量索引，不能写业务别名。');
    for(const key of ['patent_id','content_version','embedding_model_version','content_hash','ipc_codes','country','kind']) if(properties[key]?.type!=='keyword') throw new Error(`目标索引字段不匹配：${key}`);
    const settings=await os(c.opensearch.buildIndex+'/_settings');
    const indexUuid=settings[c.opensearch.buildIndex]?.settings?.index?.uuid;
    if(!indexUuid) throw new Error('无法取得目标索引 UUID。');
    if(state&&state.indexUuid!==indexUuid) throw new Error('目标索引被重建，不能按旧进度续跑。');
    const aliases=await os(c.opensearch.buildIndex+'/_alias');
    const published=Object.keys(aliases[c.opensearch.buildIndex]?.aliases||{}).length>0;
    if(!state) {
      if(command==='activate') throw new Error('没有进度，不能启用。');
      if(published||(await os(c.opensearch.buildIndex+'/_count')).count!==0) throw new Error('无进度的目标索引必须为空且没有业务别名；请使用全新的 buildIndex。');
      state={schemaVersion:1,identity,indexUuid,source,dimension,model:c.embedding.model,modelVersion:c.embedding.version,index:c.opensearch.buildIndex,alias:c.opensearch.alias,lastId:null,scanned:0,indexed:0,empty:0,stage:'paused',startedAt:new Date().toISOString()};
      await save();
    }
    if(command==='activate') {
      if(state.stage!=='complete'||state.scanned!==source.count) throw new Error('全量任务未完成，不能启用；先继续全量向量化。');
      await os(c.opensearch.buildIndex+'/_refresh',{},'POST');
      const count=(await os(c.opensearch.buildIndex+'/_count')).count;
      if(count!==state.indexed) throw new Error('索引数量与已确认进度不同，不能启用。');
      const validCount=(await os(c.opensearch.buildIndex+'/_count',{query:{bool:{filter:[{term:{embedding_model_version:c.embedding.version}},{exists:{field:'title_abstract_vector'}}]}}})).count;
      if(validCount!==state.indexed) throw new Error('当前模型版本的有效向量数量不一致，不能启用。');
      let current={};
      try {current=await os('_alias/'+c.opensearch.alias);} catch(e) {if(e.status!==404)throw e;}
      // Reject a concrete index occupying the desired alias; never delete it.
      if(!Object.keys(current).length) {
        try {await os(c.opensearch.alias+'/_mapping');throw new Error('alias 名称已被物理索引占用，请更换 alias。');} catch(e) {if(e.status!==404)throw e;}
      }
      const actions=Object.entries(current).filter(([,v])=>v.aliases?.[c.opensearch.alias]).map(([index])=>({remove:{index,alias:c.opensearch.alias}}));
      actions.push({add:{index:c.opensearch.buildIndex,alias:c.opensearch.alias}});
      await os('_aliases',{actions});
      const resolved=await os('_alias/'+c.opensearch.alias);
      if(Object.keys(resolved).length!==1||!resolved[c.opensearch.buildIndex]?.aliases?.[c.opensearch.alias]) throw new Error('别名切换结果未确认，请检查 OpenSearch；旧索引未删除。');
      state.activatedAt=new Date().toISOString();await save();
      const env={OPENSEARCH_SEMANTIC_INDEX:c.opensearch.alias,PATENT_VECTOR_SEARCH_ENABLED:'true',PATENT_VECTOR_FIELD:'title_abstract_vector',PATENT_EMBEDDING_BASE_URL:c.embedding.baseUrl.replace(/\/$/,''),PATENT_EMBEDDING_MODEL:c.embedding.model,PATENT_EMBEDDING_VERSION:c.embedding.version,PATENT_EMBEDDING_API_KEY:c.embedding.apiKey||'EMPTY'};
      const envText=Object.entries(env).map(([k,v])=>`${k}=${JSON.stringify(String(v))}`).join('\r\n')+'\r\n';
      await fs.writeFile(path.join(dir,'platform-vector.env'),envText);
      log('语义索引别名已启用。将 platform-vector.env 的同名配置更新到主平台 app/.env，再重启主平台；原文本索引不变。');
      return state;
    }
    if(state.stage==='complete') {log('该任务已完成；如需发布，请运行启用命令。');return state;}
    if(published) throw new Error('构建索引已被别名引用，拒绝继续写入；请创建新的构建任务。');
    const limit=options.limit===undefined?Infinity:options.limit;
    if(!(limit===Infinity||Number.isInteger(limit)&&limit>0))throw new Error('limit 必须为正整数。');
    let processed=0;state.stage='running';delete state.error;await save();
    while(!stopping&&processed<limit) {
      const size=Math.min(c.batchSize,limit-processed);
      const rows=(await pool.query(`SELECT ${columns} FROM cnipa.patent p WHERE ($1::uuid IS NULL OR p.id>$1::uuid) AND p.id<=$2::uuid ORDER BY p.id LIMIT $3`,[state.lastId,source.upperId,size])).rows;
      if(!rows.length)break;
      const docs=rows.map(normalize);
      if(docs.some(d=>!d.content_version||!d.patent_id)) throw new Error('源文献缺少版本或 ID，不能安全建立向量。');
      const nonempty=docs.filter(d=>d.title||d.abstract);
      const inputs=nonempty.map(d=>`标题：${d.title}\n摘要：${d.abstract}`);
      // Do not truncate text silently. A model token-limit failure leaves this batch uncommitted.
      if(inputs.length) {
        const vectors=await embed(inputs);
        if(vectors.some(v=>v.length!==dimension)) throw new Error('模型输出维度在构建途中变化，已停止。');
        const lines=[];
        for(let i=0;i<nonempty.length;i++) {
          const {title,abstract,...doc}=nonempty[i];
          const vectorDoc={...doc,embedding_model_version:c.embedding.version,content_hash:hash(inputs[i]),title_abstract_vector:vectors[i]};
          lines.push(JSON.stringify({index:{_index:c.opensearch.buildIndex,_id:doc.patent_id}}),JSON.stringify(vectorDoc));
        }
        let bulk;
        for(let attempt=0;;attempt++) {
          bulk=await os('_bulk',lines.join('\n')+'\n');
          if(!Array.isArray(bulk.items)||bulk.items.length!==nonempty.length)throw new Error('OpenSearch bulk 返回条目数异常。');
          const failures=bulk.items.map(x=>x.index).filter(x=>!Number.isInteger(x?.status)||x.status<200||x.status>=300||x.error);
          if(!bulk.errors&&!failures.length)break;
          if(failures.length&&failures.every(x=>[429,500,502,503,504].includes(x?.status))&&attempt<c.retries){log('bulk 部分暂时失败，将幂等重试整批。');await sleep(Math.min(30000,1000*2**attempt));continue;}
          throw new Error(`bulk 部分写入失败，进度未推进；失败状态：${failures.map(x=>x?.status||'unknown').join(',')}`);
        }
      }
      state.scanned+=rows.length;state.indexed+=nonempty.length;state.empty+=rows.length-nonempty.length;state.lastId=docs.at(-1).patent_id;processed+=rows.length;
      await save();log(`已扫描 ${state.scanned}/${source.count}，向量 ${state.indexed}，空标题摘要 ${state.empty}`);
    }
    await os(c.opensearch.buildIndex+'/_refresh',{},'POST');
    if(state.scanned===source.count) {
      if(hash(await sourceInfo(pool))!==hash(source))throw new Error('处理期间源数据发生变化，不能标记为完成。请使用新任务重新构建。');
      const count=(await os(c.opensearch.buildIndex+'/_count')).count;
      if(count!==state.indexed)throw new Error('索引最终数量不一致，不能标记为完成。');
      state.stage='complete';state.completedAt=new Date().toISOString();
    } else {
      if(processed<limit&&!stopping)throw new Error('源扫描提前结束，与起始记录数不一致。');
      state.stage='paused';
    }
    await save();log(state.stage==='complete'?'全量完成并通过数量核对；尚未切换业务别名。':'已安全暂停；再次运行会从已确认进度继续。');return state;
  } catch(e) {
    if(state) {state.stage=state.stage==='complete'?'complete':'paused';state.error=safeError(e,c);await save().catch(()=>{});}
    throw e;
  } finally {
    if(pool&&!options.pool)await pool.end().catch(()=>{});
    await release();
  }
}

function safeError(e,c) {
  let text=String(e.message||e);
  for(const secret of [c.database?.password,c.opensearch?.password,c.opensearch?.apiKey,c.embedding?.apiKey])if(secret)text=text.split(secret).join('[REDACTED]');
  return text;
}
if(require.main===module) {
  process.on('SIGINT',()=>{stopping=true;console.log('将在当前批次确认后暂停，请勿强制结束。');});
  process.on('SIGTERM',()=>{stopping=true;});
  let config;
  (async()=>{
    try {config=JSON.parse((await fs.readFile(path.join(__dirname,'config.json'),'utf8')).replace(/^\uFEFF/,''));} catch {throw new Error('请先将 config.example.json 复制为 config.json，按说明填写有效 JSON。');}
    const args=process.argv.slice(2);const pos=args.indexOf('--limit');
    const command=args[0]||'check';
    const opts={limit:pos>=0?Number(args[pos+1]):undefined};
    if(command.startsWith('text-')) await require('./text-indexer.cjs').executeText(config,command,{...opts,shouldStop:()=>stopping});
    else await execute(config,command,opts);
  })().catch(e=>{console.error('任务停止：'+safeError(e,config||{}));process.exitCode=1;});
}
module.exports={execute,normalize,mapping,validateConfig,plain,list,date,clients,hash,indexName,atomic,optionalJson,lock,sourceInfo,safeError};
