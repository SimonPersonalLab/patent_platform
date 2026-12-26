const path = require("node:path");
const { atomic } = require("./report.cjs");
const { hash } = require("./samples.cjs");

const label = value => /^[\w.{}:-]{1,120}$/.test(value) ? value : "已设置（已隐藏）";
const versionName = version => version === undefined ? "未设置" : version === "" ? "空字符串" : label(version);

// 原始服务地址、认证信息、字典文本和向量均不写入诊断文件。
function describeConfig(env, sources) {
  const origin = key => sources[key] || (env[key] === undefined ? "默认" : "系统环境");
  const model = env.PATENT_EMBEDDING_MODEL ? "PATENT_EMBEDDING_MODEL" : "OPENAI_EMBEDDING_MODEL";
  const base = env.PATENT_EMBEDDING_BASE_URL ? "PATENT_EMBEDDING_BASE_URL" : "OPENAI_EMBEDDING_BASE_URL";
  let db = "未知";
  try {
    const url = new URL(env.REDIS_URL);
    const index = url.searchParams.get("db") ?? (url.pathname.slice(1) || "0");
    if (/^\d+$/.test(index)) db = index;
  } catch { /* 连接串仅用于本机连接，不能原样打印 */ }
  return [
    "Redis 库号 " + db + "，REDIS_URL 来自" + origin("REDIS_URL"),
    "IPC_REDIS_KEY=" + label(env.IPC_REDIS_KEY || "classifications:ipc") + "（" + origin("IPC_REDIS_KEY") + "）",
    "IPC_REDIS_VECTOR_KEY=" + label(env.IPC_REDIS_VECTOR_KEY.trim()) + "（" + origin("IPC_REDIS_VECTOR_KEY") + "）",
    model + "=" + label(env[model]) + "（" + origin(model) + "）",
    base + " 地址指纹 " + hash(env[base].replace(/\/+$/, "")).slice(0, 12) + "（" + origin(base) + "）",
    "PATENT_EMBEDDING_VERSION=" + versionName(env.PATENT_EMBEDDING_VERSION) + "（" + origin("PATENT_EMBEDDING_VERSION") + "）",
  ];
}

// 只在用户指定的 Redis 键内试读少量字段。命中只能作为核对线索，不能切换模型或代替完整校验。
async function probe({ env, store, catalog, ipc }) {
  const sample = [0, .25, .5, .75, 1].map(p => catalog[Math.floor(p * (catalog.length - 1))]);
  const entries = [...new Set(sample)];
  const variants = new Map();
  function add(changes, description) {
    const fields = ipc.ipcVectorFields(entries, { ...env, ...changes });
    if (fields.length && !variants.has(fields[0])) variants.set(fields[0], { fields, description });
  }
  add({}, "当前配置");
  const model = env.PATENT_EMBEDDING_MODEL || env.OPENAI_EMBEDDING_MODEL;
  for (const version of [undefined, "", model]) {
    add({ PATENT_EMBEDDING_VERSION: version }, "PATENT_EMBEDDING_VERSION 为" + versionName(version));
  }
  const base = env.PATENT_EMBEDDING_BASE_URL || env.OPENAI_EMBEDDING_BASE_URL;
  if (env.OPENAI_EMBEDDING_BASE_URL && env.OPENAI_EMBEDDING_MODEL) {
    add({ PATENT_EMBEDDING_BASE_URL: "", PATENT_EMBEDDING_MODEL: "" }, "OPENAI_EMBEDDING_* 中的地址和模型");
  }
  const alias = base.replace(/^(https?:\/\/)(localhost|127\.0\.0\.1)(?=[:/]|$)/i,
    (_, protocol, host) => protocol + (host.toLowerCase() === "localhost" ? "127.0.0.1" : "localhost"));
  if (alias !== base) add({ PATENT_EMBEDDING_BASE_URL: alias }, "localhost 与 127.0.0.1 的另一种写法");
  const results = [];
  for (const { fields, description } of variants.values()) {
    const hits = (await store.redis.hmget(store.key, ...fields)).filter(value => value != null).length;
    if (hits) results.push(description === "当前配置"
      ? "抽查命中了当前配置的字段，但值无效。请核对向量数据格式。"
      : "抽查发现匹配字段（" + hits + "/" + entries.length + "）：" + description + "。请先核实原建库配置。");
  }
  return results;
}

