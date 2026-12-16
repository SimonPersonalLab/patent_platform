require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const {
  runAnalysisPool,
} = require("../../src/modules/patents/server/analysis-job-pool.ts");
const {
  PATENT_JOB_TIMEOUT_MS,
} = require("../../src/modules/patents/contracts/analysis-job.ts");

test("最多两个并行任务，保持输入结果位置，错误后等待其他线程退出", async () => {
  let active = 0,
    peak = 0;
  const result = [];
  await runAnalysisPool([0, 1, 2, 3, 4], 2, async (item, index) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    result[index] = item;
    active--;
  });
  assert.equal(peak, 2);
  assert.deepEqual(result, [0, 1, 2, 3, 4]);
  let settled = false;
  await assert.rejects(
    runAnalysisPool([0, 1], 2, async (item) => {
      if (item === 0) throw new Error("failed");
      await new Promise((resolve) => setTimeout(resolve, 5));
      settled = true;
    }),
  );
  assert(settled);
});

function fixture() {
  const job = {
    id: "11111111-1111-4111-8111-111111111111",
    owner: "owner",
    conversation_id: "conversation",
    status: "queued",
    custom_focus: "材料选择",
    run_id: null,
    summary: null,
  };
  const entries = [0, 1].map((position) => ({
    position,
    name: `专利${position}.pdf`,
    payload: {
      name: `专利${position}.pdf`,
      document: Buffer.from("test").toString("base64"),
    },
    prepared: null,
    analysis: null,
    stage: "等待处理",
    error: null,
  }));
  let failItem = true,
    failSummary = false,
    parseCalls = 0,
    readCalls = 0,
    summaryCalls = 0;
  let interruptStatus = null;
  const updates = [];
  const db = {
    none: async (sql, values = []) => {
      if (sql.includes("UPDATE mastra_agent.patent_analysis_job_items i")) {
        if (job.status !== "running" || job.run_id !== values[2]) return;
        const entry = entries[values[7]];
        entry.stage = values[3];
        entry.error = values[6];
        if (values[4]) entry.prepared = JSON.parse(values[4]);
        if (values[5]) entry.analysis = JSON.parse(values[5]);
      } else if (sql.includes("SET status=$4")) {
        if (job.status === "running" && job.run_id === values[2]) {
          job.status = values[3];
          job.error = values[4];
        }
      } else if (sql.includes("SET status='queued'")) {
        if (["failed", "timed_out", "cancelled"].includes(job.status))
          job.status = "queued";
      }
    },
    any: async () => structuredClone(entries),
    oneOrNone: async (sql, values) => {
      if (sql.includes("UPDATE mastra_agent.patent_analysis_job_items i")) {
        if (job.status !== "running" || job.run_id !== values[2]) return null;
        await db.none(sql, values);
        return { id: job.id };
      }
      if (sql.includes("SET stage='生成综合研判并复核'"))
        return job.status === "running" ? { id: job.id } : null;
      if (sql.startsWith("SELECT"))
        return values[1] === job.owner ? { ...job } : null;
      if (sql.includes("SET status='running'")) {
        if (job.status !== "queued" || values[1] !== job.owner) return null;
        job.status = "running";
        job.run_id = values[2];
        return { ...job };
      }
      if (sql.includes("SET status='completed'")) {
        if (job.status !== "running" || job.run_id !== values[2]) return null;
        job.status = "completed";
        job.summary = values[3] ? JSON.parse(values[3]) : null;
        return { id: job.id };
      }
      throw new Error(sql);
    },
  };
  const modules = {
    "next/server": { after() {} },
    "@/infrastructure/database/mastra-store": { mastraStore: { db } },
    "@/modules/conversations/server/service": {
      ensureConversationStorage: async () => {},
      updateConversation: async (...args) => updates.push(args),
    },
    "@/modules/disclosure/server/material-parser": {
      extractDisclosureMaterial: async () => {
        readCalls++;
        return "原始材料".repeat(30);
      },
    },
    "./services/parse/service": {
      patentParseRequestSchema: {
        parse: (input) => ({
          title: "",
          abstract: "",
          claims: "",
          drawings: "",
          ...input,
        }),
      },
      parsePatentContent: async (input, _figures, options) => {
        assert.equal(options.customFocus, "材料选择");
        parseCalls++;
        if (interruptStatus) job.status = interruptStatus;
        if (failItem && input.bibliographicData.includes("专利1"))
          throw new Error("model failed");
        return {
          result: { inventionName: "专利" },
          meta: { inputTextLength: 120 },
        };
      },
      summarizePatentAnalyses: async (analyses, sources, focus) => {
        assert.equal(focus, "材料选择");
        summaryCalls++;
        assert.equal(analyses.length, 2);
        assert.equal(sources.length, 2);
        if (failSummary) throw new Error("summary failed");
        return { overview: "汇总" };
      },
    },
  };
  // 相对依赖按被测模块解析，避免测试环境与服务别名不同。
  const path = require("node:path");
  const filename = path.resolve("src/modules/patents/server/analysis-jobs.ts");
  const exports = {};
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    {
      exports,
      Buffer,
      process,
      console: { error() {} },
      require: (name) =>
        modules[name] ||
        require(
          name.startsWith(".")
            ? path.resolve(path.dirname(filename), name)
            : name,
        ),
    },
  );
  return {
    api: exports,
    job,
    entries,
    updates,
    counts: () => ({ parseCalls, readCalls, summaryCalls }),
    itemSuccess: () => {
      failItem = false;
    },
    summaryFailure: (value) => {
      failSummary = value;
    },
    interrupt: (status) => {
      interruptStatus = status;
    },
  };
}

