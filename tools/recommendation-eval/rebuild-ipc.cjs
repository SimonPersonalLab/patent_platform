const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { loadEnvironment, installResolution } = require("../portable-runtime/vectorize-ipc.cjs");
const { localIndex } = require("./ipc-cache.cjs");
const { describeConfig } = require("./ipc-check.cjs");
const { atomic } = require("./report.cjs");
const { hash } = require("./samples.cjs");

const dir = path.resolve(__dirname, "../../output/recommendation-eval");
const record = path.join(dir, "ipc-redis-backup.json");
const failure = message => Object.assign(Error(message), { safe: true });

// 先完成所有校验。两个 RENAME 在同一个 Redis 脚本中执行，旧键改名备份，不混入新模型。
const switchKeys = [
  "if redis.call('HLEN',KEYS[1]) ~= tonumber(ARGV[1]) then return redis.error_reply('IPC_STAGE_CHANGED') end",
  "if redis.call('HLEN',KEYS[2]) ~= tonumber(ARGV[2]) or redis.call('EXISTS',KEYS[3]) ~= 0 then return redis.error_reply('IPC_TARGET_CHANGED') end",
  "if ARGV[3] ~= '' and redis.call('HEXISTS',KEYS[2],ARGV[3]) == 0 then return redis.error_reply('IPC_TARGET_CHANGED') end",
  "redis.call('PERSIST',KEYS[1])",
  "if tonumber(ARGV[2]) > 0 then redis.call('RENAME',KEYS[2],KEYS[3]) end",
  "redis.call('RENAME',KEYS[1],KEYS[2])",
  "return 1",
].join("\n");

// 切换前固定候选名单，不能把在本轮切换之后才生成的备份删掉。
const backupId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
async function snapshotBackups(redis, key, staged) {
  const prefix = key + ":backup:";
  const pattern = prefix.replace(/[\\*?[\]]/g, "\\$&") + "*";
  const names = new Set();
  function include(name) {
    if (typeof name === "string" && name.startsWith(prefix) && backupId.test(name.slice(prefix.length))
      && name !== staged && name !== process.env.IPC_REDIS_KEY) names.add(name);
  }
  try {
    let cursor = "0";
    do {
      const [next, page] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 500);
      for (const name of page) include(name);
      cursor = next;
    } while (cursor !== "0");
  } catch {
    // 受限账号可能不允许 SCAN。此时仍能根据历次切换记录轮换本机创建的备份。
    console.warn("Redis 无法列出历史备份，仅清理本机记录中可识别的旧备份。");
    try {
      for (const file of fs.readdirSync(dir)) {
        if (file !== path.basename(record) && !/^ipc-switch-[0-9a-f-]{36}\.json$/.test(file)) continue;
        try {
          const old = JSON.parse(fs.readFileSync(path.join(dir,file),"utf8"));
          if (old.target === hash(key) && old.previous > 0) include(old.backup);
        } catch { /* 不使用损坏的记录 */ }
      }
    } catch { /* 无权读取目录时保留未识别的备份 */ }
  }
  return names;
}

// 旧版 Windows Redis 不支持 UNLINK，回退到 DEL。新备份缺失或已被回退使用时不再清理。
const retireBackup = [
  "if redis.call('HLEN',KEYS[1]) ~= tonumber(ARGV[1]) then return redis.error_reply('IPC_BACKUP_CHANGED') end",
  "if redis.call('TYPE',KEYS[2]).ok ~= 'hash' then return 0 end",
  "local result = redis.pcall('UNLINK',KEYS[2])",
  "if type(result) == 'table' and result.err then return redis.call('DEL',KEYS[2]) end",
  "return result",
].join("\n");

async function keepLatestBackup(redis, { backup, previous, older }) {
  if (!previous) return;
  let removed = 0;
  try {
    for (const name of older) {
      if (name !== backup) removed += await redis.eval(retireBackup,2,backup,name,previous);
    }
    console.log("已清理 " + removed + " 份更早的 IPC 向量备份。");
  } catch {
    console.warn("历史备份未能全部清理，请核对最近备份和 Redis 权限。");
  }
}

async function confirm(word) {
  if (!process.stdin.isTTY) throw failure("请在 Windows 命令提示符中交互运行。");
  const rl = require("node:readline/promises").createInterface({input:process.stdin,output:process.stdout});
  try { return (await rl.question("输入 " + word + " 确认，直接回车取消 > ")).trim() === word; }
  finally { rl.close(); }
}

