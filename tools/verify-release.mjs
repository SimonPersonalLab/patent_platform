import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";

// 只对构建成功的当前版本验收，避免误测上一次遗留的 .next。
const checks = [];
const run = (name, ...args) => {
  const start = Date.now();
  const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1" };
  // 模拟套件不应读取现场的连接信息，否则会绕过桩服务并误用实际业务数据。
  if (name === "test" || name === "test:database:workflows") {
    for (const key of Object.keys(env)) {
      if (/^(CNIPA_PG_|OPENSEARCH_|REDIS_|MINIO_|POSTGRES_|MASTRA_DATABASE_URL$|PG(HOST|PORT|USER|PASSWORD|DATABASE)$)/.test(key)) delete env[key];
    }
  }
  const { status, error } = spawnSync(process.execPath, [process.env.npm_execpath, ...args], {
    stdio: "inherit", env,
  });
  if (error) console.error(error.message);
  checks.push({ name, status: status === 0 ? "passed" : "failed", seconds: Math.round((Date.now() - start) / 1000) });
  return status === 0;
};
if (!process.env.npm_execpath) throw new Error("请使用 pnpm verify:release 启动");
for (const script of ["typecheck", "lint", "test", "test:database:workflows"]) run(script, "run", script);
if (existsSync(".env") || process.env.MASTRA_DATABASE_URL || process.env.POSTGRES_HOST) {
  run("test:database:isolated", "run", "test:database:isolated");
} else {
  checks.push({ name: "test:database:isolated", status: "skipped", reason: "缺少本机数据库配置" });
}
if (run("build", "run", "build")) {
  run("standalone + browser", "run", "test:standalone", "--browser");
} else {
  checks.push({ name: "standalone + browser", status: "skipped", reason: "生产构建失败" });
}
console.table(checks);
mkdirSync("output", { recursive: true });
writeFileSync("output/release-checks.json", JSON.stringify(checks, null, 2) + "\n");
if (checks.some(check => check.status !== "passed")) process.exitCode = 1;
