require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
function load(filename, imports, globals = {}) {
  const context = { exports: {}, process: { env: {} }, console, ...globals,
    require(name) { if (name in imports) return imports[name]; if (name === "./diagnostics" || name === "@/modules/patent-search/server/ipc/diagnostics") return require("../../src/modules/patent-search/server/ipc/diagnostics.ts"); throw new Error(name); },
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, context);
  return context.exports;
}

test("中文释义从 Redis Hash 的 title_zh 读取，一次 HMGET 批量查询", async () => {
  const queries = [];
  const service = load("src/modules/patent-search/server/ipc/ipc-redis.ts", { ioredis: {} });
  const reader = { async hmget(key, ...codes) {
    queries.push({ key, codes });
    return [JSON.stringify({ code_norm: "H02K1/27", title_zh: "Redis 原有中文释义", title_en: "English", reason: "不得显示的推荐理由" }), null, "invalid JSON", JSON.stringify({ code_norm: "wrong", title_zh: "错误编号" }), JSON.stringify({ title_en: "English only" })];
  } };
  const { descriptions: result } = await service.getIPCChineseMeanings(["h02k 1/27", "H02K1/27", "H02K3/46", "H02K1/274", "H02K21/22", "H02K29/08"], reader);
  assert.equal(result["H02K1/27"], "Redis 原有中文释义");
  assert.equal(Object.keys(result).length, 1);
  assert.equal(queries.length, 1);
  assert.equal(queries[0].key, "classifications:ipc");
  assert.equal(queries[0].codes[0], "H02K1/27");
  assert.deepEqual(queries[0].codes.slice(5), ["H02K1/00", "H02K", "H02", "H", "H02K3/00", "H02K21/00", "H02K29/00"]);
  await service.getIPCChineseMeanings([], reader);
  assert.equal(queries.length, 1);
});

test("IPC 接口按字典父级补齐嵌套小组，共用上级只读一次，原释义仍只含请求编号", async () => {
  const records = {
    H: { title_zh: "H部——电学" },
    H01: { title_zh: "电气元件" },
    H01M: { title_zh: "化学能转化" },
    "H01M10/00": { title_zh: "二次电池" },
    "H01M10/05": { title_zh: "非水电解质蓄电池" },
    "H01M10/052": { title_zh: "锂蓄电池", parent_code: "H01M 10/05" },
    "H01M10/0525": { title_zh: "锂离子电池", parent_code_norm: "H01M10/052" },
    "H01M10/0527": { title_zh: "同级测试条目", parent_code_norm: "H01M10/052" },
  };
  const batches = [];
  const reader = { async hmget(_hash, ...codes) {
    batches.push(codes);
    return codes.map(code => JSON.stringify(records[code] || null));
  } };
  const service = load("src/modules/patent-search/server/ipc/ipc-redis.ts", { ioredis: {} });
  const route = load("app/api/report/ipc-meanings/route.ts", {
    zod: require("zod"), "@/modules/patent-search/server/ipc/ipc-redis": {
      getIPCChineseMeanings: codes => service.getIPCChineseMeanings(codes, reader),
    },
  }, { Response });
  const response = await route.POST({ json: async () => ({ codes: ["h01m 10/0525 (2010.01)", "H01M10/0527", "H01M"] }) });
  assert.equal(response.status, 200);
  const { descriptions, ancestors } = await response.json();
  assert.deepEqual(descriptions, { "H01M10/0525": "锂离子电池", "H01M10/0527": "同级测试条目", H01M: "化学能转化" });
  const parents = ["H", "H01", "H01M", "H01M10/00", "H01M10/05", "H01M10/052"];
  assert.deepEqual(ancestors["H01M10/0525"], parents.map(code => ({ code, description: records[code].title_zh })));
  assert.deepEqual(ancestors["H01M10/0527"], ancestors["H01M10/0525"]);
  assert.deepEqual(ancestors.H01M, ancestors["H01M10/0525"].slice(0, 2));
  assert.equal(batches.length, 3);
  assert.equal(batches.flat().length, new Set(batches.flat()).size);
});

