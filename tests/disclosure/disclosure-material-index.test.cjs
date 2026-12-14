require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  indexMaterial,
  partitionMaterial,
  decodeIndexedExtraction,
} = require("../../src/modules/disclosure/domain/material-index.ts");
const {
  withModelDeadline,
} = require("../../src/modules/disclosure/server/model-deadline.ts");
const source = (text) => ({ id: "file", label: "synthetic.docx", text });

test("编号覆盖原文全部字符，保留小数、负值、换行及 Unicode 字符", () => {
  const document = source(
    "\n温度为-10.5℃，电流0.1C。\n占空比30%；阀门关闭。" +
      "甲".repeat(590) +
      "🔋" +
      "乙".repeat(1200) +
      "\n  ",
  );
  const fragments = indexMaterial(document);
  assert.equal(fragments.map((item) => item.text).join(""), document.text);
  assert.ok(fragments.some((item) => item.text.includes("-10.5℃，电流0.1C")));
  for (const item of fragments) {
    assert.ok(!/[\uD800-\uDBFF]$/.test(item.text));
    assert.ok(!/^[\uDC00-\uDFFF]/.test(item.text));
  }
  const batches = partitionMaterial(document, fragments, 1200);
  assert.equal(batches.map((item) => item.source.text).join(""), document.text);
});
test("编号选择由程序复制，合并连续范围时保留全部参数和原始分隔", () => {
  const document = source(
    "读取电池温度。\n低于5℃时打开阀门；达到10℃时关闭阀门。\n",
  );
  const [batch] = partitionMaterial(document);
  const output = decodeIndexedExtraction(batch, {
    technicalSolutionRanges: [
      { from: 1, to: 1 },
      { from: 2, to: batch.fragments.length },
    ],
    chapterRanges: {},
  });
  assert.equal(output.technicalSolutionQuotes.length, 1);
  assert.equal(output.technicalSolutionQuotes[0].quote, document.text.trim());
});
test("未知编号、倒序、重叠和其他分段编号不能成为方案正文", () => {
  const document = source("一。二。三。四。");
  const batches = partitionMaterial(document, indexMaterial(document), 4);
  for (const ranges of [
    [{ from: 999, to: 999 }],
    [{ from: 2, to: 1 }],
    [
      { from: 1, to: 2 },
      { from: 2, to: 2 },
    ],
    [{ from: 3, to: 4 }],
  ]) {
    assert.deepEqual(
      decodeIndexedExtraction(batches[0], { technicalSolutionRanges: ranges })
        .technicalSolutionQuotes,
      [],
    );
  }
  assert.deepEqual(
    decodeIndexedExtraction(batches[0], {
      technicalSolutionQuotes: [
        { sourceId: "file", quote: "自行生成的技术内容" },
      ],
    }).technicalSolutionQuotes,
    [],
  );
});
test("分批按句段边界，普通万字材料不强制切成四次模型调用", () => {
  const document = source(
    "温度传感器采集电池温度，控制器根据采集到的温度信号与阈值进行比较，超过阈值时向电磁阀输出控制信号并启动循环水泵，通过管路调节冷却液流量以控制各电池模组的温度。".repeat(
      140,
    ),
  );
  assert.ok(document.text.length > 9000 && document.text.length < 12000);
  assert.equal(partitionMaterial(document).length, 1);
  assert.ok(
    partitionMaterial(source("甲。".repeat(1000))).every(
      (batch) => batch.fragments.length <= 400,
    ),
  );
  assert.equal(indexMaterial(source(" \n\t")).length, 0);
});
test("模型 Promise 不响应取消时仍按程序时限结束，不接受晚到结果", async () => {
  let signal;
  let complete;
  const started = performance.now();
  await assert.rejects(
    withModelDeadline(
      (value) => {
        signal = value;
        return new Promise((resolve) => {
          complete = resolve;
        });
      },
      new AbortController().signal,
      10,
    ),
    { name: "TimeoutError" },
  );
  assert.equal(signal.aborted, true);
  assert.ok(performance.now() - started < 2000);
  complete("晚到的正文");
  await new Promise((resolve) => setImmediate(resolve));
});
test("整体预算取消能打断单次调用，成功和普通异常保持原样", async () => {
  const controller = new AbortController();
  const pending = withModelDeadline(
    () => new Promise(() => {}),
    controller.signal,
    10000,
  );
  controller.abort();
  await assert.rejects(pending, { name: "TimeoutError" });
  assert.equal(
    await withModelDeadline(
      async () => "完成",
      new AbortController().signal,
      100,
    ),
    "完成",
  );
  await assert.rejects(
    withModelDeadline(
      async () => {
        throw new Error("普通错误");
      },
      new AbortController().signal,
      100,
    ),
    /普通错误/,
  );
});
