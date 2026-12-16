require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  localSearchMaterial,
  parseIndexedMaterial,
  resolveSearchRanges,
  describeMaterialError,
  searchMaterialSchema,
  searchMaterialRequestSchema,
} = require("../../src/modules/disclosure/server/services/disclosure-parse/indexed-parser.ts");
const {
  partitionMaterial,
} = require("../../src/modules/disclosure/domain/material-index.ts");
const {
  withPreparationBudget,
  preparationCall,
} = require("../../src/modules/patent-search/server/preparation-budget.ts");
const service = require("../../src/modules/disclosure/server/services/disclosure-parse/service.ts");

const core =
  "电池模组设置NTC温度传感器，传感器通过总线连接控制器。温度低于5℃时，控制器将PTC加热功率设置为1.5kW；温度达到10℃时关闭加热器。";
const template = `发明名称：电池温控装置\n技术领域：电池热管理\n技术背景：传统装置功率固定。\n技术问题：低温预热时间较长。\n技术方案：${core}\n有益效果：减少持续加热。\n技术保护点：控制器依据温度切换PTC加热功率。`;
const empty = () =>
  Object.fromEntries(
    [
      "inventionName",
      "technicalField",
      "backgroundTechnology",
      "technicalProblem",
      "technicalSolution",
      "protectionPoints",
      "beneficialEffects",
    ].map((key) => [key, []]),
  );
const message = (prompt) =>
  JSON.parse(prompt.slice(prompt.lastIndexOf('\n{"sourceId"') + 1));

test("检索用短技术方案在默认与显式指定最小长度时均保留原文依据，完整交底书仍有长度限制", async () => {
  const text = "发明名称：温控\n技术方案：温度传感器检测电池温度并控制水泵调节流量。\n技术保护点：温差反馈调节。";
  assert.ok(text.length < 80 && text.length >= 20);
  const parsed = await service.parseDisclosureText(text, { purpose: "search", extractKeywords: false, minimumTextLength: 20 });
  assert.match(parsed.technicalSolution, /温度传感器检测电池温度/);
  assert.equal(parsed.sourceBlocks.map(block => block.text).join("\n"), text);
  assert.deepEqual(await service.parseDisclosureText(text, { purpose: "search", extractKeywords: false }), parsed);
  await assert.rejects(service.parseDisclosureText(text, { purpose: "full", extractKeywords: false }), /足够文本/);
});

test("表格标题后的备注不混入上一节或当前节正文", () => {
  const text = "1.1技术领域\n[备注]技术领域应指出所属领域。\n本发明涉及车辆安全监测。\n1.2 本发明的技术背景[备注]例如，技术发展现状。\n传统监测存在盲区。\n1.3 技术方案【备注】请填写具体方案。\n控制器识别车辆底部目标。";
  const { result } = localSearchMaterial(text);
  assert.equal(result.technicalField, "本发明涉及车辆安全监测。");
  assert.equal(result.backgroundTechnology, "传统监测存在盲区。");
  assert.equal(result.technicalSolution, "控制器识别车辆底部目标。");
});

test("真实SGMW模板填充后本地准确识别，检索准备不调用模型补提辅助栏目", async () => {
  const fs = require("node:fs");
  const raw = await service.extractDisclosureText(fs.readFileSync("public/专利交底书模板.docx"));
  const filled = raw.replace("{{发明名称}}", "电池温控装置")
    .replace("{{联系人}}", "测试联系人")
    .replace("{{技术领域}}", "电池热管理")
    .replace("{{技术背景}}", "传统装置功率固定。")
    .replace("{{技术方案}}", core)
    .replace("{{有益效果}}", "减少持续加热。")
    .replace("{{关键保护点}}", "控制器依据温度切换PTC加热功率。");
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await parseIndexedMaterial(filled, async () => { throw new Error("模板已提供三项检索材料，不应调用模型"); }, { purpose: "search" });
    assert.equal(result.inventionName, "电池温控装置");
    assert.equal(result.technicalField, "电池热管理");
    assert.equal(result.backgroundTechnology, "传统装置功率固定。");
    assert.equal(result.technicalSolution, core);
    assert.equal(result.beneficialEffects, "减少持续加热。");
    assert.equal(result.protectionPoints, "控制器依据温度切换PTC加热功率。");
    assert.equal(result.technicalProblem, "");
    assert.equal(result.parseWarnings, undefined);
    assert.doesNotMatch(result.inventionName, /联系人|单位|手机|E-mail/);
    assert.doesNotMatch(result.technicalSolution, /有益效果|关键点和欲保护点/);
    assert.doesNotMatch(result.protectionPoints, /注意|全文对|专利法/);
  }
});

