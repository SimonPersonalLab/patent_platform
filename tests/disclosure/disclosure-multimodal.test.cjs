require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { PDFDocument } = require("pdf-lib");
const { extractMultimodalDisclosure, canReuseNativeText } = require("../../src/modules/disclosure/server/services/disclosure-parse/multimodal-parser.ts");
const { renderDisclosurePages } = require("../../src/modules/disclosure/server/services/disclosure-parse/page-renderer.ts");
const { parsedDisclosureSchema } = require("../../src/modules/disclosure/contracts/parsed.ts");

const input = { fileName: "交底书.pdf", buffer: Buffer.from("fixture") };
const fakePages = Array.from({ length: 5 }, (_, index) => ({ page: index + 1, mime: "image/jpeg", data: Buffer.from(`page${index + 1}`) }));
test('正文优先模式跳过纯文字页，单页视觉失败不中断其余页面且进度完整',async()=>{
 const nativeText='控制器依据传感器采集的温度调节水泵转速，冷却液流经液冷板后回到储液箱。'.repeat(5);
 const called=[],progress=[];
 const result=await extractMultimodalDisclosure({...input,skipTextOnly:true,allowPartial:true},{
  render:async()=>[{...fakePages[0],textOnly:true,nativeText},{...fakePages[1],textOnly:false,nativeText},{...fakePages[2],textOnly:false}],
  recognize:async page=>{called.push(page.page);if(page.page===2)throw new Error('request timeout');return {blocks:[{kind:'text',text:'扫描页识别正文'}],unreadable:false,nativeTextUsable:false};},
  onProgress:async(completed,total)=>{progress.push([completed,total]);},
 });
 assert.deepEqual(called.sort(),[2,3]);
 assert.match(result.text,/扫描页识别正文/);
 assert.equal(result.sourceBlocks.filter(b=>b.origin==='native_text').length,2);
 assert.match(result.warnings[0],/第 2 页/);
 assert.deepEqual(progress.at(-1),[3,3]);
});

test("视觉排队不消耗单次响应预算，仍受文档整体截止时间约束", async () => {
  const { withVisionCapacity } = require("../../src/infrastructure/ai/model-concurrency.ts");
  const { withPreparationBudget, preparationSignal, preparationCall } = require("../../src/modules/patent-search/server/preparation-budget.ts");
  const previous = process.env.AI_VISION_MAX_CONCURRENT;
  process.env.AI_VISION_MAX_CONCURRENT = "1";
  try {
    let release;
    const occupied = withVisionCapacity(new AbortController().signal, () => new Promise(resolve => { release = resolve; }));
    await new Promise(resolve => setImmediate(resolve));
    const waiting = withPreparationBudget(() => withVisionCapacity(preparationSignal(), () => preparationCall(async () => "识别成功", 30)), 2000);
    await new Promise(resolve => setTimeout(resolve, 80));
    release();
    await occupied;
    assert.equal(await waiting, "识别成功");
    const blocked = withVisionCapacity(new AbortController().signal, () => new Promise(resolve => { release = resolve; }));
    await new Promise(resolve => setImmediate(resolve));
    let called = false;
    const expired = withPreparationBudget(() => withVisionCapacity(preparationSignal(), async () => { called = true; }), 30);
    const rejected = assert.rejects(expired, /timeout|aborted/i);
    await new Promise(resolve => setTimeout(resolve, 60));
    release();
    await blocked;
    await rejected;
    assert.equal(called, false);
  } finally {
    if (previous === undefined) delete process.env.AI_VISION_MAX_CONCURRENT;
    else process.env.AI_VISION_MAX_CONCURRENT = previous;
  }
});

