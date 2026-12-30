const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
require("../helpers/register.cjs");
const { defaultWeights, parseWeights } = require("../../src/modules/patent-search/server/recommendation-weights.ts");
const { rankIpc, terms } = require("../../src/modules/patent-search/server/ipc/rank.ts");
const { rankExpansions } = require("../../src/modules/patent-search/server/services/keyword-recommendation/evidence.ts");
const { similarPatents, wordCounts } = require("../../src/modules/patent-search/server/search/recommendation-corpus.ts");
const { loadCases, partition, fromHits } = require("../../tools/recommendation-eval/samples.cjs");
const { optimize, variants, measure } = require("../../tools/recommendation-eval/optimize.cjs");
const { save, apply } = require("../../tools/recommendation-eval/report.cjs");
const { options } = require("../../tools/recommendation-eval/tune.cjs");

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "推荐评测 test-"));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function setEnv(t, values) {
  for (const [key,value] of Object.entries(values)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => old === undefined ? delete process.env[key] : process.env[key] = old);
  }
}

test("内置题和自备题按同族和主题分组，题序变化不改变分组", t=>{
  const rows = loadCases().keywords;
  assert.equal(rows.length,48);
  const names = group => group.map(g=>g.key);
  assert.deepEqual(names(partition(rows,123).validation),names(partition([...rows].reverse(),123).validation));
  assert.equal(options([]).count,100);
  assert.throws(()=>options(["--count","0"]));
  const file = path.join(temp(t),"custom.json");
  const custom = rows.slice(0,4).map((r,i)=>({ id:r.id, input:r.input, expected:{expansions:r.answers}, reference:{familyId:"family"+Math.floor(i/2)} }));
  custom[2].input = custom[1].input;
  fs.writeFileSync(file,JSON.stringify(custom));
  const split = partition(loadCases(file).keywords,1);
  assert.equal(split.train.length,0);
  assert.equal(split.validation[0].group.length,4);
  fs.writeFileSync(file,JSON.stringify([{input:custom[0].input,actual:{keywords:["错"]},expected:{expansions:[]}}]));
  assert.throws(()=>loadCases(file),/参考答案/);
});

test("从不同小类轮取，原文、记录的 IPC 和公开号不直接作为查询",()=>{
  const hit = (id,title,code,family_id)=>({_id:id,_source:{title,ipc_codes:[code],family_id,patent_id:id}});
  const rows = fromHits([hit("1","一种电池冷却板 H01M10/613","H01M 10/613","a"),
    hit("2","液冷散热板组件","H01M10/00","a"),hit("3","动力电池托盘","H01M10/01","b"),
    hit("4","CN12345678U 服务器散热器","G06F1/20","c")],10);
  assert.deepEqual(rows.map(r=>r.id),["1","4","3"]);
  assert.equal(rows[0].exclude.familyId,"a");
  assert.doesNotMatch(JSON.stringify(rows.map(r=>r.input)),/CN12345678|H01M/);
});

test("评测对相似专利、热度和全库词频查询均排除自身及同族",async t=>{
  setEnv(t,{OPENSEARCH_URL:"http://example.invalid",OPENSEARCH_TEXT_INDEX:"test-index"});
  const queries=[];
  t.mock.method(globalThis,"fetch",async(_,opts)=>{
    const body=JSON.parse(opts.body); queries.push(body);
    const aggregations=body.aggs?.popular ? { popular:{buckets:[]} } :
      Object.fromEntries(Object.keys(body.aggs||{}).map(key=>[key,{doc_count:10}]));
    return Response.json({hits:{total:{value:100,relation:"eq"},hits:[{_id:"x",_source:{ipc_codes:["H01M10/613"]}}]},aggregations});
  });
  const omit={id:"row-id",patentId:"patent",familyId:"family"};
  await similarPatents(["电池"],"散热",undefined,omit);
  await wordCounts(["液冷"],["电池"],[],undefined,omit);
  assert.equal(queries.length,3);
  for(const body of queries) assert.deepEqual(body.query.bool.must_not,
    [{ids:{values:["row-id"]}},{term:{patent_id:"patent"}},{term:{family_id:"family"}}]);
});

