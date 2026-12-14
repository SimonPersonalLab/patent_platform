require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  splitPatentAnalysisInput,
} = require("../../src/modules/patents/domain/analysis-input.ts");

test("一个框中的公开号与特性解析要求分开传递", () => {
  assert.deepEqual(
    splitPatentAnalysisInput("CN224582269U，重点分析防水结构与材料选择"),
    {
      numbers: ["CN224582269U"],
      customFocus: "重点分析防水结构与材料选择",
    },
  );
  assert.deepEqual(
    splitPatentAnalysisInput(
      "公开号：cn224582269u、CN224582270U\n重点分析装配工艺",
    ),
    {
      numbers: ["CN224582269U", "CN224582270U"],
      customFocus: "重点分析装配工艺",
    },
  );
});
test("纯号码无额外要求，重复号码归一，关注方向中的尺寸仍保留", () => {
  assert.deepEqual(splitPatentAnalysisInput("CN224582269U, cn224582269u"), {
    numbers: ["CN224582269U"],
    customFocus: "",
  });
  assert.deepEqual(splitPatentAnalysisInput("CN224582269U\n分析20mm结构"), {
    numbers: ["CN224582269U"],
    customFocus: "分析20mm结构",
  });
  assert.equal(splitPatentAnalysisInput("重点分析结构").numbers.length, 0);
});
