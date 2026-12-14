require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { groundedKeywords, isKeywordCandidate, keywordFragmentExpansions, isKeywordExpansionCandidate } = require("../../src/modules/report/server/services/feature-query-preparation/keyword-policy.ts");

test("保留完整技术概念且不丢弃有明确依据的重叠术语", () => {
  assert.deepEqual(groundedKeywords("车底隐患预警输出与数据留存；动力电池包采用动力电池", ["车底隐患预警输出", "数据留存", "动力电池包", "动力电池"]), ["车底隐患预警输出", "数据留存", "动力电池包", "动力电池"]);
});

test("过滤过程描述，允许限定范围内的轨迹定语精炼并去重", () => {
  assert.equal(isKeywordCandidate("雷达加速后静止轨迹"), false);
  assert.deepEqual(groundedKeywords("雷达加速后静止轨迹与目标移动后停止轨迹", ["雷达加速后静止轨迹", "雷达轨迹", "目标移动后停止轨迹", "轨迹预测", "多普勒测速"]), ["雷达轨迹", "目标轨迹"]);
  assert.deepEqual(groundedKeywords("雷达信号经过处理，另一个模块生成轨迹", ["雷达轨迹"]), []);
  assert.deepEqual(groundedKeywords("毫米波雷达测量距离", ["雷达轨迹"]), []);
});

test("保留有技术含义的名词性动作，不误杀雷达轨迹识别和同步采集", () => {
  assert.equal(isKeywordCandidate("雷达轨迹识别"), true);
  assert.equal(isKeywordCandidate("多传感器同步采集"), true);
  assert.equal(isKeywordCandidate("摄像头拍摄车底画面"), false);
  assert.equal(isKeywordCandidate("目标移动后停止"), false);
});

test("长名称保持完整，只将有技术含义的冗余组成词移到待确认扩展", () => {
  const text = "哨兵模式下的感知设备启动控制、多传感器融合检测与永磁同步电机";
  const words = ["哨兵模式", "感知设备启动控制", "感知设备", "启动控制", "设备", "多传感器融合检测", "永磁同步电机"];
  assert.deepEqual(groundedKeywords(text, words), ["哨兵模式", "感知设备启动控制", "多传感器融合检测", "永磁同步电机"]);
  assert.deepEqual(keywordFragmentExpansions(text, words), [
    { term: "感知设备", sourceTerm: "感知设备启动控制", relation: "RELATED" },
    { term: "启动控制", sourceTerm: "感知设备启动控制", relation: "RELATED" },
  ]);
  assert.deepEqual(keywordFragmentExpansions("车底隐患预警输出", ["车底隐患预警输出", "车底", "隐患", "预警", "输出"]), []);
  assert.equal(isKeywordExpansionCandidate("车底隐患预警输出", "预警"), false);
  assert.equal(isKeywordCandidate("预警"), true, "不将上下文中的低价值组成词变为全局禁用词");
  assert.deepEqual(groundedKeywords("感知设备启动控制；感知设备通过总线连接", ["感知设备启动控制", "感知设备"]), ["感知设备启动控制", "感知设备"]);
  assert.equal(isKeywordCandidate("车辆根据传感器数据进行融合检测"), false);
});