test("真实空白模板的双大括号占位符不被当作有效方案", async () => {
  const fs = require("node:fs");
  const raw = await service.extractDisclosureText(fs.readFileSync("public/专利交底书模板.docx"));
  const local = localSearchMaterial(raw);
  for (const key of ["inventionName", "technicalField", "technicalSolution", "protectionPoints", "beneficialEffects"])
    assert.equal(local.result[key], "");
});

test("模型只返回本次缺失栏目即可通过校验，无需返回已经识别的其他字段", async () => {
  const text = template.replace("技术保护点：", "待语义识别的保护栏目：");
  const result = await parseIndexedMaterial(text, async (prompt, fields) => {
    assert.deepEqual(fields, ["protectionPoints"]);
    const { fragments } = message(prompt);
    const row = fragments.find((fragment) => fragment.text.includes("待语义识别的保护栏目"));
    return { protectionPoints: [{ from: row.id, to: row.id }] };
  });
  assert.equal(result.technicalSolution, core);
  assert.equal(result.parseWarnings, undefined);
  assert.match(result.protectionPoints, /温度切换/);
  const schema = searchMaterialRequestSchema(["backgroundTechnology", "technicalProblem", "beneficialEffects"]);
  assert.equal(schema.safeParse({ backgroundTechnology: [], technicalProblem: [], beneficialEffects: [] }).success, true);
  assert.equal(schema.safeParse({ backgroundTechnology: [] }).success, false);
});

test("检索模式与完整模式的文件缓存相互隔离", async () => {
  const { ChatOpenAI } = require("@langchain/openai");
  const original = ChatOpenAI.prototype.invoke;
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "test-key";
  let calls = 0;
  ChatOpenAI.prototype.invoke = async () => { calls++; return { content: JSON.stringify(empty()) }; };
  const input = { fileName: "purpose-cache.txt", buffer: Buffer.from(`发明名称：电池\n技术方案：${core}\n技术保护点：温度切换功率`), extractKeywords: false, cacheScope: "parse-purpose-cache-test" };
  try {
    await service.parseDisclosureFile({ ...input, purpose: "search" });
    assert.equal(calls, 0);
    await service.parseDisclosureFile({ ...input, purpose: "full" });
    assert.equal(calls, 1);
    await service.parseDisclosureFile({ ...input, purpose: "search" });
    assert.equal(calls, 1);
  } finally {
    ChatOpenAI.prototype.invoke = original;
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
  }
});

for (const [error, expected] of [
  [Object.assign(new Error("provider raw details"), { status: 429 }), /限流.*HTTP 429/],
  [Object.assign(new Error("timeout"), { name: "TimeoutError" }), /响应超时/],
  [new SyntaxError("invalid JSON with private material"), /JSON 无法解析/],
  [Object.assign(new Error("bad credentials"), { status: 401 }), /认证.*HTTP 401/],
  [Object.assign(new Error("wrong format"), { status: 400 }), /请求参数.*HTTP 400/],
  [Object.assign(new Error("unavailable"), { status: 503 }), /服务暂不可用.*HTTP 503/],
  [Object.assign(new Error("fetch failed"), { code: "ECONNRESET" }), /连接失败/],
  [new Error("wrapped", { cause: Object.assign(new Error("provider limited"), { status: 429 }) }), /限流.*HTTP 429/],
]) test(`材料提取错误分类：${expected}`, () => {
  assert.match(describeMaterialError(error), expected);
});

test("返回字段不符合结构时指明中文栏目，不把原始错误和材料暴露给用户", () => {
  let error;
  try { searchMaterialSchema.parse({ ...empty(), protectionPoints: "private source text" }); } catch (cause) { error = cause; }
  assert.match(describeMaterialError(error), /技术保护点.*类型/);
  assert.doesNotMatch(describeMaterialError(error), /private source text/);
  assert.doesNotMatch(describeMaterialError(new Error("secret-token-at-private-url")), /secret-token|private-url/);
});