test("IPC 重排包含原本位于前十之外的候选，保持线上默认顺序及父类限制",()=>{
  const catalog = Array.from({length:16},(_,i)=>({
    code:"H01M"+(i+1)+"/00",description:i===15?"电池":"电池冷却",text:"电池",searchText:"电池",
  }));
  const target=catalog.at(-1).code;
  let replay;
  const live=rankIpc(catalog,{tokens:terms("电池冷却"),words:["电池冷却"],nearby:{size:30,families:0,
    titles:[],support:new Map([[target,{count:12,score:.3}]])},capture: fn=>replay=fn});
  const original=live.items.map(r=>r.entry.code);
  assert.deepEqual(replay(defaultWeights.ipc),original);
  assert.ok(!original.includes(target));
  assert.equal(replay({...defaultWeights.ipc,neighbors:.6,lexical:.01,domain:.04,feature:.3,core:.05})[0],target);
  assert.deepEqual(replay(defaultWeights.ipc),original);
});

test("关键词排序回放固定候选与原始顺序，不重复访问后端",async t=>{
  setEnv(t,{OPENSEARCH_URL:"http://example.invalid",PATENT_EMBEDDING_MODEL:"your-disabled"});
  const mock=t.mock.method(globalThis,"fetch",async(_,opts)=>{
    const body=JSON.parse(opts.body);
    return Response.json({hits:{total:{value:1000,relation:"eq"},hits:[]},
      aggregations:Object.fromEntries(Object.keys(body.aggs||{}).map(k=>[k,{doc_count:k.endsWith("0")?20:10}]))});
  });
  let replay;
  const live=await rankExpansions(["电池"],"冷却",["电芯","电源"].map(term=>({term,relation:"similarTerms"})),undefined,{capture:fn=>replay=fn});
  assert.deepEqual(replay(defaultWeights.keywords),live.map(r=>r.term));
  assert.equal(live.length,2);
  for(const w of variants(defaultWeights.keywords,defaultWeights.keywords)) replay(w);
  assert.equal(mock.mock.callCount(),2);
});

const rows = loadCases().keywords;
const config = {kind:"keywords",rows,seed:10,base:defaultWeights.keywords,defaults:defaultWeights.keywords};
const improve = async (_,row)=>({replay:w=>w.semantic > .3 ? [row.answers[0]] : ["偏题"]});
test("训练只看训练集，独立验证退步或样本不足不允许应用",async()=>{
  const validation = new Set(partition(rows,10).validation.flatMap(r=>r.group.map(i=>i.id)));
  let calls=0;
  const good=await optimize({...config,collect:async(...args)=>{calls++;return improve(...args);}});
  assert.equal(calls,rows.length);
  assert.equal(good.approved,true);
  assert.equal(good.validation.n,12);
  const bad=await optimize({...config,collect:async(k,r)=>validation.has(r.id)
    ? {replay:w=>w.semantic > .3?[]:[r.answers[0]]}:improve(k,r)});
  assert.deepEqual(good.candidate,bad.candidate);
  assert.equal(bad.approved,false);
  assert.equal((await optimize({...config,rows:rows.slice(0,24),collect:improve})).approved,false);
  const tied=await optimize({...config,collect:async()=>({replay:()=>[]})});
  assert.deepEqual(tied.candidate,config.base);
  assert.equal(tied.approved,false);
  const metrics=measure("ipc",{answers:["H01M10/613"],negative:["B01D"]},["B01D","H01M 10/613"]);
  assert.equal(metrics.recall,1);assert.equal(metrics.negative,1);assert.equal(metrics.mrr,.5);
});

test("建议仅写入已通过的权重，配置变动拒绝应用，可备份回退；HTML 转义题目",async t=>{
  const dir=temp(t);
  const weightsPath=path.join(dir,"active.json");
  const engine={weightsPath,fingerprint:"fixture",parseWeights,readWeights:()=>fs.existsSync(weightsPath)
    ? parseWeights(JSON.parse(fs.readFileSync(weightsPath))):defaultWeights};
  const good=await optimize({...config,collect:improve});
  good.details[0].query="<script>alert(1)</script>";
  const report={run:"test",seed:10,familyCount:0,info:{fingerprint:"fixture",index:"index",population:2000,ipc:100,embedding:"demo"},
    results:[good,{kind:"ipc",approved:false,reasons:["没有变动"]}]};
  save(dir,report,defaultWeights);
  assert.doesNotMatch(fs.readFileSync(path.join(dir,"latest.html"),"utf8"),/<script>/);
  assert.throws(()=>apply({...engine,fingerprint:"other"}),/变化/);
  assert.equal(fs.existsSync(weightsPath),false);
  apply(engine);
  assert.deepEqual(engine.readWeights().keywords,good.candidate);
  assert.deepEqual(engine.readWeights().ipc,defaultWeights.ipc);
  assert.throws(()=>apply(engine),/变化/);
  apply(engine,true);assert.deepEqual(engine.readWeights(),defaultWeights);
  assert.throws(()=>apply(engine,true),/没有/);
  report.info.sample=true;
  save(dir,report,defaultWeights);
  assert.throws(()=>apply(engine),/没有通过/);
  assert.throws(()=>parseWeights({version:1, weights:{ipc:defaultWeights.ipc, keywords:{...defaultWeights.keywords,source:-1}}}));
});

