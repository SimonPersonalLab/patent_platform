require("../helpers/register.cjs");
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(failure) {
  const calls = [];
  const warnings = [];
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/infrastructure/observability/tracing.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports, URL, process: {env: {}}, console: {warn: text => warnings.push(text)},
    require(name) {
      calls.push(name);
      if (failure === 'import') throw Error('private exporter details');
      if (name === '@opentelemetry/sdk-node') return {NodeSDK: class {
        constructor() { if (failure === 'constructor') throw Error('private exporter details'); }
        async start() { if (failure === 'start') throw Error('private exporter details'); calls.push('start'); }
      }};
      if (name === '@langfuse/otel') return {LangfuseSpanProcessor: class {
        constructor(config) { calls.push(config); }
      }};
      throw Error(name);
    },
  });
  return {register: exports.registerTracing, calls, warnings};
}
const valid = {LANGFUSE_TRACING_ENABLED: 'true', LANGFUSE_BASE_URL: 'http://127.0.0.1:3100',
  LANGFUSE_PUBLIC_KEY: 'pk-test', LANGFUSE_SECRET_KEY: 'sk-test'};

test('默认及显式关闭时，即使保留截图中的占位地址也不加载 SDK', async () => {
  for (const enabled of [undefined, 'false', '0']) {
    const app = load();
    assert.equal(await app.register({...valid, LANGFUSE_TRACING_ENABLED: enabled,
      LANGFUSE_BASE_URL: 'REPLACE_FOR_COMPANY_OR_DISABLE'}), false);
    assert.equal(app.calls.length, 0);
    assert.equal(app.warnings.length, 0);
  }
});
test('显式开启但地址无效或配置缺失时跳过，不阻断启动', async () => {
  for (const patch of [
    {LANGFUSE_BASE_URL: 'REPLACE_FOR_COMPANY_OR_DISABLE'},
    {LANGFUSE_BASE_URL: 'https://REPLACE_FOR_COMPANY_OR_DISABLE'},
    {LANGFUSE_BASE_URL: 'file:///local'}, {LANGFUSE_SECRET_KEY: ''},
    {LANGFUSE_PUBLIC_KEY: 'pk-lf-******'},
  ]) {
    const app = load();
    assert.equal(await app.register({...valid, ...patch}), false);
    assert.equal(app.calls.length, 0);
    assert.equal(app.warnings.length, 1);
  }
});
test('有效配置且显式开启时初始化追踪', async () => {
  const app = load();
  assert.equal(await app.register(valid), true);
  assert.ok(app.calls.includes('start'));
  assert.equal(app.calls.find(v => typeof v === 'object').baseUrl, valid.LANGFUSE_BASE_URL);
});
test('SDK 加载、构造和异步启动失败均不使应用启动失败或泄露配置', async () => {
  for (const stage of ['import', 'constructor', 'start']) {
    const app = load(stage);
    assert.equal(await app.register(valid), false);
    assert.equal(app.warnings.length, 1);
    assert.doesNotMatch(app.warnings[0], /private|sk-test|127\.0\.0\.1/);
  }
});
