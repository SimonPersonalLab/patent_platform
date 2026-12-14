'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {setTimeout:sleep}=require('node:timers/promises');
const {normalize,plain,list,date,clients,hash,indexName,atomic,optionalJson,lock,sourceInfo,safeError}=require('./vectorizer.cjs');

function textDocument(row,body=true) {
  const doc={...normalize(row),doc_number:String(row.doc_number||''),cpc_codes:[...new Set(list(row.cpc_codes).map(v=>v.replace(/\s/g,'').replace(/\(\d{4}\.\d{2}\)$/,'').toUpperCase()))],app_date:date(row.app_date),grant_date:date(row.grant_date)};
  if(body){doc.claims_text=plain(row.claims_text??row.claims);doc.description_text=plain(row.description_text??row.description);}
  return doc;
}
function textMapping() {
  const keyword={type:'keyword'},text={type:'text',analyzer:'cjk'},dt={type:'date',format:'strict_date'};
  return {settings:{number_of_shards:1,number_of_replicas:0},mappings:{dynamic:'strict',_source:{excludes:['claims_text','description_text']},properties:{
    patent_id:keyword,doc_number:keyword,kind:keyword,country:keyword,ipc_codes:keyword,cpc_codes:keyword,content_version:keyword,
    title:text,abstract:text,claims_text:text,description_text:text,
    applicant:{...text,fields:{keyword:{type:'keyword',ignore_above:2048}}},app_date:dt,pub_date:dt,grant_date:dt,
  }}};
}
function validateMapping(definition) {
  const m=definition?.mappings,p=m?.properties;
  if(m?.dynamic!=='strict'||m?._source?.enabled===false||m?._source?.includes?.length||!['claims_text','description_text'].every(k=>m?._source?.excludes?.includes(k))||m._source.excludes.length!==2)throw new Error('目标索引必须使用现有 strict mapping，且只从 _source 排除 claims_text 和 description_text；不能更改已有索引的正文保存规则。');
  for(const k of ['title','abstract','claims_text','description_text','applicant'])if(p[k]?.type!=='text'||p[k].analyzer!=='cjk')throw new Error(`目标字段 ${k} 不是原有 cjk 文本规则。`);
  for(const k of ['patent_id','doc_number','kind','country','ipc_codes','cpc_codes','content_version'])if(p[k]?.type!=='keyword')throw new Error(`目标字段 ${k} 不是原有 keyword 规则。`);
  for(const k of ['app_date','pub_date','grant_date'])if(p[k]?.type!=='date'||p[k].format!=='strict_date')throw new Error(`目标字段 ${k} 日期规则不一致。`);
  if(p.applicant.fields?.keyword?.type!=='keyword'||p.applicant.fields.keyword.ignore_above!==2048)throw new Error('申请人 keyword 子字段规则不一致。');
}
function validate(c) {
  if(!c.database?.host||!c.database?.database||!c.database?.user)throw new Error('请填写 database 数据库配置。');
  if(!c.text)throw new Error('缺少 text 配置，请先运行 00-补充索引配置.cmd。');
  if(!indexName(c.text.buildIndex)||!indexName(c.text.alias)||c.text.buildIndex===c.text.alias)throw new Error('text.buildIndex 必须是物理索引名，且与 text.alias 不同。');
  if([c.opensearch?.buildIndex,c.opensearch?.alias].some(x=>x===c.text.buildIndex||x===c.text.alias))throw new Error('文本索引、文本别名不能与向量索引或向量别名同名。');
  const u=new URL(c.opensearch.url);
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw new Error('OpenSearch URL 格式不正确。');
  c.timeoutSeconds??=120;c.retries??=3;c.text.batchSize??=50;c.text.minFreeDiskGB??=5;c.text.reuseExisting??=true;
  for(const [name,v,max] of [['timeoutSeconds',c.timeoutSeconds,1800],['batchSize',c.text.batchSize,500]])if(!Number.isInteger(v)||v<1||v>max)throw new Error(`${name} 数值无效。`);
  if(!Number.isInteger(c.retries)||c.retries<0||c.retries>8||typeof c.text.reuseExisting!=='boolean'||!Number.isFinite(c.text.minFreeDiskGB)||c.text.minFreeDiskGB<0)throw new Error('retries、reuseExisting 或 minFreeDiskGB 配置无效。');
}
const metadataColumns=`p.id,p.doc_number,p.kind,p.pub_country,p.title,p.abstract,p.app_date,p.pub_date,p.grant_date,p.updated_at,
 (SELECT array_agg(a.name ORDER BY a.name) FROM cnipa.patent_applicant a WHERE a.patent_id=p.id) AS applicants,
 (SELECT array_agg(i.ipc_code ORDER BY i.ipc_code) FROM cnipa.patent_ipc i WHERE i.patent_id=p.id) AS ipc_codes`;

