import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, rename, link, unlink, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { recordProcessSnapshot } from "@/infrastructure/observability/process-trace";
import { TASK_MODEL_ROUTING_VERSION } from "./task-model-config";

const scopes = new AsyncLocalStorage<string>();
export const withPreparationCheckpointScope = <T,>(scope: string, action: () => Promise<T>) => scopes.run(scope, action);
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function preparationModelIdentity() {
  return hash([TASK_MODEL_ROUTING_VERSION, process.env.AI_STRUCTURED_MODEL_SOURCE, process.env.OPENAI_PARSER_MODEL, process.env.OPENAI_PARSER_BASE_URL,
    process.env.OPENAI_MATERIAL_MODEL, process.env.OPENAI_MATERIAL_BASE_URL,
    process.env.OPENAI_CHAT_MODEL, process.env.OPENAI_BASE_URL, process.env.OPENAI_VISION_MODEL,
    process.env.OPENAI_VISION_URL, process.env.AI_STRUCTURED_OUTPUT_MODE, process.env.DEEPSEEK_JSON_THINKING,
    process.env.AI_TOOL_CALLING_MODE, process.env.AI_VISION_TOOL_CALLING_MODE, process.env.OPENAI_STRUCTURED_MODEL, process.env.OPENAI_STRUCTURED_BASE_URL, process.env.OPENAI_AGENT_MODEL, process.env.OPENAI_AGENT_BASE_URL, process.env.AI_TEXT_MODEL_FAMILY, process.env.AI_VISION_MODEL_FAMILY, process.env.AI_VISION_STRUCTURED_OUTPUT_MODE, process.env.QWEN_THINKING_MODE, process.env.QWEN_THINKING_PARAMETER, process.env.OPENAI_MODEL_KWARGS]);
}

/** 仅在用户作用域内复用已通过契约校验的阶段；文件名不暴露正文或用户标识。 */
export async function preparationCheckpoint<T>(stage: string, input: unknown, parse: (value: unknown) => T, action: () => Promise<T>,
  options: { scope?: string; directory?: string; reusable?: (value: T) => boolean; firstResultWins?: boolean } = {}): Promise<T> {
  const scope = options.scope || scopes.getStore();
  if (!scope) return action();
  // 缓存只在运行时生成，文件名来自哈希或下方严格过滤的目录项。
  const directory = options.directory || path.join(process.cwd(), "output", ".preparation-checkpoints");
  const cachePath = (base: string) => path.format({ dir: directory, base });
  const file = cachePath(`${hash(["checkpoint-v1", scope, stage, preparationModelIdentity(), input])}.json`);
  assertOperationActive();
  try {
    const saved = JSON.parse(await readFile(/* turbopackIgnore: true */ file, "utf8"));
    if (saved.expires > Date.now()) {
      const value = parse(saved.value);
      if (!options.reusable || options.reusable(value)) {
        assertOperationActive(); recordProcessSnapshot(`preparation.checkpoint.${stage}.hit`, { inputHash: path.basename(file, ".json") }); return value;
      }
    }
  } catch { /* 缓存不可用时照常执行，不掩盖模型错误。 */ }
  assertOperationActive();
  const value = parse(await action());
  assertOperationActive();
  if (options.reusable && !options.reusable(value)) return value;
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(temporary, JSON.stringify({ expires: Date.now() + 86400000, value }), { encoding: "utf8", mode: 0o600 });
    assertOperationActive();
    if (options.firstResultWins) {
      // 同一材料的并发窗口统一采用先提交的有效最终结果，不覆盖为后完成的分层。
      // 临时文件与目标同目录，硬链接以原子方式发布，读者不会读到半份 JSON。
      let published = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        assertOperationActive();
        try { await link(temporary, file); published = true; break; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
        let existing: { value: T } | undefined;
        try {
          const saved = JSON.parse(await readFile(/* turbopackIgnore: true */ file, "utf8"));
          if (saved.expires > Date.now()) {
            const prior = parse(saved.value);
            if (!options.reusable || options.reusable(prior)) existing = { value: prior };
          }
        } catch { /* 损坏或过期文件允许重新发布。 */ }
        assertOperationActive();
        if (existing) return existing.value;
        await unlink(file).catch(() => {});
      }
      if (!published) throw new Error("最终提取结果发布竞争，保留本次结果。");
    } else await rename(temporary, file);
    // 有界、按需清理；多进程清理竞争不影响处理结果。
    const names = (await readdir(/* turbopackIgnore: true */ directory)).filter(name => /^[a-f0-9]{64}\.json$/.test(name));
    const entries = await Promise.all(names.map(async name => ({ name, modified: (await stat(cachePath(name)).catch(() => null))?.mtimeMs || 0 })));
    entries.sort((a, b) => b.modified - a.modified);
    await Promise.all(entries.filter((entry, index) => index >= 100 || entry.modified < Date.now() - 86400000)
      .map(entry => unlink(cachePath(entry.name)).catch(() => {})));
  } catch { assertOperationActive(); /* 存储失败不使有效提取失败。 */ }
  finally { await unlink(temporary).catch(() => {}); }
  return value;
}
