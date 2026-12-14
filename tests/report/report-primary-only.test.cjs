require("../helpers/register.cjs");
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {prepareFeatureExtractionPlan}=require("../../src/modules/report/server/feature-search-plan.ts");
const {ReportFeatureSearchEditor}=require("../../src/modules/report/components/report-feature-search-editor.tsx");
const {renderToStaticMarkup}=require("react-dom/server");
const {createElement}=require("react");
const {primaryFeatureEnvelope}=require("../../src/modules/report/server/services/disclosure-feature-extraction/feature-envelope.ts");
const {primaryFeatureRepairEnvelope}=require("../../src/modules/report/server/services/disclosure-feature-extraction/feature-repair.ts");
const blocks=[{id:"S1",text:"温度传感器采集电池温度。温度超过35℃时控制器启动水泵，流量为2至5升/分。",locator:"技术方案1"},{id:"S2",text:"控制器接收电池模组的电压，按电压差调节对应均衡支路电流。",locator:"技术方案2"}];
const material={inventionName:"电池管理",technicalField:"电池",technicalProblem:"",beneficialEffects:"",backgroundTechnology:"",technicalSolution:blocks.map(b=>b.text).join("\n"),protectionPoints:"",sourceBlocks:blocks,ipcSuggestions:[],searchKeywords:[],keyTechnicalFeatures:[],sourceTextLength:150};
const units={units:[{text:"电池温度采集与水泵反馈控制机制",references:["E1","E2"]},{text:"基于模组电压差的支路电流均衡机制",references:["E3"]}]};
const roots={features:[{text:"电池温度反馈冷却控制",hierarchyLevel:"L1",unitIds:["U1"],references:["E1"]},{text:"电池模组电压反馈均衡控制",hierarchyLevel:"L1",unitIds:["U2"]}]};

test("质量核验剔除不受原文支持的条目及其关联关系，保留其他特征", async () => {
  const { extractDisclosureFeatures } = require("../../src/modules/report/server/services/disclosure-feature-extraction/service.ts");
  const unsupported = { text: "根据湿度自动调节水泵流量", unitIds: ["U1"] };
  const result = await extractDisclosureFeatures(material, async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) return schema.parse(units);
    return schema.parse({ features: [roots.features[0], unsupported, roots.features[1]],
      relations: [{ from: 1, to: 2, description: "水泵控制", references: ["E2"] }] });
  }, async (prompt, schema) => {
    assert.match(prompt, /excludedFeatureIndices/);
    const candidates = JSON.parse(prompt.split("候选及结构：")[1].split("\n技术单元：")[0]);
    return schema.parse({ updates: [], additions: [], removals: [], addedRelations: [],
      excludedFeatureIndices: [candidates.features.findIndex(feature => feature.text === unsupported.text) + 1] });
  });
  assert.deepEqual(result.features.map(feature => feature.text), roots.features.map(feature => feature.text));
  assert.deepEqual(result.targetStructure.relations, []);
  assert.deepEqual(result.targetStructure.technicalUnitReview.units.map(unit => unit.featureIds), [["F1"], ["F2"]]);
  assert.deepEqual(result.warnings, []);
});

test("历史技术特征核验提示从展示中过滤，关键词失败提示仍可处理", () => {
  const { featureWarnings } = require("../../src/modules/report/domain/feature-warnings.ts");
  const keywordWarning = "F1：关键词提取失败，请重试。";
  assert.deepEqual(featureWarnings([
    "技术特征质量核验未完成，已保留提取结果，请核对特征范围。",
    "第12项：一级特征仍在逐项复述位置、装配或实现过程，请概括技术对象及技术任务。",
    "技术特征待核对：需要核验方案归属",
    keywordWarning,
  ]), [keywordWarning]);
});

test("核验服务失败且唯一候选是实现过程复述时，不返回待核对草稿", async () => {
  const { extractDisclosureFeatures } = require("../../src/modules/report/server/services/disclosure-feature-extraction/service.ts");
  const text = "光源与出光面上下错位布置，光源向下出光并在导光件内形成倾斜导光路径，经折射均化后从出光面射出形成均匀光效。";
  await assert.rejects(extractDisclosureFeatures({ ...material, technicalSolution: text, sourceBlocks: [{ id: "S1", text }] },
    async (prompt, schema) => schema.parse(prompt.startsWith("第一阶段：")
      ? { units: [{ text, references: ["E1"] }] }
      : { features: [{ text, unitIds: ["U1"] }] }),
    async () => { throw new Error("模拟核验暂不可用"); }),
  /未提取到符合要求的技术特征/);
});

