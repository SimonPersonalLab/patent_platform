require('../helpers/register.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withPreparationCheckpointScope } = require('../../src/infrastructure/ai/preparation-checkpoint.ts');
const { runCancellableOperation, cancelOperation, OperationCancelledError } = require('../../src/infrastructure/operations/cancellation.ts');
const { classifyDocumentsRelevance } = require('../../src/modules/report/server/services/document-relevance-classification/service.ts');

function configure(t, preference = 'auto') {
  const values = { OPENAI_STRUCTURED_MODEL: 'qwen3.8-flash', OPENAI_STRUCTURED_BASE_URL: 'https://synthetic.aliyuncs.com/v1', OPENAI_STRUCTURED_API_KEY: 'synthetic', AI_VISION_STRUCTURED_OUTPUT_MODE: 'auto', QWEN_THINKING_MODE: preference, QWEN_THINKING_PARAMETER: 'auto', AI_RUNTIME_PROFILE: 'standard' };
  for (const [key, value] of Object.entries(values)) {
    const previous = process.env[key]; process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  // 回归检查点与业务缓存隔离，结束后删除测试临时目录。
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'report-analysis-test-'));
  t.mock.method(process, 'cwd', () => directory);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
}
const features = [{ id: 'F1', text: '温度传感器连接控制器并调节水泵', importance: 'KEY', isInnovation: false }];
const references = Array.from({ length: 10 }, (_, i) => ({ id: `D${i + 1}`, abstract: '温控系统', claims: '温度传感器连接控制器并调节水泵。', description: '温度传感器连接控制器并调节水泵。', drawings: '', availableSections: ['claims', 'description'] }));
const reply = data => new Response(JSON.stringify({ id: 'synthetic', object: 'chat.completion', created: 0, model: 'qwen3.8-flash', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(data) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), { headers: { 'content-type': 'application/json' } });
const facts = () => ({ features, documents: references.map(r => ({ id: r.id, confidence: '高', materiallyRelevant: true, sameCoherentSolution: true, relationshipsPreserved: true, sequencePreserved: true, parameterLimitsPreserved: true, reviewNote: '同一实施方案', disclosures: [{ featureId: 'F1', disclosureStatus: 'EXPLICIT', sourceType: 'claims', evidenceText: r.claims }], relationDisclosures: [] })), combinations: [] });
const decisions = () => ({ relationships: references.map(r => ({ documentId: r.id, relation: 'X', judgmentPath: 'X_NOVELTY', combinationDocumentIds: [], reason: '同一方案完整公开必要特征' })) });
const verdicts = () => ({ verdicts: references.map(r => ({ documentId: r.id, answer: 'yes' })) });
const analyze = (selected = references) => classifyDocumentsRelevance('温度传感器连接控制器，并通过控制器调节水泵完成闭环温控。', selected, undefined, new Map(selected.map(r => [r.id, { id: r.id, proceed: true, reason: '进入全文分析', matchedFeatureIds: [] }])), features);

test('十篇文献在复核阶段取消后重试，只重做复核且保留独立B/C判断', async t => {
  configure(t); const calls = []; const scope = `timeout-test:${randomUUID()}`;
  const operation = randomUUID(); let stop = true;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body), prompt = JSON.stringify(body.messages);
    assert.ok(init.signal);
    if (prompt.includes('你是专利技术特征证据提取员')) {
      calls.push('A'); assert.equal(body.enable_thinking, false); return reply(facts());
    }
    if (prompt.includes('你是跨文献结合依据提取员')) { calls.push('combination'); return reply({ analysisComplete: true, combinations: [] }); }
    assert.equal(body.enable_thinking, undefined);
    if (prompt.includes('你是专利类型判断智能体 B')) {
      calls.push('B');
      if (prompt.includes('输入文献 ID：[\\"D1\\"]')) assert.doesNotMatch(prompt, /\\"id\\":\\"D10\\"/);
      return reply(decisions());
    }
    assert.match(prompt, /你是专利关系复核智能体 C/); calls.push('C');
    if (stop) { await cancelOperation(scope, operation); throw new OperationCancelledError(); }
    return reply(verdicts());
  });
  await assert.rejects(withPreparationCheckpointScope(scope, () => runCancellableOperation(scope, operation, analyze)), OperationCancelledError);
  stop = false;
  const result = await withPreparationCheckpointScope(scope, () => runCancellableOperation(scope, randomUUID(), analyze));
  assert.deepEqual(calls, [...Array(10).fill('A'), 'combination', ...Array(10).fill('B'), 'C', ...Array(10).fill('C')]);
  assert.equal(result.length, 10);
  assert.ok(result.every(r => r.category === 'X' && r.ruleValidation.status === 'PASS'));
});