test("从带空格和中文的独立目录执行命令入口，模拟三项服务，输出两组真实排序的报告", t=>{
  const dir=temp(t);
  const project=path.resolve(__dirname,"../..");
  const tools=path.join(dir,"tools");
  fs.mkdirSync(path.join(tools,"portable-runtime"),{recursive:true});
  fs.copyFileSync(path.join(project,"tools/portable-runtime/vectorize-ipc.cjs"),path.join(tools,"portable-runtime/vectorize-ipc.cjs"));
  fs.cpSync(path.join(project,"tools/recommendation-eval"),path.join(tools,"recommendation-eval"),{recursive:true});
  for(const name of ["node_modules","src"]) fs.symlinkSync(path.join(project,name),path.join(dir,name),"junction");
  fs.writeFileSync(path.join(dir,".env"),[
    "OPENSEARCH_URL=http://search.invalid","OPENSEARCH_TEXT_INDEX=patents_text",
    "REDIS_URL=redis://127.0.0.1:1","IPC_REDIS_VECTOR_KEY=mock",
    "OPENAI_EMBEDDING_MODEL=test-embedding","OPENAI_EMBEDDING_BASE_URL=http://model.invalid",
    "OPENAI_BASE_URL=http://model.invalid","OPENAI_CHAT_MODEL=test-chat","OPENAI_API_KEY=private-key-placeholder",
  ].join("\n"));
  fs.writeFileSync(path.join(dir,"mock.cjs"),`
    const Redis=require("ioredis").Redis;
    const fs=require("node:fs");
    const db=fs.existsSync("redis.json")?JSON.parse(fs.readFileSync("redis.json")):{mock:{old:"[1,0,1]"}};
    Redis.prototype.hlen=async key=>Object.keys(db[key]||{}).length;
    Redis.prototype.watch=Redis.prototype.unwatch=async()=>"OK";
    Redis.prototype.info=async()=>"used_memory:1\\nmaxmemory:"+(process.env.FULL?"2":"0");
    Redis.prototype.del=async key=>delete db[key];
    Redis.prototype.scan=async(cursor,match,pattern)=>{
      if (process.env.NOSCAN) throw Error("NOPERM");
      if (match!=="MATCH" || pattern!=="mock:backup:*") process.exit(23);
      const names=Object.keys(db).filter(key=>key.startsWith("mock:backup:"));
      return cursor==="0" ? ["9",names.slice(0,1)] : ["0",names];
    };
    Redis.prototype.eval=async(script,n,latest,older,count)=>{
      if(n!==2 || !script.includes("UNLINK") || !script.includes("DEL") || latest===older ||
        !older.startsWith("mock:backup:") || older.endsWith(":manual")) process.exit(24);
      if(Object.keys(db[latest]||{}).length!==count) throw Error("IPC_BACKUP_CHANGED");
      if(!db[older] || typeof db[older]!=="object") return 0;
      delete db[older];
      fs.writeFileSync("redis.json",JSON.stringify(db));
      return 1;
    };
    Redis.prototype.pipeline=()=>({
      hmset(key,...pairs){db[key]??={};for(let i=0;i<pairs.length;i+=2)db[key][pairs[i]]=pairs[i+1];return this;},
      expire(){return this;},
      hmget(key,...fields){this.read=fields.map(f=>db[key][f]);return this;},
      async exec(){return [[null,"OK"],[null,1],[null,process.env.CORRUPT?["bad"]:this.read]];}
    });
    Redis.prototype.multi=()=>({
      eval(script,n,staged,key,backup,count,prev,first){
        if(n!==3 || key!=="mock" || !script.includes("RENAME") || !script.includes("HLEN")) process.exit(21);
        if(Object.keys(db[staged]).length!==count || Object.keys(db[key]).length!==prev || (first && !db[key][first])) process.exit(22);
        this.commit=()=>{db[backup]=db[key];db[key]=db[staged];delete db[staged];fs.writeFileSync("redis.json",JSON.stringify(db));};
        return this;
      },
      async exec(){if(process.env.CONFLICT)return null;this.commit();return [[null,1]];}
    });
    Redis.prototype.hscan=async()=>["0",["H01M10/613",JSON.stringify({title_zh:"电池冷却"})]];
    Redis.prototype.hmget=async(key,...fields)=>fields.map(field=>key==="mock"?(process.env.INTRANET?
      (process.env.POSTFAIL?null:db[key][field]||null):"[1,0]"):JSON.stringify({title_zh:"电池冷却"}));
    if (process.env.ANSWER) Object.defineProperty(process.stdin, "isTTY", {value:true});
    Redis.prototype.sendCommand=()=>{throw Error("unexpected redis command");};
    globalThis.fetch=async(url,init)=>{
      url=String(url);
      if(url.endsWith("/_count")) return Response.json({count:2000000});
      if(process.env.READONLY) throw Error("unexpected model call");
      if(url.endsWith("/chat/completions")) return Response.json({
        id:"chatcmpl-example",object:"chat.completion",created:1,model:"test-chat",
        choices:[{index:0,message:{role:"assistant",content:JSON.stringify({similarTerms:["冷却板","水冷板"]})},finish_reason:"stop"}],
      });
      const data=JSON.parse(init.body);
      if(url.endsWith("/embeddings") && process.env.INTRANET) {
        if(!url.startsWith("http://internal.invalid/") || data.model !== "qwen3-embedding-4b") process.exit(11);
        if(data.input.some(text=>text==="H01M10/613 电池冷却")) require("node:fs").appendFileSync("built.txt","1");
      }
      if(url.endsWith("/embeddings")) return Response.json({data:data.input.map((_,index)=>({index,embedding:[1,0]}))});
      if(!url.endsWith("/_search")) throw Error("unexpected URL");
      const hit={_id:"1",_score:1,_source:{family_id:"F",patent_id:"1",title:"动力电池冷却板",ipc_codes:["H01M10/613"]}};
      const aggregations=data.aggs?.popular?{popular:{buckets:[]}}:
        Object.fromEntries(Object.keys(data.aggs||{}).map(k=>[k,{doc_count:10}]));
      const hits=data.query?.bool?.must_not?[]:[hit];
      return Response.json({hits:{total:{value:2000000,relation:"eq"},hits},aggregations});
    };
  `);
  const env={PATH:process.env.PATH, NODE_ENV:"test"};
  if(process.env.SystemRoot) env.SystemRoot=process.env.SystemRoot;
  const result=spawnSync(process.execPath,["--no-warnings","--experimental-transform-types",
    "--require","./mock.cjs","tools/recommendation-eval/tune.cjs","--count","1"],
    {cwd:dir,env,encoding:"utf8",timeout:25000});
  assert.equal(result.status,0,(result.stdout+result.stderr).slice(-1600));
  const output=path.join(dir,"output/recommendation-eval");
  const latest=JSON.parse(fs.readFileSync(path.join(output,"latest.json")));
  const data=fs.readFileSync(path.join(output,latest.run,"report.json"),"utf8");
  const report=JSON.parse(data);
  assert.equal(report.results[0].details.length,48);
  assert.ok(report.results[0].details.some(row=>row.before.includes("水冷板")));
  assert.equal(report.results[1].details[0].sample,0);
  assert.deepEqual(report.results[1].details[0].before,["H01M10/613"]);
  assert.doesNotMatch(data,/private-key-placeholder|model.invalid/);
  assert.equal(fs.existsSync(path.join(output,"active.json")),false);

  const intranet={...env, INTRANET:"1", PATENT_EMBEDDING_BASE_URL:"http://internal.invalid/v1",
    PATENT_EMBEDDING_MODEL:"qwen3-embedding-4b", PATENT_EMBEDDING_API_KEY:"intranet-secret"};
  function run(args,extra={},input="") {
    return spawnSync(process.execPath,["--no-warnings","--experimental-transform-types",
      "--require","./mock.cjs",extra.ANSWER?"tools/recommendation-eval/rebuild-ipc.cjs":"tools/recommendation-eval/tune.cjs",...args],
      {cwd:dir,env:{...intranet,...extra},input,encoding:"utf8",timeout:25000});
  }
  const inspect=run(["--check"],{READONLY:"1"});
  assert.equal(inspect.status,1,inspect.stdout+inspect.stderr);
  assert.match(inspect.stdout,/IPC_NO_MATCH/);
  const check=()=>fs.readFileSync(path.join(output,"ipc-check.txt"),"utf8");
  assert.doesNotMatch(check(),/internal.invalid|intranet-secret|127\.0\.0\.1|private-key-placeholder/);
  assert.match(check(),/qwen3-embedding-4b/);
  const declined=run([],{ANSWER:"1"},"\n");
  assert.equal(declined.status,0,declined.stdout+declined.stderr);
  assert.equal(fs.existsSync(path.join(output,"ipc-cache")),false);
  const redisFile=path.join(dir,"redis.json");
  const cache=path.join(output,"ipc-cache");
  for(const key of ["CORRUPT","FULL","CONFLICT"]) {
    const failed=run([],{ANSWER:"1",[key]:"1"},"BUILD\n");
    assert.equal(failed.status,1,failed.stdout+failed.stderr);
    assert.equal(fs.existsSync(redisFile),false);
    assert.equal(fs.readdirSync(cache).length,1);
    assert.match(failed.stderr,/回读不一致|配额剩余空间不足|字典已变化/);
  }
  const build=run([],{ANSWER:"1"},"BUILD\n");
  assert.equal(build.status,0,build.stdout+build.stderr);
  assert.match(build.stdout,/重建成功/);
  assert.equal(fs.existsSync(cache),false);
  const db=JSON.parse(fs.readFileSync(redisFile));
  const rec=JSON.parse(fs.readFileSync(path.join(output,"ipc-redis-backup.json")));
  assert.deepEqual(db[rec.backup],{old:"[1,0,1]"});
  assert.deepEqual(Object.values(db.mock),["[1,0]"]);
  assert.equal(run(["--check"],{READONLY:"1"}).status,0);
  assert.match(check(),/IPC_READY/);
  const rerun=run(["--count","1"]);
  assert.equal(rerun.status,0,rerun.stdout+rerun.stderr);
  const local=JSON.parse(fs.readFileSync(path.join(output,"latest.json")));
  const resultLocal=JSON.parse(fs.readFileSync(path.join(output,local.run,"report.json")));
  assert.equal(resultLocal.results[0].details.length,48);
  assert.deepEqual(resultLocal.results[1].details[0].before,["H01M10/613"]);
  assert.doesNotMatch(JSON.stringify(resultLocal),/internal.invalid|intranet-secret/);
  assert.equal(fs.existsSync(path.join(output,"active.json")),false);
  const undo=run(["--rollback"],{ANSWER:"1"},"ROLLBACK\n");
  assert.equal(undo.status,0,undo.stdout+undo.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(redisFile)).mock,{old:"[1,0,1]"});
  assert.equal(run(["--check"],{READONLY:"1"}).status,1);
  assert.equal(fs.readFileSync(path.join(dir,"built.txt"),"utf8"),"11111");

  // 旧版可能有多份历史备份。当前键之外的备份、人工备份和其他类型的键不能删除。
  const readDb=()=>JSON.parse(fs.readFileSync(redisFile));
  const latestBackup=()=>JSON.parse(fs.readFileSync(path.join(output,"ipc-redis-backup.json"))).backup;
  const backups=()=>Object.keys(readDb()).filter(k=>k.startsWith("mock:backup:") &&
    !k.endsWith(":manual") && typeof readDb()[k]==="object");
  const { randomUUID }=require("node:crypto");
  const ignored={
    ["other:backup:"+randomUUID()]:{other:"retain"},
    "mock:backup:manual":{manual:"retain"},
    ["mock:backup:"+randomUUID()]:"retain",
  };
  fs.writeFileSync(redisFile,JSON.stringify({...readDb(),...ignored,["mock:backup:"+randomUUID()]:{legacy:"v0"}}));
  const before=backups();
  assert.equal(before.length,2);
  const broken=run([],{ANSWER:"1",POSTFAIL:"1"},"BUILD\n");
  assert.equal(broken.status,1);
  assert.match(broken.stderr,/切换后校验未通过/);
  assert.deepEqual(backups(),[...before,latestBackup()]);
  assert.equal(fs.readdirSync(cache).length,1);
  const rebuilt=run([],{ANSWER:"1"},"BUILD\n");
  assert.equal(rebuilt.status,0,rebuilt.stdout+rebuilt.stderr);
  assert.match(rebuilt.stdout,/已清理 3 份/);
  assert.deepEqual(backups(),[latestBackup()]);
  assert.equal(fs.existsSync(cache),false);
  for (const [name,value] of Object.entries(ignored)) assert.deepEqual(readDb()[name],value);
  const keep=latestBackup();
  const restricted=run([],{ANSWER:"1",NOSCAN:"1"},"BUILD\n");
  assert.equal(restricted.status,0,restricted.stdout+restricted.stderr);
  assert.notEqual(latestBackup(),keep);
  assert.deepEqual(backups(),[latestBackup()]);
  assert.equal(fs.existsSync(cache),false);
  const restored=run(["--rollback"],{ANSWER:"1"},"ROLLBACK\n");
  assert.equal(restored.status,0,restored.stdout+restored.stderr);
  assert.deepEqual(backups(),[latestBackup()]);
  assert.ok(fs.existsSync(path.join(output,local.run,"report.json")));
});

