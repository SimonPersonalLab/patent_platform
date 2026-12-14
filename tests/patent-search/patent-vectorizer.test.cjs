require("../helpers/register.cjs");
const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {execute,normalize}=require('../../tools/patent-vectorizer/vectorizer.cjs');

async function fixture(t) {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'patent-vectorizer-test-'));
  const docs=new Map();let created=false,partialFailure=false;let dimensions=3;
  const aliases={};let definition;
  const rows=[1,2,3,4].map((n)=>({id:`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`,title:n===4?'':`标题${n}`,abstract:n===4?'':{paragraph:'动力电池'},kind:'A',pub_country:'CN',pub_date:'20261001',updated_at:new Date('2026-10-01T00:00:00Z'),applicants:['企业'],ipc_codes:['h01m 10/00(2024.01)']}));
  const pool={async query(sql,params){
    if(sql.includes('current_database()'))return {rows:[{db:'patent_etl',count:String(rows.length),upper_id:rows.at(-1).id,newest:'2026-10-01 00:00:00+00'}]};
    if(sql.includes('WHERE ($1::uuid'))return {rows:rows.filter(x=>(!params[0]||x.id>params[0])&&x.id<=params[1]).slice(0,params[2])};
    return {rows:[]};
  }};
  const server=http.createServer(async(req,res)=>{
    let text='';for await(const part of req)text+=part;
    const body=text&&req.url!=='/_bulk'?JSON.parse(text):null;
    let status=200,data;
    if(req.url==='/')data={cluster_uuid:'cluster-test'};
    else if(req.url==='/v1/embeddings')data={data:body.input.map((input,index)=>({index,embedding:Array.from({length:dimensions},(_,n)=>n+index+1)})).reverse()};
    else if(req.url==='/build'&&req.method==='PUT'){created=true;definition=body;data={acknowledged:true};}
    else if(req.url==='/build/_mapping'){if(created)data={build:{mappings:definition.mappings}};else{status=404;data={error:{type:'index_not_found_exception'}};}}
    else if(req.url==='/build/_settings')data={build:{settings:{index:{uuid:'index-test'}}}};
    else if(req.url==='/build/_alias')data={build:{aliases:{...aliases}}};
    else if(req.url==='/build/_count')data={count:docs.size};
    else if(req.url==='/build/_refresh')data={_shards:{failed:0}};
    else if(req.url==='/_alias/semantic'){if(aliases.semantic)data={build:{aliases:{semantic:{}}}};else{status=404;data={error:{type:'alias_missing_exception'}};}}
    else if(req.url==='/semantic/_mapping'){status=404;data={error:{type:'index_not_found_exception'}};}
    else if(req.url==='/_aliases'){for(const action of body.actions){if(action.add)aliases[action.add.alias]={};if(action.remove)delete aliases[action.remove.alias];}data={acknowledged:true};}
    else if(req.url==='/_bulk'){
      const lines=text.trim().split('\n').map(JSON.parse);const items=[];
      for(let i=0;i<lines.length;i+=2){const failure=partialFailure&&i===2;if(!failure)docs.set(lines[i].index._id,lines[i+1]);items.push({index:{status:failure?400:201,...(failure?{error:{type:'test_failure'}}:{})}});}
      data={errors:partialFailure,items};partialFailure=false;
    } else {status=500;data={error:{type:'unexpected_route'}};}
    res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  const c={database:{host:'127.0.0.1',database:'patent_etl',user:'test'},opensearch:{url:base,buildIndex:'build',alias:'semantic'},embedding:{baseUrl:base+'/v1',model:'test-model',version:'v1'},batchSize:2,timeoutSeconds:10,retries:0};
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));assert.ok(directory.startsWith(path.join(os.tmpdir(),'patent-vectorizer-test-')));await fs.rm(directory,{recursive:true,force:true});});
  return {c,rows,docs,aliases,directory,options:{pool,directory,log:()=>{}},failOnce(){partialFailure=true},changeDimension(){dimensions=4}};
}