test('证据提取尊重用户明确开启思考的配置', async t => {
  configure(t, 'enabled'); let count = 0;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    count++; const body = JSON.parse(init.body); assert.equal(body.enable_thinking, true);
    const prompt = JSON.stringify(body.messages);
    return reply(prompt.includes('你是专利技术特征证据提取员') ? facts() : prompt.includes('你是跨文献结合依据提取员') ? { analysisComplete: true, combinations: [] } : prompt.includes('你是专利类型判断智能体 B') ? decisions() : verdicts());
  });
  assert.equal((await analyze()).length, 10); assert.equal(count, 31);
});

test('整批 B 请求失败后逐篇恢复，已确认文献仍能完成复核', async t => {
  configure(t); const calls = []; const selected = references.slice(0, 3);
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const prompt = JSON.parse(init.body).messages.map(item => item.content).join('\n');
    if (prompt.includes('你是专利技术特征证据提取员')) return reply(facts());
    if (prompt.includes('你是跨文献结合依据提取员')) return reply({ analysisComplete: true, combinations: [] });
    if (prompt.includes('你是专利类型判断智能体 B')) {
      const ids = JSON.parse(prompt.match(/输入文献 ID：(\[[^\]]+\])/)[1]); calls.push(`B:${ids.length}`);
      if (ids.length === 3) return new Response(JSON.stringify({ error: { message: 'batch unavailable' } }), { status: 400, headers: { 'content-type': 'application/json' } });
      assert.doesNotMatch(prompt, /"id":"D10"/);
      return reply(decisions());
    }
    const ids = JSON.parse(prompt.match(/输入文献 ID：(\[[^\]]+\])/)[1]); calls.push(`C:${ids.length}`);
    return reply(verdicts());
  });
  const result = await analyze(selected);
  assert.deepEqual(calls, ['B:3', 'B:1', 'B:1', 'B:1', 'C:1', 'C:1', 'C:1']);
  assert.ok(result.every(item => item.category === 'X'));
});

test('整批 B 遗漏文献时逐篇补齐，避免重复发送同一整批', async t => {
  configure(t); const calls = []; const selected = references.slice(0, 3);
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const prompt = JSON.parse(init.body).messages.map(item => item.content).join('\n');
    if (prompt.includes('你是专利技术特征证据提取员')) return reply(facts());
    if (prompt.includes('你是跨文献结合依据提取员')) return reply({ analysisComplete: true, combinations: [] });
    const ids = JSON.parse(prompt.match(/输入文献 ID：(\[[^\]]+\])/)[1]);
    if (prompt.includes('你是专利类型判断智能体 B')) {
      calls.push(`B:${ids.length}`);
      return reply(ids.length === 3 ? { relationships: [] } : decisions());
    }
    calls.push(`C:${ids.length}`);
    return reply(verdicts());
  });
  const result = await analyze(selected);
  assert.deepEqual(calls, ['B:3', 'B:1', 'B:1', 'B:1', 'C:1', 'C:1', 'C:1']);
  assert.ok(result.every(item => item.category === 'X'));
});

