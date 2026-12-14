require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { initialState, stateSchema } = require("../../src/modules/disclosure/contracts.ts");
const { imageTextOffset, remapImageOffsets, moveImageOffset, inlineBodyWithoutDuplicateCaptions } = require("../../src/modules/disclosure/domain/inline-image-layout.ts");
const { prepareDisclosureFigures } = require("../../src/modules/disclosure/server/inline-figures.ts");
const { saveDisclosureWritingStep } = require("../../src/modules/disclosure/domain/writing-flow.ts");
const { reflowDisclosureProse } = require("../../src/modules/disclosure/domain/prose-layout.ts");
const image = () => ({ id: crypto.randomUUID(), name: "图.png", caption: "系统组成", detection: "pending", reason: "待检测" });
test("导入图题匹配原文位置，无图题时放在末尾", () => {
 const item=image(); const text="正文。\n图1:系统组成\n后文。";
 assert.equal(imageTextOffset(item,0,text),text.indexOf("\n后文"));
 assert.equal(imageTextOffset(item,0,"没有图题"),4);
});
test("图题重名或图号不一致时不猜测位置，未定位的图片随正文延长留在末尾", () => {
 const item=image();
 const text="图2 系统组成\n正文。";
 assert.equal(imageTextOffset(item,0,text),text.length);
 const ambiguous="图1 系统组成\n正文。\n图1：系统组成\n后文。";
 assert.equal(imageTextOffset(item,0,ambiguous),ambiguous.length);
 const [unplaced]=remapImageOffsets([item],"前文","前文新增段落");
 assert.equal(unplaced.textOffset,undefined);
 assert.equal(imageTextOffset(unplaced,0,"前文新增段落"),"前文新增段落".length);
});
test("独立图题去重后重算图片位置，保留正文引用、未匹配图题及原始数据",()=>{
 const text="如图1所示，执行以下步骤。\r\n图 1:系统组成\r\n后文。\n图2 其他图片\n";
 const item={...image(),textOffset:text.indexOf("后文")};
 const prepared=inlineBodyWithoutDuplicateCaptions(text,[item]);
 assert.equal(prepared.text,"如图1所示，执行以下步骤。\r\n后文。\n图2 其他图片\n");
 assert.equal(prepared.images[0].textOffset,prepared.text.indexOf("后文"));
 assert.equal(item.textOffset,text.indexOf("后文"));
 const repeated=inlineBodyWithoutDuplicateCaptions("图1:系统组成\n图 1·系统组成\n正文。",[image()]);
 assert.equal(repeated.text,"正文。");
});
test("图片位置随正文编辑、保存和重新读取保留", () => {
 const state=initialState(); state.sections.technicalSolution="前文后文"; state.images=[{...image(),textOffset:2}];
 const moved=remapImageOffsets(state.images,"前文后文","增加前文后文");
 assert.equal(moved[0].textOffset,4);
 const saved=saveDisclosureWritingStep(state,{operationId:"test",sections:{technicalSolution:"修改后正文"},captions:[{id:state.images[0].id,caption:"系统组成",textOffset:3}]});
 assert.equal(stateSchema.parse(JSON.parse(JSON.stringify(saved))).images[0].textOffset,3);
 assert.equal(moveImageOffset(8,2,5,1),6);
});
test("导出使用指定正文位置，不被更早出现的图号引用抢占", () => {
 const state=initialState(); state.sections.technicalSolution="先提到图1。\n图片前正文。图片后正文。";
 state.images=[{...image(),textOffset:state.sections.technicalSolution.indexOf("图片后")}];
 const layout=prepareDisclosureFigures(state);
 const xml=Object.values(layout.sections).filter(v=>String(v).startsWith("DISCLOSURE_BODY_")).map(v=>`<w:p><w:r><w:t>${v}</w:t></w:r></w:p>`).join("");
 const result=layout.insert(xml,["<FIGURE/>"]);
 assert.ok(result.indexOf("图片前正文") < result.indexOf("<FIGURE/>"));
 assert.ok(result.indexOf("<FIGURE/>") < result.indexOf("图片后正文"));
});
test("编辑器按正文、图片、后文的顺序输出，图片不会混入文字字段", () => {
 const React=require("react");
 const {renderToStaticMarkup}=require("react-dom/server");
 const {SolutionInlineEditor}=require("../../src/modules/disclosure/components/solution-inline-editor.tsx");
 const html=renderToStaticMarkup(React.createElement(SolutionInlineEditor,{id:"test",text:"前文后文",images:[{id:"img",offset:2}],disabled:false,onEdit(){},onCursor(){},renderImage:()=>React.createElement("img",{src:"/test.png",alt:"图1"})}));
 assert.ok(html.indexOf("前文") < html.indexOf('alt="图1"'));
 assert.ok(html.indexOf('alt="图1"') < html.indexOf("后文"));
 assert.equal((html.match(/<textarea/g)||[]).length,2);
});

test("编号专利正文合并段内断行，保存后保留段落、原文和附图位置", () => {
  const original = "[0029] 下面结合本申\r\n请中的实施例说明。\r\n[0030] 底板与模\r\n脚连接。\r\n图1：系统组成\r\n\r\n[0031] 采用 PID\r\ncontrol 控制顶出力。";
  const expected = "[0029] 下面结合本申请中的实施例说明。\r\n[0030] 底板与模脚连接。\r\n图1：系统组成\r\n\r\n[0031] 采用 PID control 控制顶出力。";
  const formatted = reflowDisclosureProse(original);
  assert.equal(formatted.text, expected);
  assert.equal(reflowDisclosureProse(expected).text, expected);
  assert.equal(formatted.mapOffset(original.indexOf("脚连接")), expected.indexOf("脚连接"));

  const state = initialState();
  state.sections.technicalSolution = original;
  state.sources = [{ id: "source", label: "说明书.pdf", text: original }];
  state.images = [{ ...image(), textOffset: original.indexOf("图1") }];
  const saved = saveDisclosureWritingStep(state, {
    operationId: "test",
    solutionBlocks: [{ id: "solution", content: formatted.text }],
    captions: [{ id: state.images[0].id, caption: "系统组成", textOffset: formatted.mapOffset(state.images[0].textOffset) }],
  });
  assert.equal(saved.sections.technicalSolution, expected);
  assert.equal(saved.images[0].textOffset, expected.indexOf("图1"));
  assert.deepEqual(saved.sources, state.sources);
  assert.deepEqual(saved.sectionImpacts, state.sectionImpacts);
  assert.equal(saved.solutionRevisionBase, undefined);
});

test("粘贴普通正文时续行接回上句，段落、标题及步骤独立保留", () => {
  const original = "具体实施方式\n通过顶出机\n构移出透镜。\n\n随后执行以下步骤\n1、复位推\n板。\n2、关闭阀门。";
  const expected = "具体实施方式\n通过顶出机构移出透镜。\n\n随后执行以下步骤\n1、复位推板。\n2、关闭阀门。";
  assert.equal(reflowDisclosureProse(original, true).text, expected);
  assert.equal(reflowDisclosureProse(original).text, original);
});