test("提取和核验接收同一技术描述标准，核验补全关键限定后可以超过100字", async () => {
  const { extractDisclosureFeatures } = require("../../src/modules/report/server/services/disclosure-feature-extraction/service.ts");
  const description = "充电控制器在电芯最高温度超过45℃且负极过电压达到保护阈值时，从电池管理系统发布的最大许可电流、按当前荷电状态和电芯温度查询预存映射表得到的许可电流、以及根据目标负极过电压与实测值的偏差通过PI控制得到的许可电流三者中取最小值作为最终充电许可电流。";
  assert.ok([...description].length > 100);
  const sourceBlocks = [{ id: "S1", text: description, locator: "技术方案" }];
  const checkPrompt = prompt => {
    for (const item of ["技术对象", "技术手段", "关键关系", "适用条件和参数", "直接输出"])
      assert.ok(prompt.includes(item));
    assert.match(prompt, /字数仅供表达审查参考/);
  };
  let reviewed = false;
  const result = await extractDisclosureFeatures({ ...material, sourceBlocks, technicalSolution: description },
    async (prompt, schema) => {
      checkPrompt(prompt);
      return schema.parse(prompt.startsWith("第一阶段：")
        ? { units: [{ text: description, references: ["E1"] }] }
        : { features: [{ text: "充电控制器按温度及负极过电压限制充电电流", unitIds: ["U1"] }] });
    },
    async (prompt, schema) => {
      checkPrompt(prompt);
      reviewed = true;
      return schema.parse({ updates: [{ featureIndex: 1, feature: { text: description, unitIds: ["U1"] } }],
        removals: [], additions: [], addedRelations: [] });
    });
  assert.equal(reviewed, true);
  assert.equal(result.features[0].text, description);
  assert.equal(result.targetStructure.features[0].citations[0].quote, description);
  assert.equal(result.qualityReviewCompleted, true);
});

test("核验合并同一冷却机制的两种描述，保留两组依据及独立的均衡机制", async () => {
  const { extractDisclosureFeatures } = require("../../src/modules/report/server/services/disclosure-feature-extraction/service.ts");
  const repeated = "按电池温度反馈控制水泵冷却";
  const result = await extractDisclosureFeatures(material, async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) return schema.parse({ units: [
      { text: units.units[0].text, references: ["E1"] }, { text: repeated, references: ["E2"] }, units.units[1],
    ] });
    return schema.parse({ features: [
      roots.features[0], { text: repeated, hierarchyLevel: "L1", unitIds: ["U2"] },
      { ...roots.features[1], unitIds: ["U3"] },
    ] });
  }, async (prompt, schema) => {
    assert.match(prompt, /同一对象的同一技术机制/);
    return schema.parse({ updates: [{ featureIndex: 1, feature: { text: repeated, unitIds: ["U1", "U2"] } }],
      removals: [2], additions: [], addedRelations: [] });
  });
  assert.deepEqual(result.features.map(feature => feature.text), [repeated, roots.features[1].text]);
  assert.equal(result.targetStructure.features[0].citations.map(item => item.quote).join(""), blocks[0].text);
});

