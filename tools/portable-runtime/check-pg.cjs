const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {createRequire}=require('node:module'),{pathToFileURL}=require('node:url'),{randomUUID}=require('node:crypto');
async function check(app){
 app=path.resolve(app);
 const mapping=JSON.parse(fs.readFileSync(path.join(app,'portable-links.json'),'utf8'));
 const hook=require(path.join(app,'resolve-links.cjs')).installPortableResolution(app,mapping.aliases,mapping.optionalPackages);
 const names=[...new Set(mapping.aliases.filter(e=>/^\.next\/node_modules\/pg(?:-[a-f0-9]+)?$/.test(e.alias)).map(e=>e.alias.split('/').at(-1)))];
 if(!names.length)throw Error('未找到当前运行包的pg外置依赖映射，停止验证。');
 const folder=path.join(app,'.next/server/chunks');fs.mkdirSync(folder,{recursive:true});
 const probe=path.join(folder,'pg-validation-'+randomUUID()+'.mjs');
 try{
  const req=createRequire(path.join(folder,'pg-validation.cjs')),results=[];
  for(const name of names){
   const cjs=req(name);assert.equal(typeof cjs.Pool,'function',name+' CJS Pool');
   const pool=new cjs.Pool({host:'127.0.0.1',port:1,max:1});await pool.end();
  }
  fs.writeFileSync(probe,names.map((name,i)=>'import * as pg'+i+' from '+JSON.stringify(name)+';').join('\n')+'\nexport const drivers=['+names.map((_,i)=>'pg'+i).join(',')+'];');
  const imported=await import(pathToFileURL(probe).href);
  for(let i=0;i<names.length;i++){
   const driver=imported.drivers[i];assert.equal(typeof driver.Pool,'function',names[i]+' ESM Pool');
   const pool=new driver.Pool({host:'127.0.0.1',port:1,max:1});await pool.end();
   results.push({alias:names[i],cjsPool:true,esmPool:true,constructedAndClosed:true});
  }
  return {passed:true,drivers:results,databaseConnectionsOpened:0};
 }finally{if(fs.existsSync(probe))fs.unlinkSync(probe);hook.deregister();}
}
module.exports={check};
if(require.main===module)check(process.argv[2]).then(result=>console.log(JSON.stringify(result,null,2))).catch(error=>{console.error(error.message);process.exitCode=1;});