test("并发识别保持页序，表格保留行列，附图描述明确区分逐字原文", async () => {
  let active = 0, peak = 0;
  const result = await extractMultimodalDisclosure(input, {
    render: async () => fakePages,
    recognize: async page => {
      active++; peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 8 - page.page));
      active--;
      return { blocks: [{ kind: "text", text: `第${page.page}页正文` }, ...(page.page === 2 ? [{ kind: "table", text: "|传感器|采集内容|\n|---|---|\n|雷达|距离与轨迹|" }] : []), ...(page.page === 3 ? [{ kind: "figure", text: "开始→采集→分析；风险判断的否分支返回采集。" }] : [])], unreadable: page.page === 4 };
    },
  });
  assert.ok(peak <= 4);
  assert.equal(result.totalPages, 5);
  assert.deepEqual(result.sourceBlocks.filter(block => block.origin === "vision_transcription" && block.text.includes("正文")).map(block => block.page), [1, 2, 3, 4, 5]);
  assert.match(result.text, /\|雷达\|距离与轨迹\|/);
  const figure = result.sourceBlocks.find(block => block.origin === "vision_observation");
  assert.equal(figure.page, 3);
  assert.match(figure.text, /非原文逐字转录/);
  assert.match(figure.text, /否分支返回采集/);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /第 4 页/);
  const schema = parsedDisclosureSchema.shape.sourceBlocks;
  assert.equal(schema.parse(result.sourceBlocks).find(block => block.page === 3 && block.origin === "vision_observation").origin, "vision_observation");
});

test("单页失败返回页码，不返回伪完整的部分结果；无效模型结构被拒绝", async () => {
  await assert.rejects(extractMultimodalDisclosure(input, { render: async () => fakePages, recognize: async page => {
    if (page.page === 2) throw new Error("服务故障");
    return { blocks: [{ kind: "text", text: "页面文字" }], unreadable: false };
  } }), /第 2 页多模态解析失败/);
  await assert.rejects(extractMultimodalDisclosure(input, { render: async () => [fakePages[0]], recognize: async () => ({ blocks: [{ kind: "unknown", text: "无效" }], unreadable: false }) }), /第 1 页多模态解析失败/);
});

test("真实两页PDF渲染包含空文字层页面，超出上限拒绝而不截断", async () => {
  const document = await PDFDocument.create();
  document.addPage([500, 700]).drawText("Disclosure text page", { x: 40, y: 600 });
  document.addPage([500, 700]).drawRectangle({ x: 80, y: 200, width: 200, height: 100 });
  const buffer = Buffer.from(await document.save());
  const pages = await renderDisclosurePages("scanned.pdf", buffer);
  assert.deepEqual(pages.map(page => page.page), [1, 2]);
  assert.ok(pages.every(page => page.mime === "image/jpeg" && page.data.length > 100));
  assert.match(pages[0].nativeText, /Disclosure text page/);
  const previous = process.env.DISCLOSURE_VISION_MAX_PAGES;
  process.env.DISCLOSURE_VISION_MAX_PAGES = "1";
  try { await assert.rejects(renderDisclosurePages("large.pdf", buffer), /有 2 页.*上限为 1 页/); }
  finally { if (previous === undefined) delete process.env.DISCLOSURE_VISION_MAX_PAGES; else process.env.DISCLOSURE_VISION_MAX_PAGES = previous; }
});

test("复用完整文字层仍保留附图及表格，乱码文字层不参与复用", async () => {
  const nativeText = "技术方案：温度传感器连接控制器，控制器连接冷却阀门。".repeat(6);
  const page = { ...fakePages[0], nativeText };
  assert.equal(canReuseNativeText(page), true);
  assert.equal(canReuseNativeText({ ...page, nativeText: nativeText + "\uFFFD" }), false);
  const result = await extractMultimodalDisclosure(input, { render: async () => [page], recognize: async () => ({ nativeTextUsable: true, unreadable: false, blocks: [{ kind: "figure", text: "传感器→控制器→阀门" }, { kind: "table", text: "|对象|动作|\n|阀门|调节|" }] }) });
  assert.equal(result.sourceBlocks[0].origin, "native_text");
  assert.equal(result.sourceBlocks[0].text, nativeText);
  assert.match(result.text, /传感器→控制器→阀门/);
  assert.match(result.text, /\|阀门\|调节\|/);
});