test("部分提取失败指明原文范围、待提取栏目和具体原因，其他成功栏目保留", async () => {
  const text = template.replace("技术保护点：", "未匹配的保护栏目：");
  const parsed = await parseIndexedMaterial(text, async () => { throw Object.assign(new Error("rate limit"), { status: 429 }); });
  assert.equal(parsed.technicalSolution, core);
  assert.match(parsed.parseWarnings[0], /原文片段 \d+–\d+｜栏目提取（技术保护点）：.*HTTP 429/);
  assert.doesNotMatch(parsed.parseWarnings[0], /关键词.*AND/);
});

test("栏目齐全的模板直接本地取原文，不调用AI", async () => {
  const parsed = await parseIndexedMaterial(template, () => {
    throw new Error("不应调用模型");
  });
  assert.equal(parsed.technicalSolution, core);
  assert.equal(parsed.technicalProblem, "低温预热时间较长。");
  assert.equal(parsed.inventionName, "电池温控装置");
  assert.ok(parsed.keyTechnicalFeatures.every((item) => core.includes(item)));
  assert.doesNotMatch(parsed.technicalSolution, /传统装置|减少持续/);
});

test("编号及带填写说明的方案标题稳定识别，重复解析不依赖模型", async () => {
  const text = template.replace("技术方案：", "3. 本发明技术方案的详细阐述（包括具体实施方式）：");
  for (let i = 0; i < 2; i++) {
    const result = await parseIndexedMaterial(text, async () => { throw new Error("本地栏目已齐全，不应调用模型"); });
    assert.equal(result.technicalSolution, core);
    assert.equal(result.protectionPoints, "控制器依据温度切换PTC加热功率。");
    assert.equal(result.parseWarnings, undefined);
  }
});

test("首次漏选方案时仅复核核心栏目一次，并保留其他已定位原文", async () => {
  const text = `电池温控装置\n${core}`;
  let calls = 0;
  const result = await parseIndexedMaterial(text, async (prompt) => {
    const { fragments } = message(prompt);
    calls++;
    if (calls === 1)
      return { ...empty(), inventionName: [{ from: fragments[0].id, to: fragments[0].id }] };
    assert.match(prompt, /核心技术方案原文定位复核/);
    assert.match(prompt, /只返回 technicalSolution 的编号范围/);
    const start = fragments.find((fragment) => fragment.text.includes("电池模组设置")).id;
    return { ...empty(), technicalSolution: [{ from: start, to: fragments.at(-1).id }] };
  });
  assert.equal(calls, 2);
  assert.equal(result.inventionName, "电池温控装置");
  assert.equal(result.technicalSolution, core);
  assert.equal(result.parseWarnings, undefined);
});

test("两次均未找到方案时明确提示识别未完成，不将背景或全文强行作为方案", async () => {
  let calls = 0;
  const result = await parseIndexedMaterial("技术背景：既有方案采用固定加热功率，低温时预热较慢。", async () => {
    calls++;
    return empty();
  });
  assert.equal(calls, 2);
  assert.equal(result.technicalSolution, "");
  assert.match(result.backgroundTechnology, /固定加热功率/);
  assert.match(result.parseWarnings.join(""), /不代表文件没有技术方案/);
});

test("方案复核失败仍保留首轮成功栏目，复核不得接受未知编号", async () => {
  for (const fails of [true, false]) {
    let calls = 0;
    const result = await parseIndexedMaterial(`电池温控装置\n${core}`, async (prompt) => {
      calls++;
      const { fragments } = message(prompt);
      if (calls === 1) return { ...empty(), inventionName: [{ from: fragments[0].id, to: fragments[0].id }] };
      if (fails) throw new Error("upstream unavailable");
      return { ...empty(), technicalSolution: [{ from: 99999, to: 99999 }] };
    });
    assert.equal(result.inventionName, "电池温控装置");
    assert.equal(result.technicalSolution, "");
    assert.ok(result.parseWarnings.length);
    assert.equal(calls, 2);
  }
});