test("内网向量缓存中断续建、损坏批次修补，地址、版本和字典变化时不能混用",async t=>{
  const dir=temp(t);
  const {localIndex}=require("../../tools/recommendation-eval/ipc-cache.cjs");
  const ipc=require("../../src/modules/patent-search/server/ipc/recommendation.ts");
  setEnv(t,{PATENT_EMBEDDING_MODEL:"internal",PATENT_EMBEDDING_BASE_URL:"http://company.invalid/v1",
    PATENT_EMBEDDING_VERSION:"internal-v1"});
  const catalog=Array.from({length:37},(_,i)=>({code:"B01D"+(i+1)+"/00",text:"IPC条目"+i}));
  let calls=0, missing;
  const args={dir,catalog,notify(){},confirmBuild:async count=>{missing=count;return true;},
    ipc:{...ipc,embed:async rows=>{
      if (++calls===2) throw Error("模拟中断");
      return rows.map(()=>[3,4]);
    }}};
  await assert.rejects(localIndex(args),/模拟中断/);
  assert.equal(missing,37);
  const second=await localIndex({...args,catalog:[...catalog].reverse()});
  assert.equal(missing,21);
  assert.equal(second.vectors.size,37);
  assert.equal(calls,4);
  const cached=await localIndex({...args,confirmBuild:undefined});
  assert.ok(Math.abs(cached.vectors.get(catalog[1].code).vector[0]-.6)<1e-5);
  const folder=path.join(dir,"ipc-cache");
  fs.writeFileSync(path.join(folder,fs.readdirSync(folder)[0]),"bad");
  assert.equal(await localIndex({...args,checkOnly:true}),undefined);
  assert.equal(calls,4);
  await localIndex(args);
  assert.equal(calls,5);
  const verify=()=>localIndex({...args,checkOnly:true});
  process.env.PATENT_EMBEDDING_BASE_URL="http://another.invalid";
  assert.equal(await verify(),undefined);
  process.env.PATENT_EMBEDDING_BASE_URL="http://company.invalid/v1/";
  process.env.PATENT_EMBEDDING_VERSION="internal-v2";
  assert.equal(await verify(),undefined);
  process.env.PATENT_EMBEDDING_VERSION="internal-v1";
  assert.ok(await verify());
  catalog[0].text="changed";
  assert.equal(await verify(),undefined);
  assert.equal(calls,5);
  const other=await localIndex(args);
  const foreign=path.join(folder,"keep.txt");
  fs.writeFileSync(foreign,"保留");
  other.clearCheckpoints();
  assert.equal(fs.readdirSync(folder).filter(name=>name.endsWith(".bin")).length,1);
  cached.clearCheckpoints();
  assert.deepEqual(fs.readdirSync(folder),["keep.txt"]);
  assert.equal(fs.readFileSync(foreign,"utf8"),"保留");
});

test("Windows 入口只含 ASCII，检查入口固定传递 --check",()=>{
  for(const name of ["tune-recommendations.cmd","check-recommendations.cmd","rebuild-ipc-vectors.cmd"]) {
    const script=fs.readFileSync(path.resolve(__dirname,"../..",name),"utf8");
    assert.doesNotMatch(script,/[^\x00-\x7F]/);
    if (name.startsWith("check")) assert.match(script,/call .*tune-recommendations\.cmd" --check/);
  }
});