test('title/abstract metadata matches existing search normalization',()=>{
  const d=normalize({id:'a',title:'标题',abstract:{text:'摘要'},updated_at:new Date('2026-10-01T00:00:00Z'),pub_date:'20261001',applicants:['甲'],ipc_codes:['h01m 10/00(2024.01)']});
  assert.equal(d.abstract,'摘要');assert.equal(d.content_version,'2026-10-01T00:00:00.000Z');assert.equal(d.pub_date,'2026-10-01');assert.deepEqual(d.ipc_codes,['H01M10/00']);
});
test('trial cannot publish; full resume preserves cursor, excludes empty text and publishes only after count check',async t=>{
  const f=await fixture(t);
  const trial=await execute(f.c,'run',{...f.options,limit:2});assert.equal(trial.scanned,2);assert.equal(trial.stage,'paused');
  await assert.rejects(execute(f.c,'activate',f.options),/未完成/);assert.equal(f.aliases.semantic,undefined);
  const full=await execute(f.c,'run',f.options);assert.equal(full.stage,'complete');assert.equal(full.scanned,4);assert.equal(full.indexed,3);assert.equal(full.empty,1);
  assert.equal(f.docs.size,3);assert.equal(f.docs.get(f.rows[0].id).content_version,'2026-10-01T00:00:00.000Z');
  await execute(f.c,'activate',f.options);assert.ok(f.aliases.semantic);assert.match(await fs.readFile(path.join(f.directory,'platform-vector.env'),'utf8'),/PATENT_EMBEDDING_MODEL="test-model"/);
});
test('partial bulk failure does not advance checkpoint; resume overwrites already successful IDs without duplicates',async t=>{
  const f=await fixture(t);f.failOnce();await assert.rejects(execute(f.c,'run',f.options),/部分写入失败/);
  const state=JSON.parse(await fs.readFile(path.join(f.directory,'progress.json'),'utf8'));assert.equal(state.scanned,0);assert.equal(state.lastId,null);assert.equal(f.docs.size,1);
  const result=await execute(f.c,'run',f.options);assert.equal(result.stage,'complete');assert.equal(f.docs.size,3);
});
test('resume rejects a changed model dimension and changed source instead of mixing vectors',async t=>{
  const f=await fixture(t);await execute(f.c,'run',{...f.options,limit:1});f.changeDimension();await assert.rejects(execute(f.c,'run',f.options),/进度与当前/);assert.equal(f.docs.size,1);
});
test('resume refuses changed database coverage',async t=>{
  const f=await fixture(t);await execute(f.c,'run',{...f.options,limit:1});f.rows.pop();await assert.rejects(execute(f.c,'run',f.options),/源数据库/);assert.equal(f.docs.size,1);
});
test('real isolated PostgreSQL: JSONB title/abstract, UUID cursor and timestamp versions', {skip:!process.env.PATENT_VECTOR_TEST_PG_PORT}, async t=>{
  const f=await fixture(t);
  const {Pool}=require('../../tools/patent-vectorizer/vendor/node_modules/pg');
  const database={host:'127.0.0.1',port:Number(process.env.PATENT_VECTOR_TEST_PG_PORT),database:'postgres',user:'vector_test'};
  const pool=new Pool({...database,max:1});t.after(()=>pool.end());
  await pool.query(`CREATE SCHEMA cnipa;
    CREATE TABLE cnipa.patent(id uuid PRIMARY KEY,title jsonb,abstract jsonb,kind text,pub_country text,pub_date text,updated_at timestamptz);
    CREATE TABLE cnipa.patent_applicant(patent_id uuid,name text);
    CREATE TABLE cnipa.patent_ipc(patent_id uuid,ipc_code text);`);
  for(const row of f.rows){
    await pool.query('INSERT INTO cnipa.patent VALUES($1,$2::jsonb,$3::jsonb,$4,$5,$6,$7)',[row.id,JSON.stringify(row.title),JSON.stringify(row.abstract),row.kind,row.pub_country,row.pub_date,row.updated_at]);
    await pool.query('INSERT INTO cnipa.patent_applicant VALUES($1,$2)',[row.id,'企业']);
    await pool.query('INSERT INTO cnipa.patent_ipc VALUES($1,$2)',[row.id,'H01M 10/00(2024.01)']);
  }
  f.c.database=database;const options={...f.options,pool};
  const trial=await execute(f.c,'run',{...options,limit:2});assert.equal(trial.scanned,2);
  const full=await execute(f.c,'run',options);assert.equal(full.stage,'complete');assert.equal(full.indexed,3);assert.equal(f.docs.size,3);
  const first=f.docs.get(f.rows[0].id);assert.deepEqual(first.ipc_codes,['H01M10/00']);assert.equal(first.content_version,'2026-10-01T00:00:00.000Z');
  await execute(f.c,'activate',options);assert.ok(f.aliases.semantic);
});
