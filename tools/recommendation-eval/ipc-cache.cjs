// 建库时按批次保存断点。只有全部完成后，重建入口才开始写 Redis 临时键。
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { atomic } = require("./report.cjs");
const { hash } = require("./samples.cjs");

const batchSize = 16;
const digest = (id, data) => createHash("sha256").update(id).update(data).digest();

// 部分内网网关限制单次输入条数。拆分仍只访问当前配置的同一个模型。
async function embedBatch(ipc, texts) {
  try { return await ipc.embed(texts); }
  catch (error) {
    if (texts.length <= 1 || ![400, 413, 422].includes(error.httpStatus)) throw error;
    const mid = Math.ceil(texts.length / 2);
    const left = await embedBatch(ipc, texts.slice(0, mid));
    const right = await embedBatch(ipc, texts.slice(mid));
    return [...left, ...right];
  }
}

function readBatch({ file, id, rows }) {
  let bytes;
  try { bytes = fs.readFileSync(file); }
  catch (error) {
    if (error.code === "ENOENT") return;
    throw Error("无法读取本机 IPC 缓存，请检查目录权限。");
  }
  const payload = bytes.subarray(32);
  const size = payload.length / (rows.length * 4);
  if (!Number.isInteger(size) || size < 1 || !digest(id, payload).equals(bytes.subarray(0, 32))) return;
  const data = new Float32Array(payload.buffer, payload.byteOffset, payload.length / 4);
  return rows.map((_, i) => data.subarray(i * size, (i + 1) * size));
}

async function localIndex({ ipc, catalog, dir, checkOnly, confirmBuild, notify }) {
  const folder = path.join(dir, "ipc-cache");
  const entries = [...catalog].sort((a, b) => a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
  const fields = ipc.ipcVectorFields(entries, process.env);
  if (fields.length !== entries.length) throw Error("请配置当前评测所用的向量模型和地址。");
  const vectors = new Map(), pending = [], checkpoints = [];
  let dimension = 0, ready = 0;
  function add({ rows, file }, batch) {
    dimension ||= batch[0].length;
    if (batch.some(vector => vector.length !== dimension))
      throw Error("向量维度变化。请确认内部模型版本，更新 PATENT_EMBEDDING_VERSION 后重试。");
    if (!checkOnly) {
      checkpoints.push(file);
      rows.forEach((row, i) => vectors.set(row.code, { text: row.text, vector: batch[i] }));
    }
    ready += rows.length;
  }
  const exists = fs.existsSync(folder);
  for (let offset = 0; offset < entries.length; offset += batchSize) {
    const id = hash("ipc-f32-v1:" + fields.slice(offset, offset + batchSize).join(""));
    const item = { rows: entries.slice(offset, offset + batchSize), id, file: path.join(folder, id + ".bin") };
    const cached = exists && readBatch(item);
    if (cached) add(item, cached);
    else pending.push(item);
  }
  const total = catalog.length;
  notify(ready, total);
  if (pending.length) {
    if (checkOnly || !confirmBuild || !await confirmBuild(total - ready)) return;
    fs.mkdirSync(folder, { recursive: true });
    let saved = ready;
    const old = process.env.IPC_OFFLINE_VECTOR_BUILD;
    process.env.IPC_OFFLINE_VECTOR_BUILD = "1";
    try {
      for (const [i, item] of pending.entries()) {
        const result = await embedBatch(ipc, item.rows.map(row => row.text));
        const batch = result?.map(ipc.unitVector);
        if (batch?.length !== item.rows.length || batch.some(vector => !vector))
          throw Error("内部向量服务返回了无效数据，请核对接口格式。");
        add(item, batch);
        const payload = Buffer.concat(batch.map(v => Buffer.from(v.buffer, v.byteOffset, v.byteLength)));
        atomic(item.file, Buffer.concat([digest(item.id, payload), payload]));
        saved = ready;
        if (i === 0) console.log("每条向量 " + dimension + " 维，完整本机缓存约 " + Math.ceil(total * dimension * 4 / 1048576) + " MiB。");
        if (i % 10 === 0 || ready === total) console.log("已保存 IPC 向量 " + ready + "/" + total);
      }
    } catch (error) {
      notify(saved, total, error.diagnosticCode || error.code || "IPC_CACHE_BUILD_FAILED");
      console.error("构建中断。已保存的批次可复用，修复后再次双击 rebuild-ipc-vectors.cmd 继续。");
      if (error.code === "ENOSPC") throw Error("可用磁盘空间不足。");
      throw error;
    } finally {
      if (old === undefined) delete process.env.IPC_OFFLINE_VECTOR_BUILD;
      else process.env.IPC_OFFLINE_VECTOR_BUILD = old;
    }
    notify(ready, total);
  }
  // 只移除本次用到的批次，包括从断点复用的批次。其他模型或未完成任务的文件不能递归删除。
  function clearCheckpoints() {
    let failed = 0;
    for (const file of checkpoints) {
      try { fs.unlinkSync(file); }
      catch (error) { if (error.code !== "ENOENT") failed++; }
    }
    try { fs.rmdirSync(folder); }
    catch (error) {
      if (!["ENOENT","ENOTEMPTY","EEXIST"].includes(error.code))
        console.warn("缓存目录无法移除，请检查 ipc-cache 目录权限。");
    }
    if (failed) console.warn("有 " + failed + " 个断点文件未能清理，请检查文件占用和目录权限。");
    else console.log("本轮 IPC 向量断点缓存已清理。");
  }
  return { catalog, vectors, clearCheckpoints };
}

module.exports = { localIndex };