async function checkCapacity(redis, bytes) {
  let info;
  try { info = await redis.info("memory"); }
  catch { info = ""; }
  const used = Number(info.match(/^used_memory:(\d+)/m)?.[1]);
  const max = Number(info.match(/^maxmemory:(\d+)/m)?.[1]);
  const estimate = Math.ceil(bytes * 1.3);
  console.log("含余量预计需额外 Redis 内存约 " + Math.ceil(estimate / 1048576) + " MiB，旧向量保留为备份。");
  if (max && max - used < estimate) throw failure("Redis 配额剩余空间不足，未开始写入。请先确认可用内存再重试。");
  if (!max) console.log("Redis 未报告内存上限，请确保服务器有足够的可用内存。");
}

async function stage(redis, key, fields, catalog, vectors, encode) {
  // 支持旧版 Windows Redis。每批回读和比较，不能仅凭 HLEN 判断向量是否可用。
  for (let i=0; i<fields.length; i+=20) {
    const names = fields.slice(i,i+20);
    const pairs = names.flatMap((field,j) => {
      const vector = vectors.get(catalog[i+j].code)?.vector;
      if (!vector?.length) throw failure("本机向量不完整，请重新运行重建。");
      return [field, encode(vector)];
    });
    if (!i) await checkCapacity(redis, Buffer.byteLength(pairs.join("")) / names.length * fields.length);
    const replies = await redis.pipeline().hmset(key,...pairs).expire(key,3600).hmget(key,...names).exec();
    for (const [err] of replies || []) if (err) throw err;
    const values = replies?.[2]?.[1];
    if (values?.length !== names.length || values.some((v,j) => v !== pairs[2*j+1]))
      throw failure("临时向量回读不一致，已停止切换。");
    const done = i + names.length;
    if (done % 1000 === 0 || done === fields.length) console.log("写入并校验 Redis 临时向量 " + done + "/" + fields.length);
  }
}

async function publish({redis, key, staged, count, previous, expectedField = "", field = ""}) {
  const older = previous ? await snapshotBackups(redis,key,staged) : new Set();
  const backup = key + ":backup:" + randomUUID();
  const details = { backup, target:hash(key), count, previous, field, time:new Date().toISOString() };
  // 先记录本轮备份位置，便于连接在切换瞬间中断时人工核对。
  const attempt = path.join(dir, "ipc-switch-" + randomUUID() + ".json");
  atomic(attempt,JSON.stringify(details,null,2));
  const res = await redis.multi().eval(switchKeys,3,staged,key,backup,count,previous,expectedField).exec();
  if (!res) throw failure("写入期间向量键或字典已变化，未切换。请检查其他建库任务。");
  if (res[0][0]) throw res[0][0];
  if (res[0][1] !== 1) throw failure("未收到切换确认，请先运行 check-recommendations.cmd。");
  if (previous) console.log("旧向量保留在 Redis 备份键 " + backup);
  atomic(record,JSON.stringify(details,null,2));
  return { backup, previous, older };
}

async function rebuild({ipc, redisModule, catalog, previous}) {
  const fields = ipc.ipcVectorFields(catalog, process.env);
  if (!fields.length || fields.length !== catalog.length) throw failure("向量模型配置无效。");
  const local = await localIndex({ipc, catalog, dir, confirmBuild:async()=>true,
    notify:(saved,total)=>console.log("本机已保存 " + saved + "/" + total + " 条 IPC 向量。")});
  // 断点可能来自之前的运行。用当前服务再次校验相同文本，避免同名模型发生变更。
  const first = local.vectors.get(catalog[0].code).vector;
  const probe = ipc.unitVector((await ipc.embed([catalog[0].text]))?.[0]);
  if (!probe || probe.length !== first.length || probe.reduce((v,x,i)=>v+x*first[i],0) < .995)
    throw failure("当前模型和断点向量不一致，请核对服务和 PATENT_EMBEDDING_VERSION，未切换。");
  const {redis,key} = redisModule.ipcVectorStore();
  const staged = key + ":build:" + randomUUID();
  let rotation;
  await redis.watch(key,process.env.IPC_REDIS_KEY || "classifications:ipc");
  try {
    const current = await redisModule.readIpcCatalog(true);
    const fresh = new Set(ipc.ipcVectorFields(current,process.env));
    if (fresh.size !== fields.length || fields.some(f=>!fresh.has(f)) || await redis.hlen(key) !== previous)
      throw failure("建库期间字典或旧向量已变化，未切换。请核查后重新运行。");
    await stage(redis,staged,fields,catalog,local.vectors,ipc.encodeIpcVector);
    rotation = await publish({redis,key,staged,count:fields.length,previous,field:fields[0]});
  } catch (error) {
    await redis.del(staged).catch(()=>{});
    throw error;
  } finally { await redis.unwatch().catch(()=>{}); }
  const status = await ipc.checkIpcVectors();
  if (status.ready !== status.total || status.total !== fields.length)
    throw failure("切换后校验未通过。请检查 ipc-redis-backup.json，必要时执行 --rollback。");
  await keepLatestBackup(redis,rotation);
  local.clearCheckpoints();
  console.log("重建成功。IPC 向量 " + status.ready + "/" + status.total + "。请重启平台，再双击 tune-recommendations.cmd。");
}