test('整批 C 请求失败后直接逐篇复核，不再次提交整批证据', async t => {
  configure(t); const calls = []; const selected = references.slice(0, 3);
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const prompt = JSON.parse(init.body).messages.map(item => item.content).join('\n');
    if (prompt.includes('你是专利技术特征证据提取员')) return reply(facts());
    if (prompt.includes('你是跨文献结合依据提取员')) return reply({ analysisComplete: true, combinations: [] });
    const ids = JSON.parse(prompt.match(/输入文献 ID：(\[[^\]]+\])/)[1]);
    if (prompt.includes('你是专利类型判断智能体 B')) { calls.push(`B:${ids.length}`); return reply(decisions()); }
    calls.push(`C:${ids.length}`);
    if (ids.length === 3) return new Response(JSON.stringify({ error: { message: 'batch unavailable' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    return reply(verdicts());
  });
  const result = await analyze(selected);
  assert.deepEqual(calls, ['B:3', 'C:3', 'C:1', 'C:1', 'C:1']);
  assert.ok(result.every(item => item.category === 'X'));
});

test('五篇文献逐篇复核出现异议时，仅重判被否决的一篇', async t => {
  configure(t); const calls = []; const selected = references.slice(0, 5); let firstD1 = true;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const prompt = JSON.parse(init.body).messages.map(item => item.content).join('\n');
    if (prompt.includes('你是专利技术特征证据提取员')) return reply(facts());
    if (prompt.includes('你是跨文献结合依据提取员')) return reply({ analysisComplete: true, combinations: [] });
    const id = JSON.parse(prompt.match(/输入文献 ID：(\[[^\]]+\])/)[1])[0];
    if (prompt.includes('你是专利类型判断智能体 B')) { calls.push(`B:${id}`); return reply(decisions()); }
    calls.push(`C:${id}`);
    if (id === 'D1' && firstD1) { firstD1 = false; return reply({ verdicts: [{ documentId: id, answer: 'no', reason: '请核对原文与控制关系' }] }); }
    return reply(verdicts());
  });
  const result = await analyze(selected);
  assert.ok(result.every(item => item.category === 'X'));
  assert.equal(calls.filter(call => call === 'B:D1').length, 2);
  assert.equal(calls.filter(call => call === 'C:D1').length, 2);
  assert.ok(selected.slice(1).every(item => calls.filter(call => call === `B:${item.id}`).length === 1 && calls.filter(call => call === `C:${item.id}`).length === 1));
});

test('模型复核持续否决的文献重新分析时重新请求 C，不复用旧否定结果', async t => {
  configure(t); const scope = `review-retry:${randomUUID()}`;
  const selected = references.slice(0, 5); let disputedCalls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const prompt = JSON.parse(init.body).messages.map(item => item.content).join('\n');
    if (prompt.includes('你是专利技术特征证据提取员')) return reply(facts());
    if (prompt.includes('你是跨文献结合依据提取员')) return reply({ analysisComplete: true, combinations: [] });
    const id = JSON.parse(prompt.match(/输入文献 ID：(\[[^\]]+\])/)[1])[0];
    if (prompt.includes('你是专利类型判断智能体 B')) return reply(decisions());
    if (id === 'D1' && ++disputedCalls <= 2) return reply({ verdicts: [{ documentId: id, answer: 'no', reason: '需重新核对控制关系' }] });
    return reply(verdicts());
  });
  const first = await withPreparationCheckpointScope(scope, () => analyze(selected));
  assert.equal(first[0].category, 'REVIEW_REQUIRED');
  assert.equal(disputedCalls, 2);
  const second = await withPreparationCheckpointScope(scope, () => analyze(selected));
  assert.equal(second[0].category, 'X');
  assert.equal(disputedCalls, 3);
});

test('认证错误只保留至多两个在途请求，不继续发送剩余文献或SDK重试', async t => {
  configure(t); let count = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    count++; return new Response(JSON.stringify({ error: { message: 'synthetic unauthorized', type: 'authentication_error' } }), { status: 401, headers: { 'content-type': 'application/json' } });
  });
  const result = await analyze();
  assert.equal(count, 2); assert.ok(result.every(r => r.category === 'REVIEW_REQUIRED'));
});

test('不完整证据不能进入可复用检查点', async t => {
  configure(t); let calls = 0; const scope = randomUUID();
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const prompt = JSON.stringify(JSON.parse(init.body).messages);
    if (prompt.includes('你是专利技术特征证据提取员')) { calls++; const value = facts(); value.documents = []; return reply(value); }
    return reply({ documents: [] });
  });
  for (let i = 0; i < 2; i++) await withPreparationCheckpointScope(scope, analyze);
  assert.equal(calls, 20);
});

