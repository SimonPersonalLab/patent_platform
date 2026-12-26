import { z } from "zod";
import { auxiliaryModelTimeoutMs, modelTimeout } from "@/infrastructure/ai/runtime-config";
import { withModelDeadline } from "@/modules/disclosure/server/model-deadline";
import { MAX_FORMULA_KEYWORDS, normalizeKeywordGroups } from "@/modules/patent-search/domain/formula-builder";
import type { IpcDiagnosticCode } from "@/modules/patent-search/server/ipc/diagnostics";
import type { IpcEvidence } from "@/modules/patent-search/server/ipc/rank";
import { trialSearch } from "@/modules/patent-search/server/search/recommendation-corpus";
import { ipcLoadStatus, recommendIPC } from "@/modules/patent-search/server/ipc/recommendation";
import { normalizeIpcCandidate } from "@/modules/report/server/services/feature-query-preparation/service";

const input = z.object({
  keywords: z.array(z.string().trim().min(1).max(100).regex(/[\p{L}\p{N}]/u)).min(1).max(MAX_FORMULA_KEYWORDS),
  groups: z.array(z.array(z.string().trim().min(1).max(100)).min(1).max(MAX_FORMULA_KEYWORDS)).max(MAX_FORMULA_KEYWORDS).optional(),
  objectMethod: z.string().trim().max(400).optional(),
  featureText: z.string().trim().max(2000).optional(),
  candidatesOnly: z.boolean().optional(),
}).strict();
const limit = 5;
const cancelled = () => Response.json({ error: "已取消本次 IPC 推荐。" }, { status: 499 });
const unavailable = () => Response.json({ error: "IPC 推荐暂不可用，请稍后重试或手动填写分类号。" }, { status: 503 });
const timedOut = () => Response.json({ error: "IPC 推荐超时，请稍后重试或手动填写分类号。" }, { status: 504 });

export function GET() {
  return Response.json(ipcLoadStatus(), { headers: { "Cache-Control": "no-store" } });
}

/** 仅读取候选和试查统计，不创建报告任务，不写入正式检索条件。 */
export async function POST(request: Request) {
  if (request.signal.aborted) return cancelled();
  let data: z.infer<typeof input>;
  try {
    data = input.parse(await request.json());
  } catch {
    if (request.signal.aborted) return cancelled();
    return Response.json({ error: "请检查关键词及技术特征的格式和长度。" }, { status: 400 });
  }

  const groups = normalizeKeywordGroups(data.keywords, data.groups?.map(keywords => ({ keywords, operator: "OR" })));
  const keywords = groups.flatMap(group => group.keywords);
  const topic = [keywords.join("、"), data.featureText].filter(Boolean).join("\n").slice(0, 2000);
  let evidence: IpcEvidence[] = [];
  const diagnostics = new Set<IpcDiagnosticCode>();
  try {
    // 模型备用推荐之前还需查询字典及向量。即使底层查询没有及时中断，也不返回过期候选。
    const timeout = modelTimeout("AI_IPC_MODEL_TIMEOUT_MS", auxiliaryModelTimeoutMs(), 120_000) + 10_000;
    const result = await withModelDeadline(
      signal => recommendIPC(topic, limit, { keywords, signal, objectMethod: data.objectMethod, onEvidence: rows => { evidence = rows; }, onDiagnostic: code => diagnostics.add(code) }),
      request.signal,
      timeout,
    );
    if (request.signal.aborted) return cancelled();
    const unverified = diagnostics.has("IPC_MODEL_UNVERIFIED");
    const unique = new Map<string, string>();
    for (const item of result) {
      const code = normalizeIpcCandidate(item.code);
      if (!code || unique.has(code)) continue;
      unique.set(code, unverified ? "模型推荐，未经字典核实" : item.description.slice(0, 500));
      if (unique.size === limit) break;
    }
    const items = [...unique].map(([code, description]) => ({
      code, description, evidence: data.candidatesOnly ? undefined : evidence.find(row => row.code === code),
    }));
    const progress = ipcLoadStatus();
    const vectorError = [...diagnostics].find(code => code.startsWith("IPC_VECTOR_") && code !== "IPC_VECTOR_BUILDING");
    const refreshing = diagnostics.has("IPC_VECTOR_BUILDING") && !vectorError;
    let warning: string | undefined;
    if (refreshing && !unverified && !diagnostics.has("IPC_MODEL_FALLBACK")) {
      warning = "正在加载 IPC 向量，当前结果可能不完整。";
    } else if (!items.length) {
      if (diagnostics.has("IPC_MODEL_TIMEOUT")) return timedOut();
      if (diagnostics.has("IPC_MODEL_AUTH") || diagnostics.has("IPC_MODEL_FORMAT") ||
          diagnostics.has("IPC_MODEL_FAILED") || diagnostics.has("IPC_RECOMMENDATION_FAILED")) return unavailable();
      warning = "未找到匹配的 IPC 分类号，可调整关键词或手动填写。";
    } else if (unverified) {
      warning = "字典暂不可用，模型推荐的 IPC 分类号未经字典核实，请核对后再使用。";
    } else if (diagnostics.has("IPC_MODEL_FALLBACK")) {
      warning = "分类号由模型推荐，已在字典中查到对应条目，请核对相关性。";
    } else if (vectorError || progress.state === "failed") {
      warning = vectorError === "IPC_VECTOR_INCOMPLETE" ? "部分 IPC 向量缺失或无效，已使用可用数据推荐。"
        : vectorError === "IPC_VECTOR_NOT_CONFIGURED" ? "未配置语义模型，已使用文字和可用的专利数据推荐。"
        : vectorError === "IPC_VECTOR_TIMEOUT" ? "语义查询超时，已保留其他推荐依据。"
        : "语义匹配暂不可用，已保留其他推荐依据。";
    }
    const trials = !data.candidatesOnly && !refreshing && !unverified && evidence.length
      ? await trialSearch(groups.map(group => group.keywords), items[0]?.code, request.signal) : undefined;
    if (request.signal.aborted) return cancelled();
    return Response.json({ items, unverified, warning, progress, refreshing, trials });
  } catch (error) {
    if (request.signal.aborted) return cancelled();
    return error instanceof Error && error.name === "TimeoutError" ? timedOut() : unavailable();
  }
}