async function rollback({redis,key}) {
  if (!fs.existsSync(record)) throw failure("没有本机重建的备份记录。");
  const old = JSON.parse(fs.readFileSync(record,"utf8"));
  if (old.target !== hash(key) || !old.previous || !old.backup.startsWith(key + ":backup:") ||
      !/^[0-9a-f-]{36}$/.test(old.backup.slice((key + ":backup:").length)) ||
      await redis.hlen(old.backup) !== old.previous) throw failure("当前 Redis 中没有匹配的旧向量备份。");
  console.log("将恢复上次切换前的 " + old.previous + " 条记录，并为当前键另存备份。");
  if (!await confirm("ROLLBACK")) return;
  const rotation = await publish({redis,key,staged:old.backup,count:old.previous,previous:old.count,expectedField:old.field});
  if (await redis.hlen(key) !== old.previous) throw failure("回退后的向量条数不匹配，已保留历史备份。");
  await keepLatestBackup(redis,rotation);
  console.log("已恢复上次的 Redis 向量，请核对模型配置并重启平台。");
}

async function main(args) {
  if (args.length && !(args.length===1 && args[0]==="--rollback")) throw failure("仅支持无参数重建或 --rollback 回退。");
  const sources = loadEnvironment();
  process.env.IPC_OFFLINE_VECTOR_BUILD = "1";
  installResolution();
  const redisModule = await import("../../src/modules/patent-search/server/ipc/ipc-redis.ts");
  const ipc = await import("../../src/modules/patent-search/server/ipc/recommendation.ts");
  if (!ipc.ipcVectorFields || !ipc.unitVector) throw failure("请完整覆盖补丁中的 src 和 tools。");
  const store = redisModule.ipcVectorStore();
  if (!store) throw failure("请设置 IPC_REDIS_VECTOR_KEY。");
  if (args.length) return rollback(store);
  const env = process.env;
  const base = env.PATENT_EMBEDDING_BASE_URL || env.OPENAI_EMBEDDING_BASE_URL;
  const model = env.PATENT_EMBEDDING_MODEL || env.OPENAI_EMBEDDING_MODEL;
  if (!model || /^your-/i.test(model) || !/^https?:\/\//i.test(base)) throw failure("请配置本机的向量模型名和服务地址。");
  const catalog = await redisModule.readIpcCatalog();
  const previous = await store.redis.hlen(store.key);
  console.log(describeConfig(env,sources).join("\n"));
  console.log("本机向量服务",new URL(base).origin,"模型",model);
  const connection = new URL(env.REDIS_URL);
  console.log("Redis 目标",connection.hostname + ":" + (connection.port || "6379"));
  console.log("将使用该模型重建 " + catalog.length + " 条 IPC 字典向量。当前 Redis 向量键内有 " + previous + " 条记录。");
  console.log("请核对公司内网地址和 Redis 目标，预留本机磁盘和数 GB Redis 内存。会调用向量模型，可能产生费用。");
  console.log("复用本模型已完成的本机批次。新向量校验后会备份并切换当前 Redis 向量键，所有共用该键的平台都会受到影响。");
  console.log("切换并校验成功后，仅保留最近一份向量备份，清理本轮断点缓存。");
  if (!await confirm("BUILD")) { console.log("已取消，未调用模型或写入 Redis。"); return; }
  await rebuild({ipc,redisModule,catalog,previous});
}

module.exports = { rebuild, publish, stage };
if (require.main===module) {
  process.chdir(path.resolve(__dirname,"../.."));
  main(process.argv.slice(2)).then(()=>process.exit(0)).catch(error=>{
    const message = error.safe ? error.message : error.diagnosticCode ||
      (/OOM|maxmemory/i.test(error.message) ? "Redis 内存不足，请先核对容量。" :
       /NOPERM|NOAUTH|READONLY/i.test(error.message) ? "Redis 拒绝操作，请核查连接、写入、校验及切换权限。" :
       /IPC_TARGET_CHANGED|IPC_STAGE_CHANGED/i.test(error.message) ? "向量键已变化，已取消切换。" :
       "请核对补丁、Redis 和向量服务。先用 check-recommendations.cmd 核对当前状态。");
    console.error("未完成。",message);
    process.exit(1);
  });
}
