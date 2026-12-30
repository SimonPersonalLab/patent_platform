import { readFileSync } from "node:fs";
import { join } from "node:path";

// 线上排序与离线评测共用同一份参数定义。每个进程只读一次，避免请求中途切换版本。
export const defaultWeights = {
  keywords: { semantic: .30, specificity: .25, cooccurrence: .20, domain: .15, source: .10 },
  ipc: { feature: .25, neighbors: .30, lexical: .10, domain: .15, core: .20 },
};
export type RecommendationWeights = typeof defaultWeights;
export const weightsPath = join(process.cwd(), "output", "recommendation-eval", "active.json");

export function parseWeights(profile: unknown): RecommendationWeights {
  const data = profile as { version?: number; weights?: RecommendationWeights };
  if (data?.version !== 1 || !data.weights) throw new Error("推荐权重文件版本无效");
  const result = structuredClone(defaultWeights);
  for (const group of ["keywords", "ipc"] as const) {
    const weights: Record<string, number> = data.weights[group];
    const keys = Object.keys(defaultWeights[group]);
    if (!weights || Object.keys(weights).length !== keys.length ||
        keys.some(key => !Number.isFinite(weights[key]) || weights[key] < .01 || weights[key] > .8) ||
        Math.abs(keys.reduce((sum, key) => sum + weights[key], 0) - 1) > 1e-6)
      throw new Error(`推荐权重无效：${group}`);
    Object.assign(result[group], weights);
  }
  return result;
}

export function readWeights(): RecommendationWeights {
  try {
    return parseWeights(JSON.parse(readFileSync(weightsPath, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaultWeights;
    throw error;
  }
}

let cached: RecommendationWeights | undefined;
export function currentWeights(): RecommendationWeights {
  if (!cached) {
    try { cached = readWeights(); }
    catch {
      console.warn("推荐权重文件读取失败，使用内置参数。");
      cached = defaultWeights;
    }
  }
  return cached;
}
