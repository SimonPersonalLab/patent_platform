const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
function action(name,extra={}){
 const source=ts.createSourceFile('workspace.tsx',fs.readFileSync('src/modules/report/components/report-workspace.tsx','utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const declarations = new Map();
 function walk(node) {
   if (ts.isVariableDeclaration(node)) declarations.set(node.name.getText(source), node.initializer?.getText(source));
   ts.forEachChild(node, walk);
 }
 walk(source);
 const expression = declarations.get(name);
 assert.ok(expression);
 const busy=[],reported=[],finished=[],parsed=[],stages=[];let calls=0,refreshes=0;
 const context={activeConversationId:"conversation",analysis:{id:"review",pendingApproval:{kind:"evaluation-input"}},inputMode:'text',disclosureText:'温度传感器连接控制器，控制器根据测量温度调节水泵。',file:null,report:{id:'report'},FormData,Error,
  disclosureButtonRef:{current:null},operation:{begin:()=>({id:'op'}),finish:op=>finished.push(op),request:async()=>({ok:true,json:async()=>++calls===1?{strategy:{},disclosure:{technicalSolution:"提取后的技术方案"}}:{report:{id:'new-report'},conversation:{id:'conversation'}}})},
  setSolutionEdit(){},setParsedSource:value=>parsed.push(value),setFormulaStage:value=>stages.push(value),
  setBusy:value=>busy.push(value),setError:message=>assert.equal(message, ""),setReport:value=>reported.push(value),setActiveConversationId:()=>{},isOperationAbort:()=>false,
  loadConversations:()=>{refreshes++;return new Promise(()=>{});},...extra};
 const helpers = name === "createReport" ? ["formulaSource", "requestFormulaSource"]
   .map(key => "const " + key + " = " + declarations.get(key) + ";").join("\n") : "";
 vm.runInNewContext(ts.transpileModule(helpers+'globalThis.action='+expression,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
 return {...context,busy,reported,finished,parsed,stages,refreshes:()=>refreshes};
}
test('报告准备成功后历史查询挂起也立即结束转圈并保留新报告',async()=>{
 const h=action('createReport');await h.action();assert.deepEqual(h.busy,[true,false]);assert.equal(h.reported[0].id,'new-report');assert.equal(h.finished.length,1);assert.equal(h.refreshes(),1);
 assert.equal(h.parsed[0].solution, "提取后的技术方案");
 assert.equal(h.parsed[0].source, h.disclosureText);
 assert.deepEqual(h.stages, ["prepare", "save", null]);
});
test('提取或保存失败后关闭生成进度并保留编辑内容', async () => {
 for (const failAt of [1,2]) {
  let calls=0;
  const errors=[];
  const h=action("createReport", {setError:message=>errors.push(message),operation:{
   begin:()=>({}),finish(){},request:async()=>({ok:++calls!==failAt,json:async()=>({error:"处理失败"})}),
  }});
  await h.action();
  assert.deepEqual(h.stages, failAt===1?["prepare",null]:["prepare","save",null]);
  assert.deepEqual(h.busy,[true,false]);
  assert.equal(errors.at(-1),"处理失败");
  assert.deepEqual(h.parsed,[]);
  assert.deepEqual(h.reported,[]);
 }
});
test('报告继续流程不等待历史列表刷新',async()=>{
 const h=action('resume',{operation:{begin:()=>({id:'op'}),finish:()=>{},request:async()=>({ok:true,json:async()=>({report:{id:'ready-report'}})})}});
 await h.action('strategy','approve',{});assert.deepEqual(h.busy,[true,false]);assert.equal(h.reported[0].id,'ready-report');assert.equal(h.refreshes(),1);
});
test('提交评估时，先完成草稿请求再切换审批步骤',async()=>{
  const calls=[];
  const operation={begin:()=>({controller:new AbortController()}),finish(){},request:async()=>{
   calls.push('switch');return {ok:true,json:async()=>({report:{id:'next'}})};
  }};
  const h=action("resume",{operation,evaluation:{},evaluationDraftSave:{flush:async()=>{await Promise.resolve();calls.push('saved');}}});
  await h.action('evaluation-input','approve',{});
  assert.deepEqual(calls,['saved','switch']);
});
