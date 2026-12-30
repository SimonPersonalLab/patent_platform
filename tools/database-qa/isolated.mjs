import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";

const root = process.cwd();
const standalone = process.argv.includes("--standalone");
const realModel = standalone && process.argv.includes("--real-model");
const runtime = standalone && process.argv.includes("--runtime");
if (runtime && (!process.env.PATENT_QA_RUNTIME || realModel))
  throw new Error("--runtime 需要指定解压目录 PATENT_QA_RUNTIME，仅支持本机模拟验收");
if (existsSync(".env")) process.loadEnvFile(".env");
const env = process.env;
const id = "patent_qa_" + randomBytes(7).toString("hex");
const base = env.MASTRA_DATABASE_URL
  ? new URL(env.MASTRA_DATABASE_URL)
  : new URL("postgresql://localhost");
if (!env.MASTRA_DATABASE_URL) {
  base.hostname = env.POSTGRES_HOST || "localhost";
  base.port = env.POSTGRES_PORT || "5432";
  base.username = env.POSTGRES_USER || "";
  base.password = env.POSTGRES_PASSWORD || "";
  base.pathname = "/" + (env.POSTGRES_DB || "postgres");
}
if (!["localhost", "127.0.0.1", "[::1]"].includes(base.hostname))
  throw new Error("隔离测试仅允许在本机 PostgreSQL 创建临时数据库");
const database = new URL(base);
database.pathname = "/" + id;
const db = new Client({
  connectionString: base.toString(),
  connectionTimeoutMillis: 5000,
});
const scratch = mkdtempSync(join(tmpdir(), "patent-database-qa-"));
let server;
let runner;
let serverExit;
let vision;
let created = false;
let active = true;
const signal = new AbortController();
const logPath = resolve(
  env.PATENT_QA_SERVER_LOG || (realModel ? "output/database-qa/real-model.log" :
    standalone ? "output/database-qa/standalone.log" : "output/database-qa/isolated-server.log"),
);
console.log("隔离实例日志", logPath);
mkdirSync(dirname(logPath), { recursive: true });
const log = openSync(logPath, "w", 0o600);

const cleanupSignals = ["SIGINT", "SIGTERM"];
const interrupt = () => {
  active = false;
  signal.abort();
  runner?.kill("SIGTERM");
  stopServer();
};
for (const name of cleanupSignals) process.once(name, interrupt);

async function freePort() {
  const listener = createServer();
  await new Promise((resolve, reject) =>
    listener.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const { port } = listener.address();
  await new Promise((resolve, reject) =>
    listener.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}
const closed = (child) =>
  new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code));
  });

