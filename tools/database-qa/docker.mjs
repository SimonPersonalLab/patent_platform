import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { checkUploads } from "./standalone.mjs";

const id = "patent-qa-" + randomBytes(6).toString("hex");
const image = id + ":local";
const password = randomBytes(24).toString("hex");
const cleanup = [];
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", timeout: 90000 }).trim();
function start(name, args, env = {}) {
  const container = id + "-" + name;
  execFileSync("docker", ["create", "--network", id, "--network-alias", name, "--name", container,
    ...Object.keys(env).flatMap(key => ["-e", key]), ...args], { env: { ...process.env, ...env }, stdio: "inherit" });
  cleanup.push(["rm", "-fv", container]);
  docker("start", container);
  return container;
}

async function ready(name, probe) {
  for (let n = 0; n < 90; n++) {
    if (docker("inspect", "-f", "{{.State.Running}}", name) !== "true") break;
    if (await probe()) return;
    await delay(1000);
  }
  throw new Error(name + " 未就绪");
}

try {
  execFileSync("docker", ["build", "-t", image, "."], { stdio: "inherit" });
  cleanup.push(["image", "rm", image]);
  assert.equal(docker("image", "inspect", "-f", "{{.Os}}", image), "linux");
  docker("network", "create", id);
  cleanup.push(["network", "rm", id]);
  const db = start("db", ["postgres:17-alpine"], { POSTGRES_PASSWORD: password });
  await ready(db, () => spawnSync("docker", ["exec", db, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]).status === 0);

  // 只在专用网络中提供模拟服务，不发布数据库或视觉服务端口。
  const fixture = readFileSync(new URL("./vision-fixture.mjs", import.meta.url), "utf8");
  const vision = start("vision", [image, "node", "--input-type=module", "-e",
    fixture + '\nconst server = await mockVision(8080, "0.0.0.0"); server.on("image", () => console.log("received-jpeg"));']);
  const app = start("app", ["-p", "127.0.0.1::3000", image], {
    MASTRA_DATABASE_URL: "postgresql://postgres:" + password + "@db:5432/postgres",
    HOSTNAME: "0.0.0.0", ANONYMOUS_COOKIE_SECURE: "false", NEXT_TELEMETRY_DISABLED: "1",
    OPENAI_API_KEY: "local-test", OPENAI_CHAT_MODEL: "test", OPENAI_BASE_URL: "http://127.0.0.1:1/v1",
    OPENAI_VISION_MODEL: "test-vision", OPENAI_VISION_API_KEY: "local-test", OPENAI_VISION_URL: "http://vision:8080/v1",
    QA_RAG_ENABLED: "false", PATENT_VECTOR_SEARCH_ENABLED: "false",
  });
  const address = docker("port", app, "3000/tcp");
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  const base = "http://" + address;
  await ready(app, async () => {
    try {
      const response = await fetch(base + "/api/agent/conversations", { signal: AbortSignal.timeout(5000) });
      await response.arrayBuffer();
      return response.ok;
    } catch { return false; }
  });
  const page = await fetch(base, { signal: AbortSignal.timeout(30000) });
  assert.ok(page.ok);
  assert.match(await page.text(), /_next\/static/);
  console.log("PASS Linux 容器启动与首页", docker("exec", app, "node", "-p", "process.arch"));
  await checkUploads(base, { get receivedImage() { return docker("logs", vision).includes("received-jpeg"); } });
  execFileSync(process.execPath, ["--test", "--test-name-pattern=^本地接口", "tests/disclosure/disclosure-agent.test.cjs"],
    { stdio: "inherit", env: { ...process.env, DISCLOSURE_MODEL_TEST: "", DISCLOSURE_TEST_URL: base } });
} finally {
  for (const args of cleanup.reverse()) {
    try { docker(...args); } catch {
      console.error("临时 Docker 资源清理失败", args.at(-1));
      process.exitCode = 1;
    }
  }
}
