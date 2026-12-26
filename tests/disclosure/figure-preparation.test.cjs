require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const sharp = require("sharp");
const {
  prepareFigure,
} = require("../../src/modules/disclosure/server/services/image-detection/prepare.ts");
const {
  figureInput,
  reusableFigure,
  invalidateChangedFigures,
} = require("../../src/modules/disclosure/server/services/image-detection/context.ts");
const { initialState } = require("../../src/modules/disclosure/contracts.ts");
const {
  figureTimeoutMs,
  disclosureActionTimeoutMs,
} = require("../../src/infrastructure/ai/runtime-config.ts");

test("附图送检保留原文件，白边与尺寸有界，支持更小的重试副本，损坏或空白提前拦截", async () => {
  const base = sharp({ create: { width: 3600, height: 2400, channels: 3, background: "white" } });
  const blank = await base.clone().png().toBuffer();
  const data = await base
    .composite([{ input: { create: { width: 2400, height: 900, channels: 3, background: "#dc3131" } } }])
    .png()
    .toBuffer();
  const original = Buffer.from(data);
  const prepared = await prepareFigure(data, "image/png");
  const first = sharp(Buffer.from((await prepared.encode(false)).split(",")[1], "base64"));
  const second = await sharp(
    Buffer.from((await prepared.encode(true)).split(",")[1], "base64"),
  ).metadata();
  const meta = await first.metadata();
  assert.ok(meta.width < 2304 && meta.width > 1280);
  assert.ok(second.width <= 1280);
  assert.ok(Math.abs(meta.width / meta.height - second.width / second.height) < 0.01);
  const rgb = await first.extract({ left: 300, top: 300, width: 1, height: 1 }).raw().toBuffer();
  assert.ok(rgb[0] > rgb[1] + 80);
  assert.deepEqual(data, original);
  await assert.rejects(prepareFigure(data.subarray(0, 100), "image/png"), /损坏/);
  await assert.rejects(prepareFigure(blank, "image/png"), /空白/);
  await assert.rejects(prepareFigure(data, "image/jpeg"), /格式/);
});

test("图号优先定位后文，修改无关片段或切换步骤复用，关联正文、图片和图注变化失效", () => {
  const state = initialState();
  const image = {
    id: crypto.randomUUID(),
    sourceFigureNumber: 2,
    caption: "泵结构",
    detection: "passed",
    review: { status: "passed" },
  };
  state.images.push(image);
  state.sections.technicalSolution =
    "图20 对比结构。" + "甲".repeat(20000) + "如图2所示，阀门与泵连接。";
  const { context, checkKey } = figureInput(state, image);
  assert.equal(context.truncated, true);
  assert.match(context.text, /阀门/);
  assert.doesNotMatch(context.text, /图20/);
  image.checkKey = checkKey;
  state.sections.technicalSolution = state.sections.technicalSolution.replace("对比", "参照");
  state.writingStep = 3;
  invalidateChangedFigures(state);
  assert.ok(reusableFigure(image, figureInput(state, image).checkKey));
  assert.equal(reusableFigure({ ...image, review: { status: "failed" } }, checkKey), false);
  assert.notEqual(figureInput(state, { ...image, id: crypto.randomUUID() }).checkKey, checkKey);
  assert.notEqual(figureInput(state, { ...image, caption: "阀门" }).checkKey, checkKey);
  state.sections.technicalSolution += "连接已调整。";
  invalidateChangedFigures(state);
  assert.equal(image.detection, "pending");
  assert.equal(image.review, undefined);
});

test("附图时限与普通文字操作分开，保留显式部署设置", (t) => {
  for (const key of [
    "AI_RUNTIME_PROFILE",
    "AI_VISION_TIMEOUT_MS",
    "AI_VISION_RETRY_TIMEOUT_MS",
    "AI_DISCLOSURE_TIMEOUT_MS",
  ]) {
    const previous = process.env[key];
    delete process.env[key];
    t.after(() => (previous === undefined ? delete process.env[key] : (process.env[key] = previous)));
  }
  assert.deepEqual(
    [
      figureTimeoutMs(),
      figureTimeoutMs(true),
      disclosureActionTimeoutMs("check-images"),
      disclosureActionTimeoutMs("revise"),
    ],
    [90000, 120000, 300000, 180000],
  );
  process.env.AI_VISION_TIMEOUT_MS = "115000";
  assert.equal(figureTimeoutMs(true), 115000);
});
