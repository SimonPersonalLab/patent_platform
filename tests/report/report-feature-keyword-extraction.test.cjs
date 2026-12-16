require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  groundedKeywords, isKeywordCandidate, sourceKeywordCandidates,
} = require("../../src/modules/report/server/services/feature-query-preparation/keyword-policy.ts");
const {
  prepareFeatureExtractionPlan, generateFeatureSearchPlan,
} = require("../../src/modules/report/server/feature-search-plan.ts");

// 只替换模型和 IPC 服务，运行两个入口共用的提取、引文核验和检索计划生成。
async function featureInput(text, quotes = [text], additional = "") {
  const technicalSolution = [...quotes, additional].join("\n");
  const disclosure = {
    inventionName: "测试装置", technicalField: "", technicalSolution, protectionPoints: "",
    backgroundTechnology: "不能使用的背景材料", beneficialEffects: "", technicalProblem: "",
    keyTechnicalFeatures: [], searchKeywords: [], ipcSuggestions: [], sourceTextLength: technicalSolution.length,
  };
  const plan = await prepareFeatureExtractionPlan(disclosure, async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) return { units: [] };
    return schema.parse({ features: [{
      text, hierarchyLevel: "L1", references: quotes.map(quote => ({ sourceId: "PARSED-SOLUTION", quote })),
    }] });
  });
  return { disclosure, plan };
}

async function extract({ disclosure, plan }, propose) {
  const prompts = [];
  const result = await generateFeatureSearchPlan(disclosure, plan, async (prompt, schema) => {
    prompts.push(prompt);
    const entry = propose(prompt);
    return schema.parse({ features: [{ id: "F1", ...entry }] });
  }, async () => new Map());
  return { route: result.routes[0], prompts };
}

test("移动机器人定位中分别保留对象、独立部件、融合关系，排除整句和推断术语", async () => {
  const text = "移动机器人采用激光雷达和 IMU 进行融合定位。";
  const terms = ["移动机器人", "激光雷达", "IMU", "融合定位"];
  const { route, prompts } = await extract(await featureInput(text), () => ({
    keywords: [...terms, "移动机器人采用激光雷达", "激光雷达和IMU", "惯性测量单元", "扩展卡尔曼滤波"],
    expansions: [{ term: "惯性测量单元", sourceTerm: "IMU", relation: "NORMALIZED" }],
  }));
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /技术问题和作用对象[\s\S]*结构、部件[\s\S]*协同关系[\s\S]*区别点/);
  assert.deepEqual(route.keywords, terms);
  assert.equal(route.keywordStatus, "ready");
  assert.deepEqual(route.keywordCandidates, [{ term: "惯性测量单元", sourceTerm: "IMU", relation: "NORMALIZED" }]);
  assert.doesNotMatch(route.formula, /惯性测量单元|卡尔曼|采用|激光雷达和/);
  assert.deepEqual(sourceKeywordCandidates("一种基于激光雷达和IMU融合的移动机器人定位方法。"),
    ["激光雷达", "IMU", "移动机器人"]);
});

test("原文技术标识中的数字与测量值分开核验，缩写不能从单词内部截取", () => {
  const terms = ["3D点云", "5G通信模块", "IPv6", "YOLOv8", "ResNet50", "RS-485", "H.264", "LiFePO4", "USB 3.0"];
  const text = "SIMULATION 中采用 " + terms.join("、") + "。";
  assert.deepEqual(groundedKeywords(text, ["IMU", "NET", "YOLO", "5G", ...terms]), terms);
  assert.deepEqual(groundedKeywords("SIMULATION 与 GPS IMU 协同定位", ["IMU"]), ["IMU"]);
  assert.deepEqual(groundedKeywords("样品重 5g，采样频率 5GHz", ["5G"]), []);
  assert.deepEqual(groundedKeywords("采用 3D 点云和５Ｇ通信模块", ["3D点云", "5G通信模块"]),
    ["3D点云", "5G通信模块"]);
  for (const term of ["30秒", "5g", "5GHz", "2.4GHz", "25fps", "帧率1080P", "电压10V", "三十毫米", "3D点云30帧"])
    assert.equal(isKeywordCandidate(term), false, term);
});