test("即使本地已提取名称和方案，空栏目仍调用AI，且不覆盖成功栏目", async () => {
  const text = template.replace("技术保护点：", "需识别的保护内容：");
  const local = localSearchMaterial(text);
  assert.deepEqual(local.missingKeys, ["protectionPoints"]);
  let calls = 0;
  const parsed = await parseIndexedMaterial(text, async (prompt) => {
    calls++;
    assert.match(prompt, /本次仅查找本地未提取到的栏目：protectionPoints/);
    const { fragments } = message(prompt);
    const fragment = fragments.find((item) =>
      item.text.includes("需识别的保护内容"),
    );
    return {
      ...empty(),
      protectionPoints: [{ from: fragment.id, to: fragment.id }],
      technicalSolution: [{ from: fragment.id, to: fragment.id }],
    };
  });
  assert.equal(calls, 1);
  assert.equal(parsed.technicalSolution, core);
  assert.equal(parsed.beneficialEffects, local.result.beneficialEffects);
  assert.match(parsed.protectionPoints, /控制器依据温度切换PTC加热功率/);
});

test("AI无法找到对应原文时仍留空，提取失败也保留本地成功内容", async () => {
  const text = template.replace(
    "技术保护点：控制器依据温度切换PTC加热功率。",
    "技术保护点：待补充",
  );
  let calls = 0;
  const missing = await parseIndexedMaterial(text, async () => {
    calls++;
    return empty();
  });
  assert.equal(calls, 1);
  assert.equal(missing.protectionPoints, "");
  assert.equal(missing.technicalSolution, core);
  const failed = await parseIndexedMaterial(text, async () => {
    throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
  });
  assert.equal(failed.protectionPoints, "");
  assert.equal(failed.technicalSolution, core);
  assert.equal(failed.inventionName, "电池温控装置");
  assert.match(failed.parseWarnings.join(""), /超时/);
});

test("无标题材料语义分类只按有效编号取原文，不接纳生成正文", async () => {
  const background = "现有装置功率固定。";
  const text = background + core;
  const parsed = await parseIndexedMaterial(text, async (prompt) => {
    const input = message(prompt);
    return {
      ...empty(),
      technicalSolution: [{ from: 2, to: input.fragments.at(-1).id }],
      inventedBody: "加入汽车外壳",
    };
  });
  assert.equal(parsed.technicalSolution, core);
  assert.equal(parsed.protectionPoints, "");
  assert.equal(parsed.inventionName, "");
});

test("未知编号、倒序、重叠和跨分批编号不填充", () => {
  const batches = partitionMaterial(
    { id: "test", label: "x.txt", text: core.repeat(5) },
    undefined,
    100,
  );
  const batch = batches[0];
  for (const ranges of [
    [{ from: 9999, to: 9999 }],
    [{ from: 2, to: 1 }],
    [
      { from: 1, to: 1 },
      { from: 1, to: 1 },
    ],
    [{ from: 1, to: batches.at(-1).fragments.at(-1).id }],
  ]) {
    assert.equal(resolveSearchRanges(batch, ranges), "");
  }
});

test("超过5万字符仍覆盖尾部，分批最多两路并行", async () => {
  const text = core.repeat(800) + "最后一步，控制器关闭编号999的电磁阀。";
  assert.ok(text.length > 50000);
  let active = 0,
    peak = 0,
    count = 0;
  const parsed = await parseIndexedMaterial(text, async (prompt) => {
    const { fragments } = message(prompt);
    count++;
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return {
      ...empty(),
      technicalSolution: [{ from: fragments[0].id, to: fragments.at(-1).id }],
    };
  });
  assert.ok(count > 1);
  assert.equal(peak, 2);
  assert.ok(parsed.technicalSolution.includes("编号999"));
  assert.equal(
    parsed.technicalSolution.replace(/\s/g, ""),
    text.replace(/\s/g, ""),
  );
});

test("部分分批失败保留成功原文并明确标记未完成", async () => {
  const text = core.repeat(210);
  const parsed = await parseIndexedMaterial(text, async (prompt) => {
    const { fragments } = message(prompt);
    if (fragments[0].id > 1)
      throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
    return {
      ...empty(),
      technicalSolution: [{ from: 1, to: fragments.at(-1).id }],
    };
  });
  assert.ok(parsed.technicalSolution.includes("1.5kW"));
  assert.ok(parsed.technicalSolution.length < text.length);
  assert.match(parsed.parseWarnings.join(""), /超时/);
});