async function inspectIpc({ ipc, redisModule, checkOnly, index, population, sample, sources, dir }) {
  const env = process.env;
  if (!ipc.unitVector || !ipc.ipcVectorFields) throw Error("诊断补丁不完整，请将 src 和 tools 一并解压到项目目录。");
  const store = redisModule.ipcVectorStore();
  const file = path.join(dir, "ipc-check.txt");
  const header = [
    "IPC 向量检查  " + new Date().toISOString(),
    "文本索引 " + label(index) + "，共 " + population + " 篇" + (sample ? "（样本库）" : ""),
    ...describeConfig(env, sources),
  ];
  const write = lines => {
    const report = [...header, ...lines].join("\r\n");
    console.log(report);
    atomic(file, "\ufeff" + report + "\r\n");
    console.log("诊断文件已保存到 output\\recommendation-eval\\ipc-check.txt");
  };
  let stored;
  try { stored = await store.redis.hlen(store.key); }
  catch (error) {
    if (/WRONGTYPE/i.test(error.message)) {
      write(["[IPC_REDIS_TYPE] 当前 IPC_REDIS_VECTOR_KEY 所指向的键类型错误，需要 Redis Hash。请核对键名。"]);
      throw Error("IPC 向量键类型错误。");
    }
    // 部分只读账号只允许 HSCAN 和 HMGET。继续用实际匹配数判断。
  }
  let catalog, status;
  try {
    catalog = await redisModule.readIpcCatalog();
    if (stored === 0) status = { ready: 0, total: catalog.length };
    else if (checkOnly) status = await ipc.checkIpcVectors();
    else {
      await ipc.warmIpcIndex();
      status = ipc.ipcLoadStatus();
    }
  } catch (error) {
    const code = /^IPC_[A-Z_]+$/.test(error.diagnosticCode) ? error.diagnosticCode : "IPC_REDIS_READ_FAILED";
    write(["[" + code + "] 读取失败。请核查 Redis 连接、字典键和 HSCAN、HMGET 权限。"]);
    throw Error(code);
  }
  const lines = [
    "向量键内字段总数 " + (stored ?? "未知（无法执行 HLEN）"),
    "当前配置匹配的 IPC 向量 " + status.ready + "/" + status.total,
  ];
  if (!status.total || (status.failure && status.failure !== "IPC_VECTOR_INCOMPLETE")) {
    lines.push("[" + status.failure + "] 加载未完成，请先检查 Redis 连接、权限及超时。");
    write(lines);
    throw Error("IPC 加载失败，请查看 ipc-check.txt。");
  } else if (stored === 0) {
    lines.push("[IPC_KEY_EMPTY] 当前库的向量键不存在或为空。先核对 REDIS_URL 的库号及 IPC_REDIS_VECTOR_KEY。",
      "若已为当前模型建库，请指向对应的向量键。");
  } else if (!status.ready) {
    lines.push(stored > 0 ? "[IPC_NO_MATCH] 向量键已有数据，当前配置没有可用匹配。"
      : "[IPC_COUNT_UNKNOWN] 当前配置没有可用匹配，无法判断键是否为空。请核对 HLEN 权限。",
      "核对向量键、建库时的模型地址、模型名、版本和字典文本。请勿覆盖旧键。");
    if (stored > 0) {
      try { lines.push(...await probe({ env, store, catalog, ipc })); }
      catch { lines.push("无法抽查其他配置，请核对原建库记录。"); }
    }
  } else if (status.ready !== status.total) {
    lines.push("[IPC_PARTIAL] 仅部分向量匹配。请核对字典内容变化、向量版本或数据是否完整，保留原键。");
  } else {
    lines.push("[IPC_READY] IPC 字典和向量匹配完整。");
    write(lines);
    return status;
  }
  lines.push("确认使用本机连接的新模型后，请双击 rebuild-ipc-vectors.cmd 备份并重建，再重新复测。");
  write(lines);
  throw Error("IPC 未就绪，尚未开始评测。请查看 ipc-check.txt。");
}

module.exports = { inspectIpc, describeConfig };