test('后台超时保留审批快照、写入具体原因并开启报告级追踪和检查点', async () => {
  const ts = require('typescript'), vm = require('node:vm');
  const source = ts.createSourceFile('runtime.ts', fs.readFileSync(path.resolve(__dirname, '../../src/modules/report/server/runtime.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
  const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name.text === 'scheduleReportWorkflow');
  let background, saved, scope, traced;
  const previous = { pendingApproval: { kind: 'document-selection' } };
  const task = { id: 'test-task', operationId: randomUUID() };
  const context = {
    after: callback => { background = callback; },
    withProcessTrace: async (name, callback) => { traced = name; return callback(); },
    withPreparationCheckpointScope: async (name, callback) => { scope = name; return callback(); },
    withClassificationProgress: async (_handler, callback) => callback(),
    runCancellableOperation: (owner, id, action, options) => {
      assert.equal(options.timeoutMs, null); assert.equal(options.idleTimeoutMs, 1200000);
      return runCancellableOperation(owner, id, action, { timeoutMs: 200, idleTimeoutMs: 20 });
    },
    operationSignal: require('../../src/infrastructure/operations/cancellation.ts').operationSignal,
    onOperationCancel: require('../../src/infrastructure/operations/cancellation.ts').onOperationCancel,
    OperationCancelledError, assertOperationActive() {},
    reportWorkflowTimeoutMs: () => 180000,
    reportAnalysisIdleTimeoutMs: () => 1200000,
    renewReportLease: async () => true,
    cancelReportExecution: async (...args) => { saved = args; },
    updateReportTask: async () => null,
    recordProcessError() {}, recordProcessSnapshot() {}, Response, setInterval, clearInterval, console: { error() {} },
  };
  vm.runInNewContext(ts.transpileModule(`${declaration.getText(source)}\nglobalThis.schedule=scheduleReportWorkflow;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  context.schedule(task, 'test-owner', () => new Promise(() => {}), undefined, previous);
  await background();
  assert.equal(traced, 'report-background-workflow');
  assert.equal(scope, 'report:test-owner:test-task');
  assert.equal(saved[3], previous);
  assert.match(saved[4], /文献分析等待超时.*1200秒/);
  assert.match(saved[4], /无阶段进展/);
  assert.match(saved[4], /重新分析.*复用/);
});

test('旧的180秒总时限不截断慢速文献分析，已选文献即进入分析预算', async () => {
  const ts = require('typescript'), vm = require('node:vm');
  const source = ts.createSourceFile('runtime.ts', fs.readFileSync(path.resolve(__dirname, '../../src/modules/report/server/runtime.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
  const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name.text === 'scheduleReportWorkflow');
  let background, configured, persisted;
  const task = { id: 'slow-report', operationId: randomUUID(), currentStage: 'active', state: { selectedPatentIds: ['D1'] } };
  const context = {
    after: callback => { background = callback; },
    withProcessTrace: async (_name, callback) => callback(),
    withPreparationCheckpointScope: async (_name, callback) => callback(),
    withClassificationProgress: async (_handler, callback) => callback(),
    runCancellableOperation: (owner, id, action, options) => {
      configured = options;
      return runCancellableOperation(owner, id, action, { timeoutMs: options.timeoutMs, idleTimeoutMs: 500 });
    },
    operationSignal: require('../../src/infrastructure/operations/cancellation.ts').operationSignal,
    onOperationCancel: require('../../src/infrastructure/operations/cancellation.ts').onOperationCancel,
    OperationCancelledError, assertOperationActive() {},
    reportWorkflowTimeoutMs: () => 180000,
    reportAnalysisIdleTimeoutMs: () => 1200000,
    renewReportLease: async () => true,
    cancelReportExecution: async () => { throw new Error('不应取消慢速但仍在运行的模型'); },
    updateReportTask: async () => null,
    persistResult: async () => { persisted = true; },
    recordProcessError() {}, recordProcessSnapshot() {}, Response, setInterval, clearInterval, console: { error() {} },
  };
  vm.runInNewContext(ts.transpileModule(`${declaration.getText(source)}\nglobalThis.schedule=scheduleReportWorkflow;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  context.schedule(task, 'slow-owner', async () => {
    await new Promise(resolve => setTimeout(resolve, 250));
    return { status: 'success' };
  });
  await background();
  assert.equal(configured.timeoutMs, null);
  assert.equal(configured.idleTimeoutMs, 1200000);
  assert.equal(persisted, true);
});
