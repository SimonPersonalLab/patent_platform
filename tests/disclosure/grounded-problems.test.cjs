require("../helpers/register.cjs");
const {test}=require("node:test"); const assert=require("node:assert/strict");
const {groundedProblemText, readProblemFinding, visibleBackgroundProblems}=require("../../src/modules/disclosure/domain/grounded-problems.ts");
const source="控制器接收温度信号。当温度超过预设阈值时，启动冷却水泵。";
const issue={quote:"当温度超过预设阈值时，启动冷却水泵。",problem:"预设阈值未说明对应哪一个温度测量位置。",suggestion:"请说明温度信号的测量位置及阈值的确定依据。"};
test("每条问题先展示类别和具体问题，再展示修改建议和原文",()=>{
 const finding={...issue,type:"描述不清"};
 const text=groundedProblemText({issues:[finding,finding]},source);
 assert.match(text,/^1\. 描述不清：预设阈值.*如何修改：.*相关原文：/);
 assert.deepEqual(readProblemFinding(text),finding);
 assert.equal(text.split("\n").length,1);
});
test("历史检测结果沿用原问题、建议及引文，并显示可辨认的问题类型",()=>{
 const legacy="1. 相关原文：“续航短。”；具体问题：原文仅笼统描述续航短的现象。；修改方向：请说明实际受影响的技术环节。";
 assert.deepEqual(readProblemFinding(legacy),{
  type:"描述宽泛",problem:"原文仅笼统描述续航短的现象。",suggestion:"请说明实际受影响的技术环节。",quote:"续航短。",
 });
 assert.deepEqual(readProblemFinding("图3图文核验：图中的节点 T1 与正文的 T2 不一致。"),{
  type:"图文不匹配",problem:"图3 图中的节点 T1 与正文的 T2 不一致。",
 });
});
test("虚构或改写的引用及没有定位的空泛问题不能作为有效结果",()=>{
 assert.throws(()=>groundedProblemText({issues:[{...issue,quote:"控制器设定阈值为80℃。"}]},source),/无法定位/);
 assert.throws(()=>groundedProblemText({issues:[{...issue,quote:"",problem:"描述不清"}]},source));
 assert.throws(()=>groundedProblemText("方案不完整，请补充细节",source));
 assert.equal(groundedProblemText({issues:[]},source),"");
});
test("原文排版换行不产生虚假引用，检测展示保持每条一行",()=>{
 assert.equal(groundedProblemText({issues:[issue]},source.replace("预设阈值", "预设\n阈值")).split("\n").length,1);
});
test("重新打开时隐藏历史背景中的定量要求，保留需要辨认的实际局限",()=>{
 const scopeProblem="1. 描述宽泛：未说明现有做法中影响续航的技术环节。　如何修改：请补充实际受限制的部件或环节。　相关原文：“现有电动汽车续航短。”";
 const quantitativeProblem="2. 描述宽泛：未给出具体运行参数和量化依据。　如何修改：请补充循环泵台数、频率或功率和电耗数据。　相关原文：“浆液循环泵长期高功率运行，造成能耗增加。”";
 const actualContradiction="3. 描述不清：同一运行状态下分别描述为持续运行和间歇运行。　如何修改：请核实两处描述指的是否为同一工况。　相关原文：“浆液循环泵持续运行。”";
 assert.deepEqual(visibleBackgroundProblems([scopeProblem,quantitativeProblem,actualContradiction]),[scopeProblem,actualContradiction]);
 assert.deepEqual(visibleBackgroundProblems([quantitativeProblem]),[]);
});
