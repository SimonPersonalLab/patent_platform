require("../helpers/register.cjs");
const {test}=require("node:test"); const assert=require("node:assert/strict");
const {extractQuantities: extract,validateQuantityChecks: validate,unsupportedPercentages}=require("../../src/modules/disclosure/domain/quantity-evidence.ts");
function check(before,after,overrides={}) {
 const s=extract(before,"S"), c=extract(after,"C");
 return validate(c,s,c.map((q,i)=>({candidateId:q.id,sourceId:s[i]?.id||null,status:"supported",sameObject:true,sameConditions:true,sameMeaning:true,reason:"已核对原文",...overrides})));
}
test("相同对象条件下允许单位换算、中文数量及科学计数法",()=>{
 for(const [a,b] of [["延迟1000ms","延迟1s"],["距离1米","距离100厘米"],["功率1kW","功率1000W"],["温度0℃","温度273.15K"],["三个传感器","3个传感器"],["频率1kHz","频率1e3Hz"],["效率百分之三十","效率30%"]]) assert.deepEqual(check(a,b),[],`${a} -> ${b}`);
});
test("数字相同但对象或条件不同、实验语义不同不能通过",()=>{
 for(const flag of ["sameObject","sameConditions","sameMeaning"]) assert.ok(check("电池温度10℃","控制器温度10℃",{[flag]:false}).length>0);
 assert.ok(check("延迟1s","延迟1s",{status:"uncertain",reason:"工况不明确"}).length>0);
});
test("即使模型误判通过，单位量纲、正负号、阈值及区间端点仍有本地校验",()=>{
 for(const [a,b] of [["10mm","10s"],["-10℃","10℃"],["不低于10℃","大于10℃"],["约10米","10米"],["1-5米","100-600厘米"],["30%","30个百分点"],["10000000000个","10000000001个"]]) assert.ok(check(a,b).length>0,`${a} -> ${b}`);
 assert.deepEqual(check("1-5米","100-500厘米"),[]);
 assert.deepEqual(check("不低于10℃","≥10℃"),[]);
 assert.deepEqual(check("效率30%以上","效率至少30%"),[]);
 assert.deepEqual(check("速度3.6km/h","速度1m/s"),[]);
 assert.ok(check("加速度1g","质量1克").length>0);
 assert.ok(check("能量1kWh","功率1kW").length>0);
 assert.ok(check("速度1mm/s","长度1mm").length>0);
});
test("每个候选必须有唯一的可回查来源，缺失、重复或虚构编号不通过",()=>{
 const s=extract("温度10℃，延迟1s。","S"),c=extract("温度10℃，延迟1s。","C");
 assert.ok(validate(c,s,[]).length===2);
 const item={candidateId:"C1",sourceId:"S1",status:"supported",sameObject:true,sameConditions:true,sameMeaning:true,reason:"来源存在"};
 assert.ok(validate(c,s,[item,item]).length>0);
 assert.ok(validate(c,s,[{...item,sourceId:"S999"}]).length>0);
});
test("段落编号忽略，百分比来源比较不受中文及百分号排版影响且不接受子串",()=>{
 assert.equal(extract("[0002]说明\n1. 第一项\n2. 第二项","C").length,0);
 assert.deepEqual(unsupportedPercentages("效率30%","效率百分之三十"),[]);
 assert.deepEqual(unsupportedPercentages("效率30%","效率130%"),["30%"]);
});
test("部件、图和权利要求的标号不参与数值匹配，保留尺寸、数量和阈值", () => {
  const text = "2. 根据权利要求1所述的模具，外壳（３０５）与底板(1)连接，动模（4）开设出风孔（5）。参见图2。出风孔有5个，孔径为（4）mm，开模压力不低于5MPa，良品率为95%。";
  const quantities = extract(text, "C");
  assert.deepEqual(quantities.map(item => [item.value, item.dimension]), [
    [5, "literal:个"], [0.004, "length"], [5e6, "pressure"], [95, "percent"],
  ]);
  assert.equal(quantities.at(-2).relation, ">=");
  assert.deepEqual(extract("外壳（305）、底板（1）、动模（4）和出风孔（5）。", "S"), []);
  assert.ok(check("动模（4）。", "动模厚4mm。").length > 0);
  assert.ok(check("孔径为（4）mm。", "孔径为（4）cm。").length > 0);
  assert.deepEqual(extract("（4）mm。采集图像的直方图256。", "C").map(item => item.value), [0.004, 256]);
});
