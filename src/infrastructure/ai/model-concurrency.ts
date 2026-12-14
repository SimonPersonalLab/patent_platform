import { slowModelProfile } from "./runtime-config";

type Waiter = { start: () => void };
const shared = globalThis as typeof globalThis & { __patentVisionQueue?: { active: number; waiting: Waiter[] } };
const queue = shared.__patentVisionQueue ||= { active: 0, waiting: [] };
function limit() {
  const value = Number(process.env.AI_VISION_MAX_CONCURRENT || (slowModelProfile() ? 2 : 8));
  if (!Number.isInteger(value) || value < 1 || value > 32) throw new Error("AI_VISION_MAX_CONCURRENT 必须为 1–32 的整数");
  return value;
}
function drain() {
  const maximum = limit();
  while (queue.active < maximum && queue.waiting.length) queue.waiting.shift()!.start();
}

/** 多份文档共享视觉服务容量；等待中的任务可取消，不再向内网服务同时挤入大量请求。 */
export async function withVisionCapacity<T>(signal: AbortSignal, action: () => Promise<T>): Promise<T> {
  limit();
  signal.throwIfAborted();
  const release = await new Promise<() => void>((resolve, reject) => {
    const cancel = () => {
      const index = queue.waiting.indexOf(waiter);
      if (index >= 0) queue.waiting.splice(index, 1);
      reject(signal.reason);
    };
    const waiter: Waiter = { start: () => {
      signal.removeEventListener("abort", cancel);
      queue.active++;
      let released = false;
      const done = () => {
        if (released) return;
        released = true;
        signal.removeEventListener("abort", done);
        queue.active--;
        drain();
      };
      signal.addEventListener("abort", done, { once: true });
      resolve(done);
    } };
    signal.addEventListener("abort", cancel, { once: true });
    queue.waiting.push(waiter);
    drain();
  });
  try { signal.throwIfAborted(); return await action(); }
  finally { release(); }
}