test("核验归并基础和优选膜厚，保留两个范围及出处", async () => {
  const { extractDisclosureFeatures } = require("../../src/modules/report/server/services/disclosure-feature-extraction/service.ts");
  const texts = ["绝缘膜的厚度为0.1～1mm。", "根据权利要求7，绝缘膜的厚度为0.3～1mm。"];
  const sourceBlocks = texts.map((text, i) => ({ id: `S${i + 1}`, text, locator: `权利要求${i + 7}` }));
  const parameters = ["0.1～1", "0.3～1"].map(value => ({ name: "绝缘膜厚度", value, unit: "mm" }));
  const result = await extractDisclosureFeatures({ ...material, sourceBlocks, technicalSolution: texts.join("\n") }, async (prompt, schema) =>
    schema.parse(prompt.startsWith("第一阶段：")
      ? { units: texts.map((text, i) => ({ text, references: [`E${i + 1}`] })) }
      : { features: texts.map((text, i) => ({ text, unitIds: [`U${i + 1}`], parameters: [parameters[i]] })) }),
  async (prompt, schema) => {
    assert.match(prompt, /基础参数范围及从属权利要求/);
    return schema.parse({ updates: [{ featureIndex: 1, feature: { text: "限定电芯表面绝缘膜的厚度", unitIds: ["U1", "U2"], parameters } }],
      removals: [2], additions: [], addedRelations: [] });
  });
  assert.equal(result.features.length, 1);
  assert.deepEqual(result.targetStructure.features[0].parameters, parameters);
  assert.deepEqual(result.targetStructure.features[0].citations.map(item => item.sourceId), ["S1", "S2"]);
});

test("核验拆分可独立检索的人脸预处理与虹膜匹配，并保留各自证据", async () => {
  const { extractDisclosureFeatures } = require("../../src/modules/report/server/services/disclosure-feature-extraction/service.ts");
  const texts = ["对人脸图像进行归一化和角度校正。", "按汉明距离匹配虹膜特征。"];
  const sourceBlocks = texts.map((text, i) => ({ id: `S${i + 1}`, text, locator: `段落${i + 1}` }));
  const features = texts.map((text, i) => ({ text, unitIds: [`U${i + 1}`] }));
  const result = await extractDisclosureFeatures({ ...material, sourceBlocks, technicalSolution: texts.join("\n") }, async (prompt, schema) =>
    schema.parse(prompt.startsWith("第一阶段：")
      ? { units: texts.map((text, i) => ({ text, references: [`E${i + 1}`] })) }
      : { features: [{ text: texts.join(""), unitIds: ["U1", "U2"] }] }),
  async (prompt, schema) => {
    assert.match(prompt, /虹膜分割和虹膜匹配应分别描述|虹膜分割和虹膜匹配，应分别描述/);
    return schema.parse({ updates: [{ featureIndex: 1, feature: features[0] }], additions: [features[1]], removals: [], addedRelations: [] });
  });
  assert.deepEqual(result.features.map(feature => feature.text), texts);
  assert.ok(result.targetStructure.features.every(feature => feature.citations.length > 0));
});

test("独立核验筛除纯引用并保留有效特征及原文", async () => {
  const { extractDisclosureFeatures } = require("../../src/modules/report/server/services/disclosure-feature-extraction/service.ts");
  const quote = "一种机械臂，采用如权利要求1至7任一项所述的机械臂关节。";
  const input = { ...material, sourceBlocks: [...blocks, { id: "S3", text: quote, locator: "权利要求8" }] };
  const reference = { sourceId: "S3", quote };
  const text = "机械臂采用上述机械臂关节";
  let calls = 0;
  const result = await extractDisclosureFeatures(input, async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) return schema.parse({ units: [...units.units, { text, references: [reference] }] });
    return schema.parse({ features: [...roots.features, { text, hierarchyLevel: "L1", unitIds: ["U3"], references: [reference] }] });
  }, async (prompt, schema) => {
    calls++;
    assert.ok(prompt.includes(quote));
    const candidates = JSON.parse(prompt.split("候选及结构：")[1].split("\n技术单元：")[0]);
    return schema.parse({ updates: [], additions: [], removals: [candidates.features.findIndex(feature => feature.text === text) + 1],
      addedRelations: [], contextUnits: [{ unitId: "U3", reason: "仅引用前项权利要求" }] });
  });
  assert.equal(calls, 1);
  assert.deepEqual(result.features.map(feature => feature.text), roots.features.map(feature => feature.text));
  assert.ok(result.targetStructure.sourceBlocks.some(block => block.text === quote));
});