try {
  await db.connect();
  await db.query('CREATE DATABASE "' + id + '"');
  created = true;
  if (standalone) {
    const { stageRelease, stageRuntime, mockVision } = await import("./standalone.mjs");
    if (runtime) stageRuntime(env.PATENT_QA_RUNTIME, scratch);
    else stageRelease(scratch);
    vision = realModel ? await (await import("./model-gateway.mjs")).modelGateway(env) : await mockVision();
  } else {
    stageDevelopment();
  }
  const port = await freePort();
  const url = "http://127.0.0.1:" + port;
  const settings = Object.fromEntries(
    Object.entries(env).filter(([name]) => realModel || runtime ? /^(PATH|TMPDIR|TEMP|TMP|SystemRoot)$/i.test(name) :
      /^(CNIPA_PG_|MINIO_|OPENSEARCH_|REDIS_URL$|IPC_REDIS_KEY$|PATH$|TMPDIR$|SystemRoot$)/.test(
        name,
      ),
    ),
  );
  const modelPort = await freePort();
  Object.assign(settings, {
    MASTRA_DATABASE_URL: database.toString(),
    NODE_ENV: standalone ? "production" : "development",
    NEXT_TELEMETRY_DISABLED: "1",
    ANONYMOUS_COOKIE_SECURE: "false",
    PATENT_VECTOR_SEARCH_ENABLED: "false",
    QA_RAG_ENABLED: "false",
    OPENAI_API_KEY: "local-test",
    OPENAI_CHAT_MODEL: "test",
    OPENAI_BASE_URL: "http://127.0.0.1:" + modelPort + "/v1",
  });
  if (standalone) Object.assign(settings, {
    HOSTNAME: "127.0.0.1", PORT: String(port),
    ...(realModel ? vision.settings : {
      OPENAI_VISION_URL: "http://127.0.0.1:" + vision.address().port + "/v1",
      OPENAI_VISION_MODEL: "test-vision", OPENAI_VISION_API_KEY: "local-test",
    }),
  });
  server = spawn(
    process.execPath,
    standalone ? ["server.js"] : [
      join(root, "node_modules/next/dist/bin/next"),
      "dev",
      "--webpack",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      cwd: scratch,
      env: settings,
      stdio: ["ignore", log, log],
      detached: process.platform !== "win32",
    },
  );
  serverExit = closed(server);
  serverExit.catch(() => {});
  const started = Date.now();
  let ready = false;
  while (active && server.exitCode === null && Date.now() - started < 90000) {
    try {
      const response = await fetch(url + "/api/agent/conversations", {
        signal: AbortSignal.any([signal.signal, AbortSignal.timeout(30000)]),
      });
      await response.arrayBuffer();
      if (response.ok) {
        ready = true;
        break;
      }
    } catch (error) {
      if (signal.signal.aborted) throw error;
    }
    await delay(500, undefined, { signal: signal.signal });
  }
  if (!ready) throw new Error("隔离应用未就绪，请查看隔离实例日志");
  let textCalls;
  if (standalone) {
    const { checkUploads } = await import("./standalone.mjs");
    await checkUploads(url, vision, realModel ? 140000 : 30000);
    if (realModel) {
      const { checkSearchModels } = await import("./model-gateway.mjs");
      await checkSearchModels(url, vision);
      textCalls = vision.textCalls;
    }
  }
  runner = spawn(
    process.execPath,
    realModel ? [
      "--test", "--test-timeout=600000", "--test-name-pattern=^真实模型与文件",
      "tests/disclosure/disclosure-agent.test.cjs",
    ] : standalone ? [
      "--test", "--test-concurrency=2", "--test-timeout=150000",
      "tests/disclosure/disclosure-agent.test.cjs",
      "tests/disclosure/disclosure-history-title.test.cjs",
      ...(process.argv.includes("--browser") ? ["tests/**/*.browser.cjs"] : []),
    ] : [
      join(root, "tools/database-qa/run.mjs"),
      "--isolated-writes",
      ...process.argv.slice(2),
    ],
    {
      cwd: root,
      env: realModel ? {
        PATH: env.PATH, SystemRoot: env.SystemRoot, DISCLOSURE_TEST_URL: url, DISCLOSURE_MODEL_TEST: "1",
      } : standalone ? {
        ...env, REPORT_TEST_BASE_URL: url, PATENT_TEST_BASE_URL: url, DISCLOSURE_TEST_URL: url, PATENT_TEST_STANDALONE: "1",
        DISCLOSURE_TITLE_DB_TEST: "1", MASTRA_DATABASE_URL: database.toString(), DISCLOSURE_MODEL_TEST: "",
      } : {
        ...env,
        PATENT_QA_ISOLATED_APP_URL: url,
        PATENT_QA_AGENT_DATABASE_URL: database.toString(),
      },
      stdio: "inherit",
    },
  );
  process.exitCode = (await closed(runner)) ?? 1;
  if (realModel && !process.exitCode && vision.textCalls <= textCalls)
    throw new Error("交底书流程未调用真实文字模型");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  vision?.close();
  stopServer();
  await serverExit?.catch(() => {});
  try {
    if (created) await db.query('DROP DATABASE "' + id + '" WITH (FORCE)');
  } catch (error) {
    console.error("临时数据库清理失败", id, error.code || error.name);
    process.exitCode = 1;
  } finally {
    await db.end();
    closeSync(log);
    rmSync(scratch, { recursive: true, force: true });
    for (const name of cleanupSignals) process.removeListener(name, interrupt);
  }
}

function stageDevelopment() {
  for (const entry of [
    "app",
    "src",
    "tests-ui",
    "public",
    "assets",
    "instrumentation.ts",
    "package.json",
    "pnpm-lock.yaml",
    "tsconfig.json",
    "postcss.config.mjs",
    "next.config.mjs",
  ]) {
    cpSync(join(root, entry), join(scratch, entry), { recursive: true });
  }
  symlinkSync(
    join(root, "node_modules"),
    join(scratch, "node_modules"),
    "junction",
  );
}

function stopServer() {
  if (!server?.pid || server.exitCode !== null || server.signalCode !== null)
    return;
  try {
    if (process.platform === "win32") server.kill("SIGTERM");
    else process.kill(-server.pid, "SIGTERM");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}
