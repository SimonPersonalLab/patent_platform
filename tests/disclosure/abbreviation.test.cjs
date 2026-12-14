require("../helpers/register.cjs");
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {isSourceAbbreviation,selectUnclearAbbreviations}=require("../../src/modules/disclosure/domain/abbreviation.ts");
test("自动提取排除常见缩写，保留原文中的专业缩写",()=>{
 for(const term of ["AI","APP","CNN","RNN","UI","USB","PDF"]) assert.equal(isSourceAbbreviation(term,`采用${term}处理`),false);
 for(const term of ["NTC","PTC","SOC"]) assert.equal(isSourceAbbreviation(term,`采用${term}处理`),true);
 assert.equal(isSourceAbbreviation("CNN","采用RCNN处理"),false);
});
test("已有中文标注的缩写不重复提取",()=>{
 for(const source of ["ABC（电池均衡控制）参与调节", "电池均衡控制（ABC）参与调节", "ABC：电池均衡控制", "ABC是指电池均衡控制"])
  assert.equal(isSourceAbbreviation("ABC",source),false);
 assert.equal(isSourceAbbreviation("ABC","ABC模块采集温度"),true);
});
test("模型只有在结合上下文仍存在疑点时才能选取术语，含义保持空白",()=>{
 const source="使用XYZ和ABC处理，其中ABC（电池均衡控制）用于采样。CNN提取图像特征。";
 const keywords=selectUnclearAbbreviations({keywords:[
  {term:"XYZ",needsExplanation:true,reason:"上下文未说明其具体含义"},
  {term:"ABC",needsExplanation:true,reason:"不应选择已说明词"},
  {term:"CNN",needsExplanation:true,reason:"不应选择通用词"},
  {term:"XYZ",needsExplanation:false,reason:"可理解"},
 ]},source);
 assert.deepEqual(keywords,[{term:"XYZ",explanation:""}]);
 assert.deepEqual(selectUnclearAbbreviations({keywords:[{term:"XYZ"}]},source),[]);
});