test("仅生成一级，映射技术单元后完整回填条件参数和原文，两次调用完成",async()=>{
  let calls=0;
  const plan=await prepareFeatureExtractionPlan(material,async(prompt,schema)=>{
    calls++;
    if(prompt.startsWith("第一阶段："))return schema.parse(units);
    assert.match(prompt,/只归纳一级技术特征L1/);
    assert.doesNotMatch(prompt,/【二级特征L2/);
    return schema.parse(roots);
  });
  assert.equal(calls,2);
  assert.equal(plan.features.length,2);
  assert.ok(plan.targetStructure.features.every(f=>f.hierarchyLevel==="L1"&&!f.parentFeatureId));
  assert.equal(plan.targetStructure.features[0].citations.map(c=>c.quote).join(""),blocks[0].text);
  assert.ok(plan.targetStructure.technicalUnitReview.units.every(u=>u.featureIds.length===1));
  assert.deepEqual(plan.targetStructure.technicalUnitReview.issues,[]);
  const html=renderToStaticMarkup(createElement(ReportFeatureSearchEditor,{plan,onChange:()=>{},stage:"features"}));
  assert.doesNotMatch(html,/关联技术单元|电池温度采集与水泵反馈控制机制/);
  assert.match(html,/35℃/);
  assert.doesNotMatch(html,/二级实现/);
  for (const unit of plan.targetStructure.technicalUnitReview.units) {
    unit.text = plan.features.find(feature => feature.id === unit.featureIds[0]).text + "。";
  }
  const deduplicated = renderToStaticMarkup(createElement(ReportFeatureSearchEditor,{plan,onChange:()=>{},stage:"features"}));
  assert.doesNotMatch(deduplicated,/关联技术单元（/);
  assert.equal(deduplicated.match(/35℃/g)?.length, 1);
});

test("一个一级任务可关联多个具体单元，不构建二级也不触发局部修复",async()=>{
  const inventory={units:[{text:"温度传感采集",references:["E1"]},{text:"温度条件下的水泵控制机制",references:["E2"]}]};
  let calls=0;
  const plan=await prepareFeatureExtractionPlan(material,async(prompt,schema)=>{
    calls++;
    assert.ok(calls<=2);
    return schema.parse(prompt.startsWith("第一阶段：")?inventory:{features:[{text:"电池温度反馈冷却控制",unitIds:["U1","U2"]}]});
  });
  assert.equal(calls,2);
  assert.equal(plan.features.length,1);
  assert.equal(plan.targetStructure.features[0].citations.length,2);
  assert.ok(plan.targetStructure.technicalUnitReview.units.every(u=>u.featureIds[0]==="F1"));
});

test("模型错误返回二级时只重试格式一次，不将二级静默升级成一级",async()=>{
  let calls=0;
  const plan=await prepareFeatureExtractionPlan(material,async(prompt,schema)=>{
    calls++;
    if(calls===1)return schema.parse(units);
    if(calls===2)return schema.parse({features:[{text:"错误子项",hierarchyLevel:"L2",parentIndex:1,unitIds:["U1"]}]});
    assert.match(prompt,/不得输出二级特征/);
    return schema.parse(roots);
  });
  assert.equal(calls,3);
  assert.ok(plan.targetStructure.features.every(f=>f.hierarchyLevel==="L1"));
  assert.ok(!plan.features.some(f=>f.text==="错误子项"));
});

test("提取和补丁契约都拒绝二级；局部修复失败仍保存待关联单元及原文",async()=>{
  assert.equal(primaryFeatureEnvelope.safeParse({features:[{text:"二级",hierarchyLevel:"L2"}]}).success,false);
  assert.equal(primaryFeatureRepairEnvelope.safeParse({updates:[],additions:[{text:"二级子项",hierarchyLevel:"L2"}],removals:[],addedRelations:[]}).success,false);
  let calls=0;
  const plan=await prepareFeatureExtractionPlan(material,async(prompt,schema)=>{
    calls++;
    if(calls===1)return schema.parse(units);
    if(calls===2)return schema.parse({features:[roots.features[0]]});
    return schema.parse({updates:[],additions:[{text:"二级补丁",hierarchyLevel:"L2",unitIds:["U2"]}],removals:[],addedRelations:[]});
  });
  assert.equal(calls,3);
  assert.equal(plan.features.length,1);
  const pending=plan.targetStructure.technicalUnitReview.units.find(u=>u.id==="U2");
  assert.equal(pending.featureIds.length,0);
  assert.equal(pending.references[0].quote,blocks[1].text);
  assert.ok(plan.structureReviewRequired);
});