test("排除通用流程和普通规格，保留明确控制条件与完整技术概念", () => {
  const terms = ["高斯过程", "注意力机制", "速度阈值", "超分辨率重建", "数据传输", "多传感器同步采集"];
  const all = [...terms, "摄像头分辨率", "视频帧率", "数据采集", "数据处理", "触发逻辑", "控制模块"];
  assert.deepEqual(groundedKeywords(all.join("、"), all), terms);
  assert.deepEqual(groundedKeywords("激光雷达信号处理", ["激光雷达"], ["激光", "雷达信号处理"]), []);
});

test("自动归纳的特征不得引用别处出现的术语，修改后的特征以用户输入为准", async () => {
  const input = await featureInput("液冷板与温度传感器连接。", ["电池包设有液冷板。"], "温度传感器设置于测试台。");
  const propose = () => ({
    keywords: ["液冷板", "温度传感器"],
    expansions: [{ sourceTerm: "温度传感器", term: "测温器", relation: "SYNONYM" }],
  });
  const { route, prompts } = await extract(input, propose);
  assert.deepEqual(route.keywords, ["液冷板"]);
  assert.deepEqual(route.keywordCandidates, []);
  assert.doesNotMatch(prompts[0], /测试台|不能使用的背景材料/);
  const row = input.plan.targetStructure.features[0];
  row.reviewStatus = "MODIFIED";
  row.text = input.plan.features[0].text = "微通道冷板通过循环泵接入冷却回路。";
  const modified = await extract(input, () => ({ keywords: ["微通道冷板", "循环泵", "液冷板"] }));
  assert.deepEqual(modified.route.keywords, ["微通道冷板", "循环泵"]);
  assert.doesNotMatch(modified.prompts[0], /电池包设有液冷板/);
});

test("概述省略的具体算法只能从本条引文中回查并由用户确认", async () => {
  const input = await featureInput("异构网络提取图像和时序特征。", ["CNN提取图像特征。", "RNN提取时序特征。"], "其他步骤采用LSTM。");
  const { route, prompts } = await extract(input, () => ({ keywords: ["CNN", "RNN", "LSTM", "异构网络"] }));
  assert.equal(prompts.length, 1);
  assert.deepEqual(route.keywords, ["CNN", "RNN"]);
  assert.equal(route.keywordStatus, "needs_confirmation");
  assert.doesNotMatch(prompts[0], /LSTM/);
});

test("归纳时写错的并用与替代关系按本条原文纠正，人工修改仍按当前文字分组", async () => {
  const terms = ["激光雷达", "惯性测量单元"];
  const input = await featureInput("激光雷达或惯性测量单元参与定位。", ["移动机器人使用激光雷达和惯性测量单元进行融合定位。"]);
  const proposeOr = () => ({ keywords: terms, keywordGroups: [{ keywords: terms, operator: "OR" }] });
  const { route } = await extract(input, proposeOr);
  assert.deepEqual(route.keywordGroups, terms.map(term => ({ keywords: [term], operator: "AND" })));
  input.plan.targetStructure.features[0].reviewStatus = "MODIFIED";
  const modified = await extract(input, () => ({ keywords: terms }));
  assert.deepEqual(modified.route.keywordGroups, [{ keywords: terms, operator: "OR" }]);

  const alternative = await featureInput("激光雷达和惯性测量单元参与定位。", ["激光雷达或者惯性测量单元参与定位。"]);
  const result = await extract(alternative, () => ({ keywords: terms }));
  assert.deepEqual(result.route.keywordGroups, [{ keywords: terms, operator: "OR" }]);
});

test("无依据的模型词重试后仍不能通过自动候选混入检索条件", async () => {
  const input = await featureInput("控制器采用激光雷达。", ["控制器连接测量设备。"]);
  const { route, prompts } = await extract(input, () => ({ keywords: ["激光雷达", "激光扫描仪"] }));
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /区别点/);
  assert.equal(route.keywordStatus, "needs_confirmation");
  assert.ok(!route.keywords.includes("激光雷达"));
  assert.doesNotMatch(route.formula, /激光扫描仪|激光雷达/);
});
