require("../helpers/register.cjs");
const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {executeText,textDocument,textMapping,validateMapping}=require('../../tools/patent-vectorizer/text-indexer.cjs');

async function fixture(t){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'patent-text-test-'));
  const rows=[1,2,3,4].map(n=>({id:`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`,doc_number:`CN${n}A`,title:`标题${n}`,abstract:{text:'动力电池'},claims:{text:`权利要求${n}`},description:{text:`说明书${n}`},kind:'A',pub_country:'CN',app_date:'20250101',pub_date:'20260101',grant_date:null,updated_at:new Date('2026-10-01T00:00:00Z'),applicants:['企业'],ipc_codes:['H01M 10/00(2024.01)']}));
  const docs=new Map([[rows[0].id,textDocument(rows[0])]]),bodyReads=[],aliases={};
  let fail=false,lowDisk=false;const definition=textMapping();
  const pool={async query(sql,params){
    if(sql.includes('current_database()'))return {rows:[{db:'patent_etl',count:String(rows.length),upper_id:rows.at(-1).id,newest:'2026-10-01 00:00:00+00'}]};
    if(sql.includes('LIMIT 0'))return {rows:[]};
    if(sql.includes('WHERE p.id=ANY')){bodyReads.push(...params[0]);return {rows:rows.filter(r=>params[0].includes(r.id))};}
    if(sql.includes('WHERE ($1::uuid'))return {rows:rows.filter(r=>(!params[0]||r.id>params[0])&&r.id<=params[1]).slice(0,params[2]).map(({claims,description,...r})=>r)};
    throw Error('Unexpected SQL');
  }};
  const server=http.createServer(async(req,res)=>{
    let text='';for await(const p of req)text+=p;
    const body=text&&req.url!=='/_bulk'?JSON.parse(text):null;let status=200,data;
    if(req.url==='/')data={cluster_uuid:'text-cluster'};
    else if(req.url==='/_nodes/stats/fs')data={nodes:{one:{roles:['data'],fs:{total:{available_in_bytes:lowDisk?100:1024**4}}}}};
    else if(req.url==='/text_build/_mapping')data={text_build:{mappings:definition.mappings}};
    else if(req.url==='/text_build/_settings')data={text_build:{settings:{index:{uuid:'text-index-uuid'}}}};
    else if(req.url==='/text_build/_count')data={count:docs.size};
    else if(req.url==='/text_build/_alias')data={text_build:{aliases:{...aliases}}};
    else if(req.url==='/text_build/_refresh')data={_shards:{failed:0}};
    else if(req.url==='/_mget')data={docs:body.docs.map(d=>{const value=docs.get(d._id);if(!value)return {_id:d._id,found:false};const {claims_text,description_text,...source}=value;return {_id:d._id,found:true,_source:source};})};
    else if(req.url==='/_bulk'){
      const lines=text.trim().split('\n').map(JSON.parse),items=[];
      for(let i=0;i<lines.length;i+=2){const bad=fail&&i===2;if(!bad)docs.set(lines[i].index._id,lines[i+1]);items.push({index:{status:bad?400:201,...(bad?{error:{type:'test_error'}}:{})}});}
      data={errors:fail,items};fail=false;
    }
    else if(req.url==='/_alias/text_live'){if(aliases.text_live)data={text_build:{aliases:{text_live:{}}}};else{status=404;data={error:{type:'alias_missing_exception'}};}}
    else if(req.url==='/text_live/_mapping'){status=404;data={error:{type:'index_not_found_exception'}};}
    else if(req.url==='/_aliases'){for(const action of body.actions){if(action.add)aliases[action.add.alias]={};if(action.remove)delete aliases[action.remove.alias];}data={acknowledged:true};}
    else{status=500;data={error:{type:'unexpected_route'}};}
    res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const c={database:{host:'127.0.0.1',database:'patent_etl',user:'test'},opensearch:{url:`http://127.0.0.1:${server.address().port}`,buildIndex:'semantic_build',alias:'semantic'},text:{buildIndex:'text_build',alias:'text_live',reuseExisting:true,batchSize:2,minFreeDiskGB:5},timeoutSeconds:10,retries:0};
  t.after(async()=>{await new Promise(r=>server.close(r));assert.ok(directory.startsWith(path.join(os.tmpdir(),'patent-text-test-')));await fs.rm(directory,{recursive:true,force:true});});
  return {c,rows,docs,bodyReads,definition,aliases,directory,options:{pool,directory,log:()=>{}},failOnce(){fail=true},lowDisk(){lowDisk=true}};
}

test('mapping matches current CJK fields and excludes long source only, not inverted indexing',()=>{
  const m=textMapping();validateMapping({mappings:m.mappings});assert.deepEqual(m.mappings._source.excludes,['claims_text','description_text']);
  assert.equal(m.mappings.properties.claims_text.analyzer,'cjk');assert.equal(m.mappings.properties.description_text.analyzer,'cjk');
  assert.throws(()=>validateMapping({mappings:{...m.mappings,_source:{excludes:[]}}}),/排除/);
});
test('completion skips matching records without reading their long bodies; trial resumes and publishes after count verification',async t=>{
  const f=await fixture(t);const trial=await executeText(f.c,'text-run',{...f.options,limit:1});
  assert.equal(trial.unchanged,1);assert.equal(trial.written,0);assert.deepEqual(f.bodyReads,[]);
  await assert.rejects(executeText(f.c,'text-activate',f.options),/尚未完整/);
  const complete=await executeText(f.c,'text-run',f.options);assert.equal(complete.stage,'complete');assert.equal(complete.scanned,4);assert.equal(complete.written,3);assert.equal(f.docs.size,4);assert.ok(!f.bodyReads.includes(f.rows[0].id));
  assert.equal(f.docs.get(f.rows[1].id).claims_text,'权利要求2');assert.equal(f.docs.get(f.rows[1].id).description_text,'说明书2');
  await executeText(f.c,'text-activate',f.options);assert.ok(f.aliases.text_live);assert.match(await fs.readFile(path.join(f.directory,'platform-text.env'),'utf8'),/OPENSEARCH_TEXT_INDEX="text_live"/);
});
test('partial text bulk failure leaves cursor unchanged and retries skip already committed IDs',async t=>{
  const f=await fixture(t);await executeText(f.c,'text-run',{...f.options,limit:1});f.failOnce();
  await assert.rejects(executeText(f.c,'text-run',f.options),/bulk 部分失败/);
  const state=JSON.parse(await fs.readFile(path.join(f.directory,'text-progress.json'),'utf8'));assert.equal(state.scanned,1);assert.equal(state.lastId,f.rows[0].id);assert.equal(f.docs.size,2);
  const complete=await executeText(f.c,'text-run',f.options);assert.equal(complete.stage,'complete');assert.equal(f.docs.size,4);
  assert.equal(f.bodyReads.filter(id=>id===f.rows[1].id).length,1);
});
test('disk guard stops before indexing and does not call model APIs',async t=>{
  const f=await fixture(t);f.lowDisk();await assert.rejects(executeText(f.c,'text-run',f.options),/可用空间低于/);assert.equal(f.docs.size,1);assert.equal(f.bodyReads.length,0);
});
test('incompatible existing mapping is refused without changes',async t=>{
  const f=await fixture(t);f.definition.mappings.properties.title.analyzer='standard';await assert.rejects(executeText(f.c,'text-run',f.options),/cjk/);assert.equal(f.docs.size,1);
});
test('orphan target documents block completion rather than being deleted',async t=>{
  const f=await fixture(t);f.docs.set('orphan',{patent_id:'orphan'});await assert.rejects(executeText(f.c,'text-run',f.options),/数量不一致/);assert.ok(f.docs.has('orphan'));await assert.rejects(executeText(f.c,'text-activate',f.options),/尚未完整/);
});

test('real PostgreSQL + native OpenSearch: retained historical record, full inverted search and excluded long _source', {skip:!process.env.PATENT_TEXT_TEST_OS_URL},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'patent-text-test-'));
  const {Pool}=require('../../tools/patent-vectorizer/vendor/node_modules/pg');
  const pool=new Pool({host:'127.0.0.1',port:Number(process.env.PATENT_VECTOR_TEST_PG_PORT||15433),database:'postgres',user:'vector_test',max:1});
  const base=process.env.PATENT_TEXT_TEST_OS_URL;
  async function request(route,body,method=body?'POST':'GET'){const r=await fetch(base+'/'+route,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const data=await r.json();if(!r.ok)throw Error(JSON.stringify(data));return data;}
  t.after(async()=>{await pool.end();assert.ok(directory.startsWith(path.join(os.tmpdir(),'patent-text-test-')));await fs.rm(directory,{recursive:true,force:true});});
  await pool.query(`CREATE SCHEMA cnipa;CREATE TABLE cnipa.patent(id uuid PRIMARY KEY,doc_number text,title jsonb,abstract jsonb,claims jsonb,description jsonb,kind text,pub_country text,app_date text,pub_date text,grant_date text,updated_at timestamptz);CREATE TABLE cnipa.patent_applicant(patent_id uuid,name text);CREATE TABLE cnipa.patent_ipc(patent_id uuid,ipc_code text);`);
  const rows=[1,2,3].map(n=>({id:`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`,doc_number:`CN${n}A`,title:'新能源汽车',abstract:{text:'电池充电'},claims:{text:'exclusivebatteryterm 动力电池'},description:{text:'exclusivemotorterm 电机系统'},kind:'A',pub_country:'CN',app_date:'20250101',pub_date:'20260101',grant_date:null,updated_at:new Date('2026-10-01T00:00:00Z'),applicants:['企业'],ipc_codes:['H01M10/00']}));
  for(const r of rows){await pool.query('INSERT INTO cnipa.patent VALUES($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8,$9,$10,$11,$12)',[r.id,r.doc_number,JSON.stringify(r.title),JSON.stringify(r.abstract),JSON.stringify(r.claims),JSON.stringify(r.description),r.kind,r.pub_country,r.app_date,r.pub_date,r.grant_date,r.updated_at]);await pool.query('INSERT INTO cnipa.patent_applicant VALUES($1,$2)',[r.id,'企业']);await pool.query('INSERT INTO cnipa.patent_ipc VALUES($1,$2)',[r.id,'H01M10/00']);}
  await request('text_build',textMapping(),'PUT');await request('text_build/_doc/'+rows[0].id,textDocument(rows[0]),'PUT');await request('text_build/_refresh',{});
  const c={database:{host:'127.0.0.1',port:15433,database:'postgres',user:'vector_test'},opensearch:{url:base,buildIndex:'semantic_build',alias:'semantic'},text:{buildIndex:'text_build',alias:'text_live',reuseExisting:true,batchSize:2,minFreeDiskGB:1},timeoutSeconds:120,retries:1};
  const options={pool,directory,log:()=>{}};const trial=await executeText(c,'text-run',{...options,limit:1});assert.equal(trial.unchanged,1);assert.equal(trial.written,0);
  const full=await executeText(c,'text-run',options);assert.equal(full.stage,'complete');assert.equal(full.written,2);
  for(const [field,term] of [['claims_text','exclusivebatteryterm'],['description_text','exclusivemotorterm']]){const r=await request('text_build/_search',{query:{match_phrase:{[field]:term}}});assert.equal(r.hits.total.value,3);for(const h of r.hits.hits){assert.equal(h._source.claims_text,undefined);assert.equal(h._source.description_text,undefined);assert.equal(h._source.title,'新能源汽车');}}
  await executeText(c,'text-activate',options);assert.equal((await request('text_live/_count')).count,3);
});