test("IPC 父级循环或条目缺失时仍展示已知上级，不拿父级或英文当作当前释义", async () => {
  const service = load("src/modules/patent-search/server/ipc/ipc-redis.ts", { ioredis: {} });
  const records = {
    H: { title_zh: "电学" },
    H01M: { title_zh: "化学能转化" },
    "H01M10/00": { title_zh: "二次电池" },
    "H01M10/61": { title_zh: "温度控制的类型", parent_code_norm: "H01M10/613" },
    "H01M10/613": { title_zh: "冷却或保持低温", parent_code_norm: "H01M10/61" },
    "H01M10/999": { title_en: "English only", reason: "推测" },
  };
  const result = await service.getIPCChineseMeanings(["H01M10/613", "H01M10/999", "H"], {
    async hmget(_hash, ...codes) { return codes.map(code => records[code] ? JSON.stringify(records[code]) : null); },
  });
  assert.deepEqual(Array.from(result.ancestors["H01M10/613"], item => item.code), ["H", "H01M", "H01M10/00", "H01M10/61"]);
  assert.deepEqual(Array.from(result.ancestors["H01M10/999"], item => item.code), ["H", "H01M", "H01M10/00"]);
  assert.equal(result.descriptions["H01M10/999"], undefined);
  assert.equal(result.ancestors.H.length, 0);
});

test("Redis 连接复用，缺少配置明确失败，不回退 PostgreSQL", async () => {
  let connections = 0;
  const service = load("src/modules/patent-search/server/ipc/ipc-redis.ts", { ioredis: { Redis: class {
    constructor(url, options) { connections++; assert.equal(url, "redis://127.0.0.1:6379/0"); assert.equal(options.commandTimeout, 3000); }
    on() {}
    async hmget(key) { assert.equal(key, "custom:ipc"); return [JSON.stringify({ title_zh: "中文释义" })]; }
  } } }, { process: { env: { CLASSIFICATION_STORE: "redis", REDIS_URL: "redis://127.0.0.1:6379/0", IPC_REDIS_KEY: "custom:ipc" } } });
  await service.getIPCChineseMeanings(["H02K"]);
  await service.getIPCChineseMeanings(["H02K"]);
  assert.equal(connections, 1);
  const missing = load("src/modules/patent-search/server/ipc/ipc-redis.ts", { ioredis: {} });
  await assert.rejects(() => missing.getIPCChineseMeanings(["H02K"]), /未配置 REDIS_URL/);
});

test("释义接口拒绝非法参数，字典故障不返回模型推测", async () => {
  const route = load("app/api/report/ipc-meanings/route.ts", {
    zod: require("zod"), "@/modules/patent-search/server/ipc/ipc-redis": { getIPCChineseMeanings: async () => { throw new Error("字典不可用"); } },
  }, { Response });
  assert.equal((await route.POST({ json: async () => ({ codes: [123] }) })).status, 400);
  const result = await route.POST({ json: async () => ({ codes: ["H02K1/27"] }) });
  assert.equal(result.status, 503);
  assert.equal((await result.json()).descriptions, undefined);
});

test("编辑区展示字典原文，忽略旧的 AI 推荐理由；缺失时明确提示", () => {
  function render(meanings) {
    const editor = load("src/modules/patent-search/components/search-terms-editor.tsx", {
      react: { useEffect() {}, useRef: () => ({ current: null }), useState: initial => [initial, () => {}] },
      "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
      "lucide-react": {}, "@/shared/ui/button": { Button: "button" }, "@/shared/ui/input": { Input: "input" }, "@/shared/utils": { cn: () => "" },
      "../domain/formula-builder": require("../../src/modules/patent-search/domain/formula-builder.ts"),
      "./ipc-code-editor": { IpcCodeBadge: "ipc-code-badge", useIpcMeanings: () => ({ descriptions: meanings, status: "ready" }) },
      "./keyword-evidence": { KeywordEvidence: "keyword-evidence" },
      "./ipc-recommendations": { IpcRecommendations: "ipc-recommendations" },
    });
    return JSON.stringify(editor.SearchTermsEditor({ ipcCodes: ["H02K1/27"], keywords: [], ipcDescriptions: { "H02K1/27": "选择原因：符合本方案" }, onIpcCodesChange() {}, onKeywordsChange() {}, onError() {} }));
  }
  const displayed = render({ "H02K1/27": "字典原有中文分类释义" });
  assert.match(displayed, /字典原有中文分类释义/);
  assert.doesNotMatch(displayed, /选择原因|符合本方案/);
  assert.match(render({}), /"type":"ipc-code-badge"/);
  assert.match(render({}), /"descriptions":\{\},"status":"ready"/);
});
