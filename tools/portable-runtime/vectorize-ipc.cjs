const { registerHooks } = require("node:module");
const { parseEnv } = require("node:util");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "../..");
const source = path.join(root, "src");
function loadEnvironment(appRoot = root) {
  const config = {}, sources = {};
  for (const filename of [".env", ".env.local"]) {
    const file = path.join(appRoot, filename);
    if (!fs.existsSync(file)) continue;
    const parsed = parseEnv(fs.readFileSync(file, "utf8"));
    for (const key of Object.keys(parsed)) sources[key] = filename;
    Object.assign(config, parsed);
  }
  for (const [key, value] of Object.entries(config)) {
    if (process.env[key] === undefined) process.env[key] = value;
    else sources[key] = "系统环境";
  }
  return sources;
}

function installResolution(appRoot = root) {
  const portableLinks = path.join(appRoot, "portable-links.json");
  if (fs.existsSync(portableLinks)) {
    const { installPortableResolution } = require(path.join(appRoot, "resolve-links.cjs"));
    const mapping = JSON.parse(fs.readFileSync(portableLinks, "utf8"));
    installPortableResolution(appRoot, mapping.aliases, mapping.optionalPackages);
  }
  return registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/"))
      return nextResolve(pathToFileURL(path.join(source, specifier.slice(2) + ".ts")).href, context);
    if (context.parentURL?.endsWith(".ts") && specifier.startsWith(".") && !path.extname(specifier))
      return nextResolve(specifier + ".ts", context);
    return nextResolve(specifier, context);
  },
  });
}

async function main() {
  let hooks;
  try {
    if (!registerHooks || !parseEnv) throw new Error("请使用 Node.js 24 或便携包内置的 Node。");
    if (!process.argv.includes("--check-runtime")) {
      loadEnvironment();
      process.env.IPC_OFFLINE_VECTOR_BUILD = "1";
    }
    hooks = installResolution();
    const { prebuildIpcVectors, checkIpcVectors } = await import(pathToFileURL(path.join(source,
      "modules/patent-search/server/ipc/recommendation.ts")).href);
    if (process.argv.includes("--check-runtime")) {
      console.log("IPC 构建入口及依赖加载成功。");
      return;
    }
    if (process.argv.includes("--check-vectors")) {
      const { ready, total } = await checkIpcVectors();
      console.log(`当前配置匹配的 Redis IPC 向量：${ready}/${total}。`);
      if (ready !== total) process.exitCode = 2;
      return;
    }
    console.log("正在构建 IPC 向量。所有向量就绪后会替换 Redis 中的旧向量。");
    const count = await prebuildIpcVectors();
    console.log(`IPC 向量已替换，共 ${count} 条。`);
  } catch (error) {
    const message = String(error?.message || "");
    const code = error?.diagnosticCode || error?.code;
    const detail = code === "IPC_REDIS_TIMEOUT"
      ? "[IPC_REDIS_TIMEOUT] Redis 字典读取超时。请确认 Redis 已完成加载且 REDIS_URL 指向目标实例。构建允许单次 Redis 命令等待 30 秒、完整扫描等待 5 分钟。"
      : /^IPC_[A-Z_]+$/.test(code) ? `[${code}]`
      : /^(请配置 |请使用 Node|IPC 向量键)/.test(message) ? message
      : /^(ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ERR_PACKAGE_PATH_NOT_EXPORTED)$/.test(code) ? `[${code}] 项目源码或依赖无法加载，请确认更新包覆盖到便携版的 app 目录。`
      : /NOPERM|NOAUTH|WRONGPASS/i.test(message) ? "Redis 拒绝构建命令，请检查账号与向量键的读写权限。"
      : /CROSSSLOT/i.test(message) ? "Redis 集群拒绝跨槽替换，请检查向量键配置。"
      : /wrong number of arguments.*(?:hset|hmset)/i.test(message) ? "Redis 拒绝哈希批量写入命令，请核对 Redis 版本。"
      : /OOM|maxmemory/i.test(message) ? "Redis 内存不足，无法同时保存原向量和构建中的临时向量。"
      : /MISCONF/i.test(message) ? "Redis 持久化失败后禁止写入，请查看 Redis 控制台中的磁盘或持久化错误。"
      : /READONLY/i.test(message) ? "当前 Redis 节点只读，请检查 REDIS_URL 是否连接到可写节点。"
      : /WRONGTYPE/i.test(message) ? "配置的 Redis 向量键类型不正确，IPC 向量需要 Hash。"
      : /unknown command.*(?:eval|rename|persist|hmset)/i.test(message) ? "Redis 不支持或禁用了向量替换所需的命令。"
      : /IPC staged vector count mismatch/.test(message) ? "Redis 临时向量条数校验失败。"
      : /^(TypeError|SyntaxError|RangeError)$/.test(error?.name) ? `[${error.name}] 构建运行时异常，请核对 Node 版本及源码版本。`
      : "构建运行时异常，请检查 Redis 写入和部署环境。";
    console.error("IPC 向量化未完成。", detail);
    process.exitCode = 1;
  } finally {
    hooks?.deregister();
    // Redis 连接供批处理复用，任务结束后释放。
    process.exit(process.exitCode || 0);
  }
}

module.exports = { loadEnvironment, installResolution };
if (require.main === module) void main();