test("旧解析任务从著录信息恢复完整公开号，上传文件仍显示原文件名", async () => {
  const f = fixture();
  Object.assign(f.entries[0], {
    name: "224582269",
    payload: { number: "224582269" },
    prepared: { input: { bibliographicData: "公开号：224582269；类型：U；申请人：示例" } },
    analysis: { fileName: "224582269" },
  });
  const view = await f.api.getAnalysisJob("owner", f.job.id);
  assert.equal(view.items[0].name, "CN224582269U");
  assert.equal(view.data.analyses[0].fileName, "CN224582269U");
  assert.equal(view.items[1].name, "专利1.pdf");
});

test("失败重试跳过完成项并复用已提取正文，任务不绑定原始请求", async () => {
  assert.equal(PATENT_JOB_TIMEOUT_MS, 300000);
  const f = fixture();
  await f.api.runAnalysisJob("owner", f.job.id);
  assert.equal(f.job.status, "failed");
  assert(f.entries[0].analysis);
  assert(f.entries[1].prepared);
  f.itemSuccess();
  await f.api.retryAnalysisJob("owner", f.job.id);
  await f.api.runAnalysisJob("owner", f.job.id);
  assert.equal(f.job.status, "completed");
  assert.deepEqual(f.counts(), {
    parseCalls: 3,
    readCalls: 2,
    summaryCalls: 1,
  });
  const view = await f.api.getAnalysisJob("owner", f.job.id);
  assert.equal(view.completed, 2);
  assert(!JSON.stringify(view).includes("document"));
  assert(!JSON.stringify(view).includes("原始材料"));
  assert.equal(await f.api.getAnalysisJob("another-owner", f.job.id), null);
});
test("综合研判失败后重试只执行研判，不重复文件读取和单篇模型调用", async () => {
  const f = fixture();
  f.itemSuccess();
  f.summaryFailure(true);
  await f.api.runAnalysisJob("owner", f.job.id);
  assert.equal(f.job.status, "failed");
  f.summaryFailure(false);
  await f.api.retryAnalysisJob("owner", f.job.id);
  await f.api.runAnalysisJob("owner", f.job.id);
  assert.equal(f.job.status, "completed");
  assert.deepEqual(f.counts(), {
    parseCalls: 2,
    readCalls: 2,
    summaryCalls: 2,
  });
});
test("重复调度已完成任务不会再次解析", async () => {
  const f = fixture();
  f.itemSuccess();
  await f.api.runAnalysisJob("owner", f.job.id);
  await f.api.runAnalysisJob("owner", f.job.id);
  assert.deepEqual(f.counts(), {
    parseCalls: 2,
    readCalls: 2,
    summaryCalls: 1,
  });
});

test("取消或超时后迟到的模型响应不能覆盖检查点及任务状态", async () => {
  for (const status of ["cancelled", "timed_out"]) {
    const f = fixture();
    f.itemSuccess();
    f.interrupt(status);
    await f.api.runAnalysisJob("owner", f.job.id);
    assert.equal(f.job.status, status);
    assert(f.entries.every((entry) => !entry.analysis));
    assert.equal(f.counts().summaryCalls, 0);
  }
});