test("整体截止时间优先于子任务预算，底层忽略取消也停止等待", async () => {
  let signal;
  const start = Date.now();
  await assert.rejects(
    withPreparationBudget(
      () =>
        preparationCall((input) => {
          signal = input;
          return new Promise(() => {});
        }, 5000),
      25,
    ),
    { name: "TimeoutError" },
  );
  assert.ok(Date.now() - start < 1500);
  assert.equal(signal.aborted, true);
  assert.equal(signal.reason.deadlineScope, "overall");
});

test("并发请求预算互不影响，关键词失败时正文和警告仍返回", async () => {
  await Promise.all([
    assert.rejects(
      withPreparationBudget(
        () => preparationCall(() => new Promise(() => {}), 5000),
        15,
      ),
      { name: "TimeoutError" },
    ),
    withPreparationBudget(
      () =>
        preparationCall(async () => {
          await new Promise((resolve) => setTimeout(resolve, 40));
          return true;
        }, 100),
      200,
    ).then((result) => assert.equal(result, true)),
  ]);
  const { ChatOpenAI } = require("@langchain/openai");
  const original = ChatOpenAI.prototype.invoke;
  ChatOpenAI.prototype.invoke = () => new Promise(() => {});
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "test-key";
  try {
    const result = await withPreparationBudget(
      () => service.parseDisclosureText(template),
      20,
    );
    assert.equal(result.technicalSolution, core);
    assert.deepEqual(result.searchKeywords, []);
    assert.match(result.parseWarnings.join(""), /关键词提取未完成/);
  } finally {
    ChatOpenAI.prototype.invoke = original;
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
  }
});

test("成功解析缓存按用户隔离且返回副本，重试不再调用分类模型", async () => {
  const { ChatOpenAI } = require("@langchain/openai");
  const original = ChatOpenAI.prototype.invoke;
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "test-key";
  let calls = 0;
  ChatOpenAI.prototype.invoke = async (prompt) => {
    calls++;
    const { fragments } = message(prompt);
    return {
      content: JSON.stringify({
        ...empty(),
        technicalSolution: [{ from: 1, to: fragments.at(-1).id }],
      }),
    };
  };
  try {
    const input = {
      fileName: "x.txt",
      buffer: Buffer.from(core.repeat(2)),
      extractKeywords: false,
      cacheScope: "parser-cache-test-a",
    };
    const first = await service.parseDisclosureFile(input);
    first.technicalSolution = "篡改副本";
    const second = await service.parseDisclosureFile(input);
    assert.equal(second.technicalSolution, core.repeat(2));
    assert.equal(calls, 1);
    await service.parseDisclosureFile({
      ...input,
      cacheScope: "parser-cache-test-b",
    });
    assert.equal(calls, 2);
  } finally {
    ChatOpenAI.prototype.invoke = original;
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
  }
});

test("空栏目及占位内容不会被当成核心技术方案", () => {
  const { result } = localSearchMaterial(
    "发明名称：电池\n技术领域：电池\n技术方案：请填写技术方案\n保护点：待补充",
  );
  assert.equal(result.technicalSolution, "");
  assert.equal(result.protectionPoints, "");
});

test("表格制表符和原文明示IPC可本地提取，不将附图和参考文献混入方案", async () => {
  const text = `发明名称\t电池温控装置\n技术领域\t电池热管理\n技术方案\t${core}\nIPC分类号：H01M 10/60\n附图说明：图1为连接示意图。\n参考文献\n技术方案：参考专利采用完全不同的汽车外壳。`;
  const result = await parseIndexedMaterial(text, async () => empty());
  assert.equal(result.technicalSolution, core);
  assert.deepEqual(
    result.ipcSuggestions.map((item) => item.code),
    ["H01M10/60"],
  );
  assert.doesNotMatch(result.technicalSolution, /汽车外壳|连接示意图/);
});

test("无效编号单独提示，不丢弃其他有效栏目", async () => {
  const result = await parseIndexedMaterial(core, async (prompt) => {
    const { fragments } = message(prompt);
    return {
      ...empty(),
      technicalSolution: [{ from: 1, to: fragments.at(-1).id }],
      protectionPoints: [{ from: 99999, to: 99999 }],
    };
  });
  assert.equal(result.technicalSolution, core);
  assert.equal(result.protectionPoints, "");
  assert.match(result.parseWarnings.join(""), /原文编号核验/);
});