test("纯文字页、矢量图和内嵌图片均交给多模态模型读取", async () => {
  const document = await PDFDocument.create();
  const image = await document.embedPng(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"));
  for (let index = 0; index < 3; index++) {
    const page = document.addPage([500, 700]);
    for (let line = 0; line < 5; line++) page.drawText("Technical disclosure text with readable native content.", { x: 20, y: 650 - line * 20, size: 10 });
    if (index === 1) page.drawRectangle({ x: 40, y: 200, width: 200, height: 80 });
    if (index === 2) page.drawImage(image, { x: 40, y: 200, width: 150, height: 80 });
  }
  const pages = await renderDisclosurePages("mixed.pdf", Buffer.from(await document.save()));
  assert.deepEqual(pages.map(page => page.textOnly), [true, false, false]);
  const called = [];
  const result = await extractMultimodalDisclosure(input, { render: async () => pages, recognize: async page => { called.push(page.page); return { blocks: [{ kind: "figure", text: `第${page.page}页图示` }], nativeTextUsable: true, unreadable: false }; } });
  assert.deepEqual(called.sort(), [1, 2, 3]);
  assert.ok(result.sourceBlocks.some(block => block.page === 1 && block.origin === "native_text"));
  assert.equal(result.sourceBlocks.filter(block => block.origin === "vision_observation").length, 3);
});

test("模型拒绝文字层且未转录时只对本页补做完整识别", async () => {
  const page = { ...fakePages[0], nativeText: "有效的原生文字内容。".repeat(10) };
  let calls = 0;
  const result = await extractMultimodalDisclosure(input, { render: async () => [page], recognize: async current => {
    calls++;
    if (current.nativeText) return { nativeTextUsable: false, unreadable: false, blocks: [] };
    return { nativeTextUsable: false, unreadable: false, blocks: [{ kind: "text", text: "模型补做的完整页面转录" }] };
  } });
  assert.equal(calls, 2);
  assert.equal(result.sourceBlocks[0].origin, "native_text");
  assert.equal(result.sourceBlocks[0].text, page.nativeText);
  assert.ok(result.sourceBlocks.some(block=>block.text==='模型补做的完整页面转录'));
});

test('模型将文字层标为不可用且只返回图形时，不能丢失背景及完整正文',async()=>{
 const nativeText='背景技术\n[0002] 现有系统在环境光变化时识别不稳定，需要提高适应能力。\n发明内容\n[0003] 控制器接收传感器采集的温度和图像，根据设定条件调整识别通道。'.repeat(3);
 const result=await extractMultimodalDisclosure(input,{render:async()=>[{...fakePages[0],nativeText}],recognize:async()=>({nativeTextUsable:false,unreadable:false,blocks:[{kind:'figure',text:'传感器→控制器'}]})});
 assert.equal(result.sourceBlocks[0].text,nativeText);
 assert.match(result.text,/背景技术/);
 assert.match(result.text,/传感器→控制器/);
});

test("页眉页脚装饰横线和正文线条不再影响逐页视觉识别覆盖范围", async () => {
  const { textOnlyPages } = require("../../src/modules/disclosure/server/services/disclosure-parse/text-only-pages.ts");
  const pdf = await PDFDocument.create();
  for (let index = 0; index < 6; index++) {
    const page = pdf.addPage([500, 700]);
    for (let line = 0; line < 5; line++) page.drawText("Readable patent technical disclosure body.", { x: 30, y: 570 - line * 20, size: 10 });
    page.drawLine({ start: { x: 30, y: 660 }, end: { x: 470, y: 660 }, thickness: 0.5 });
    if (index === 1) page.drawLine({ start: { x: 30, y: 40 }, end: { x: 470, y: 40 }, thickness: 0.5 });
    if (index === 2) page.drawLine({ start: { x: 30, y: 350 }, end: { x: 470, y: 350 }, thickness: 0.5 });
    if (index === 3) page.drawRectangle({ x: 40, y: 300, width: 200, height: 80 });
    if (index === 4) page.drawLine({ start: { x: 30, y: 645 }, end: { x: 470, y: 645 }, thickness: 0.5 });
    if (index === 5) page.drawLine({ start: { x: 250, y: 300 }, end: { x: 250, y: 450 }, thickness: 0.5 });
  }
  const buffer = Buffer.from(await pdf.save());
  assert.deepEqual([...await textOnlyPages(buffer, [1, 2, 3, 4, 5, 6])], [1, 2]);
  const pages = await renderDisclosurePages("margin.pdf", buffer);
  const called = [];
  await extractMultimodalDisclosure(input, { render: async () => pages, recognize: async page => {
    called.push(page.page);
    return { blocks: [{ kind: "figure", text: "正文图形" }], nativeTextUsable: true, unreadable: false };
  } });
  assert.deepEqual(called.sort(), [1, 2, 3, 4, 5, 6]);
});

test("单页失败后重试复用成功页面，缓存按用户隔离", async () => {
  const scope = crypto.randomUUID();
  const calls = new Map();
  let fail = true;
  const dependencies = { render: async () => fakePages.slice(0, 3), recognize: async page => {
    calls.set(page.page, (calls.get(page.page) || 0) + 1);
    if (fail && page.page === 2) throw new Error("第二页失败");
    return { unreadable: false, blocks: [{ kind: "text", text: `第${page.page}页原文` }] };
  } };
  await assert.rejects(extractMultimodalDisclosure({ ...input, cacheScope: scope }, dependencies), /第 2 页/);
  fail = false;
  const result = await extractMultimodalDisclosure({ ...input, cacheScope: scope }, dependencies);
  assert.equal(result.totalPages, 3);
  assert.equal(calls.get(1), 1); assert.equal(calls.get(2), 2); assert.equal(calls.get(3), 1);
  await extractMultimodalDisclosure({ ...input, cacheScope: scope + "-other-user" }, dependencies);
  assert.equal(calls.get(1), 2); assert.equal(calls.get(2), 3); assert.equal(calls.get(3), 2);
});

test("报告多模态入口读取无文字层PDF，实际向独立图片模型发送页面图像", async () => {
  const { ChatOpenAI } = require("@langchain/openai");
  const { parseDisclosureFile } = require("../../src/modules/disclosure/server/services/disclosure-parse/service.ts");
  const document = await PDFDocument.create();
  document.addPage([500, 700]).drawRectangle({ x: 40, y: 100, width: 300, height: 150 });
  const values = { OPENAI_VISION_MODEL: "visual-test", OPENAI_VISION_URL: "https://vision.invalid/v1", OPENAI_VISION_API_KEY: "vision-test-key" };
  const old = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  const original = ChatOpenAI.prototype.invoke;
  let calls = 0;
  ChatOpenAI.prototype.invoke = async function (messages) {
    calls++;
    assert.equal(this.model, "visual-test");
    assert.equal(this.clientConfig.baseURL, "https://vision.invalid/v1");
    assert.equal(this.apiKey, "vision-test-key");
    const image = messages[1].content.find(block => block.type === "image_url");
    assert.match(image.image_url.url, /^data:image\/jpeg;base64,/);
    return { content: JSON.stringify({ blocks: [
      { kind: "text", text: "发明名称：电池温控装置\n技术领域：电池热管理领域。\n技术方案：控制器获取电池温度，并根据温度调节冷却支路中的阀门开度，以改善电池运行状态。该控制器与温度传感器连接，冷却支路连接液冷板。\n技术保护点：控制器依据电池温度调节对应冷却支路中的阀门开度。" },
      { kind: "figure", text: "图1：温度检测→控制器→阀门，箭头依次连接。" },
    ], unreadable: false, nativeTextUsable: false }), response_metadata: { finish_reason: "stop" } };
  };
  try {
    const result = await parseDisclosureFile({ fileName: "扫描交底书.pdf", buffer: Buffer.from(await document.save()), multimodal: true, purpose: "search", extractKeywords: false });
    assert.equal(calls, 1);
    assert.equal(result.parseMode, "multimodal");
    assert.equal(result.pageCount, 1);
    assert.match(result.technicalSolution, /冷却支路/);
    assert.match(result.sourceBlocks.find(block => block.origin === "vision_observation").text, /非原文逐字转录/);
    assert.ok(!result.parseWarnings.some(warning => /仅提取文本|先进行 OCR/.test(warning)));
  } finally {
    ChatOpenAI.prototype.invoke = original;
    for (const key of Object.keys(values)) { if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key]; }
  }
});