async function executeText(c,command,options={}) {
  validate(c);
  const dir=path.resolve(options.directory||__dirname),file=path.join(dir,'text-progress.json'),log=options.log||console.log;
  if(command==='text-status'){const state=await optionalJson(file);log(JSON.stringify(state||{message:'尚未开始文本索引补齐'},null,2));return state;}
  if(!['text-check','text-run','text-activate'].includes(command))throw new Error('文本索引命令：text-check / text-run [--limit 100] / text-status / text-activate');
  const {os}=clients(c,log);await fs.mkdir(dir,{recursive:true});
  const release=await lock(file+'.lock');let pool=options.pool,state;
  const save=async()=>{state.updatedAt=new Date().toISOString();await atomic(file,state);};
  let lastCapacityCheck=0;
  async function capacity(force=false){
    if(!c.text.minFreeDiskGB||(!force&&Date.now()-lastCapacityCheck<30000))return;
    const stats=await os('_nodes/stats/fs');const nodes=Object.values(stats.nodes||{});
    if(!nodes.length)throw new Error('无法读取 OpenSearch 数据节点可用空间。');
    for(const node of nodes){
      if(node.roles?.length&&!node.roles.some(r=>r==='data'||r.startsWith('data_')))continue;
      const bytes=node.fs?.total?.available_in_bytes;
      if(!Number.isFinite(bytes))throw new Error('OpenSearch 没有返回数据节点可用空间。');
      if(bytes<c.text.minFreeDiskGB*1024**3)throw new Error(`OpenSearch 数据节点可用空间低于 ${c.text.minFreeDiskGB} GiB，进度已保留，请先释放空间。`);
    }
    lastCapacityCheck=Date.now();
  }
  try {
    if(!pool){const {Pool}=require('./vendor/node_modules/pg');pool=new Pool({...c.database,max:1,connectionTimeoutMillis:10000,statement_timeout:c.database.statement_timeout||600000,application_name:'patent-text-index-completion'});}
    // Validate all required columns without transferring long documents.
    await pool.query(`SELECT ${metadataColumns},p.claims,p.description FROM cnipa.patent p LIMIT 0`);
    const source=await sourceInfo(pool),cluster=await os();if(!cluster.cluster_uuid)throw new Error('无法取得 OpenSearch cluster_uuid。');
    await capacity(true);
    log(`源库 ${source.count} 篇；目标文本索引 ${c.text.buildIndex}；不会调用 Embedding。`);
    const identity=hash({database:{host:c.database.host,port:c.database.port||5432,database:c.database.database},cluster:cluster.cluster_uuid,index:c.text.buildIndex,alias:c.text.alias,reuse:c.text.reuseExisting,profile:'existing-cjk-full-inverted-source-excluded-v1'});
    state=await optionalJson(file);
    if(state&&(state.schemaVersion!==1||state.identity!==identity))throw new Error('文本进度与当前数据库、集群或索引配置不一致，不能混用。');
    if(state&&hash(state.source)!==hash(source))throw new Error('源数据库数量、最大UUID或最新更新时间变化。请保留进度，停止写入后按说明重新扫描。');
    let defs;
    try{defs=await os(c.text.buildIndex+'/_mapping');}catch(e){
      if(e.status!==404)throw e;
      if(state)throw new Error('文本进度存在但目标索引缺失，请保留进度排查。');
      if(command==='text-check'){log('目标物理索引尚不存在；运行时将按现有规则创建。');return {source,targetExists:false};}
      if(command==='text-activate')throw new Error('没有已完成的文本任务可启用。');
      await os(c.text.buildIndex,textMapping(),'PUT');defs=await os(c.text.buildIndex+'/_mapping');
    }
    if(Object.keys(defs).length!==1||!defs[c.text.buildIndex])throw new Error('text.buildIndex 必须填真实物理索引名，不能填别名或多个索引。');
    validateMapping(defs[c.text.buildIndex]);
    const settings=await os(c.text.buildIndex+'/_settings'),uuid=settings[c.text.buildIndex]?.settings?.index?.uuid;
    if(!uuid)throw new Error('无法取得文本索引 UUID。');
    if(state&&state.indexUuid!==uuid)throw new Error('文本索引已被重建，不能按旧进度继续。');
    const currentCount=(await os(c.text.buildIndex+'/_count')).count;
    if(command==='text-check'){log(`原有 mapping 校验通过；目标当前 ${currentCount} 篇。`);return {source,targetExists:true,indexed:currentCount};}
    if(!state){
      if(command==='text-activate')throw new Error('尚无文本补齐进度，不能启用。');
      const aliases=await os(c.text.buildIndex+'/_alias');
      if(!c.text.reuseExisting&&(currentCount!==0||Object.keys(aliases[c.text.buildIndex]?.aliases||{}).length))throw new Error('reuseExisting=false 时必须使用没有业务别名的空物理索引。');
      state={schemaVersion:1,identity,indexUuid:uuid,source,index:c.text.buildIndex,alias:c.text.alias,startedAt:new Date().toISOString(),initialTargetCount:currentCount,lastId:null,scanned:0,written:0,unchanged:0,stage:'paused'};await save();
      log(c.text.reuseExisting?'原地补齐模式：旧数据保留，已有匹配记录跳过，缺失或过期记录按ID覆盖。':'独立构建模式：不改动旧索引。');
    }
    if(command==='text-activate'){
      if(state.stage!=='complete'||state.scanned!==source.count)throw new Error('文本任务尚未完整核对，不能启用。');
      await os(c.text.buildIndex+'/_refresh',{});
      if((await os(c.text.buildIndex+'/_count')).count!==source.count)throw new Error('文本索引数量与数据库不一致，不能启用。');
      let current={};try{current=await os('_alias/'+c.text.alias);}catch(e){if(e.status!==404)throw e;}
      if(!Object.keys(current).length){try{await os(c.text.alias+'/_mapping');throw new Error('文本 alias 已被物理索引占用，请保留索引排查，工具不会删除它。');}catch(e){if(e.status!==404)throw e;}}
      const actions=Object.entries(current).filter(([,v])=>v.aliases?.[c.text.alias]).map(([index])=>({remove:{index,alias:c.text.alias}}));actions.push({add:{index:c.text.buildIndex,alias:c.text.alias}});
      await os('_aliases',{actions});const resolved=await os('_alias/'+c.text.alias);
      if(Object.keys(resolved).length!==1||!resolved[c.text.buildIndex]?.aliases?.[c.text.alias])throw new Error('文本别名切换未确认。');
      state.activatedAt=new Date().toISOString();await save();
      await fs.writeFile(path.join(dir,'platform-text.env'),`OPENSEARCH_TEXT_INDEX=${JSON.stringify(c.text.alias)}\r\n`);
      log('文本索引已核对并启用。运行 12-更新主平台文本配置.cmd 后重启主平台。');return state;
    }
    if(state.stage==='complete'){log('文本索引补齐已完成；需要时运行启用入口。');return state;}
    if(!c.text.reuseExisting){const a=await os(c.text.buildIndex+'/_alias');if(Object.keys(a[c.text.buildIndex]?.aliases||{}).length)throw new Error('独立构建索引已被业务别名引用，拒绝继续写入。');}
    const limit=options.limit===undefined?Infinity:options.limit;
    if(!(limit===Infinity||Number.isInteger(limit)&&limit>0))throw new Error('limit 必须为正整数。');
    let processed=0;state.stage='running';delete state.error;await save();
    while(!options.shouldStop?.()&&processed<limit){
      await capacity();
      const rows=(await pool.query(`SELECT ${metadataColumns} FROM cnipa.patent p WHERE ($1::uuid IS NULL OR p.id>$1::uuid) AND p.id<=$2::uuid ORDER BY p.id LIMIT $3`,[state.lastId,source.upperId,Math.min(c.text.batchSize,limit-processed)])).rows;
      if(!rows.length)break;
      const metadata=rows.map(r=>textDocument(r,false));
      if(metadata.some(d=>!d.content_version))throw new Error('专利缺少 content_version，不能安全判断是否已经建立索引。');
      const found=await os('_mget',{docs:metadata.map(d=>({_index:c.text.buildIndex,_id:d.patent_id,_source:Object.keys(d)}))});
      if(!Array.isArray(found.docs)||found.docs.length!==metadata.length)throw new Error('_mget 返回数量异常，进度未推进。');
      const needs=[];
      for(let i=0;i<metadata.length;i++){
        const item=found.docs[i],doc=metadata[i];
        if(item.error)throw new Error('_mget 部分读取失败，进度未推进。');
        if(item._id!==doc.patent_id)throw new Error('_mget 返回文档 ID 不匹配。');
        if(!item.found||!Object.entries(doc).every(([k,v])=>JSON.stringify(v)===JSON.stringify(item._source?.[k])))needs.push(doc.patent_id);
      }
      if(needs.length){
        // Long bodies are read only for records that need indexing; existing matching records cost no body read.
        const bodyRows=(await pool.query(`SELECT ${metadataColumns},p.claims,p.description FROM cnipa.patent p WHERE p.id=ANY($1::uuid[]) ORDER BY p.id`,[needs])).rows;
        const versions=new Map(metadata.map(d=>[d.patent_id,d.content_version]));
        if(bodyRows.length!==needs.length||bodyRows.some(r=>!needs.includes(String(r.id))||textDocument(r,false).content_version!==versions.get(String(r.id))))throw new Error('读取正文期间源记录变化或缺失，批次未确认。');
        let lines=[],bytes=0;
        async function flush(){
          if(!lines.length)return;
          for(let n=0;;n++){
            const r=await os('_bulk',lines.join('\n')+'\n');
            if(!Array.isArray(r.items)||r.items.length!==lines.length/2)throw new Error('文本 bulk 返回数量错误。');
            const bad=r.items.map(x=>x.index).filter(x=>!Number.isInteger(x?.status)||x.status<200||x.status>=300||x.error);
            if(!r.errors&&!bad.length)break;
            if(bad.length&&bad.every(x=>[429,500,502,503,504].includes(x?.status))&&n<c.retries){await sleep(Math.min(30000,1000*2**n));continue;}
            throw new Error('文本 bulk 部分失败，当前批次进度未推进；状态：'+bad.map(x=>x?.status||'unknown').join(','));
          }
          lines=[];bytes=0;
        }
        for(const row of bodyRows){
          const doc=textDocument(row),action=JSON.stringify({index:{_index:c.text.buildIndex,_id:doc.patent_id}}),body=JSON.stringify(doc),length=Buffer.byteLength(action)+Buffer.byteLength(body)+2;
          if(length>95*1024**2)throw new Error(`专利 ${doc.patent_id} 超过95MiB单文档限制，原文未截断，请单独排查。`);
          if(bytes+length>8*1024**2)await flush();
          lines.push(action,body);bytes+=length;
        }
        await flush();
      }
      state.lastId=metadata.at(-1).patent_id;state.scanned+=rows.length;state.written+=needs.length;state.unchanged+=rows.length-needs.length;processed+=rows.length;await save();
      log(`文本扫描 ${state.scanned}/${source.count}，确认写入 ${state.written}，已有匹配 ${state.unchanged}`);
    }
    await os(c.text.buildIndex+'/_refresh',{});
    if(state.scanned===source.count){
      if(hash(await sourceInfo(pool))!==hash(source))throw new Error('处理期间源数据变化，不能标记为完成。');
      const count=(await os(c.text.buildIndex+'/_count')).count;
      if(count!==source.count)throw new Error(`数量不一致：源库 ${source.count}，文本索引 ${count}。可能存在源库已删除的旧文献，工具不会自动删除索引数据。`);
      state.stage='complete';state.completedAt=new Date().toISOString();state.indexedCount=count;
    }else{if(processed<limit&&!options.shouldStop?.())throw new Error('扫描提前结束，与起始总数不一致。');state.stage='paused';}
    await save();log(state.stage==='complete'?'文本索引已补齐并核对总数；未自动修改主平台配置。':'已安全暂停，下次从已确认 UUID 继续。');return state;
  }catch(e){if(state){state.stage=state.stage==='complete'?'complete':'paused';state.error=safeError(e,c);await save().catch(()=>{});}throw e;}
  finally{if(pool&&!options.pool)await pool.end().catch(()=>{});await release();}
}
module.exports={executeText,textDocument,textMapping,validateMapping};
