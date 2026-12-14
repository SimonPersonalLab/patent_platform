import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { reportClassificationProgress } from "../../classification-progress";

export function classificationConcurrency() {
  const value = Number(process.env.REPORT_EVIDENCE_CONCURRENCY || 2);
  if (!Number.isInteger(value) || value < 1 || value > 4) throw new Error("REPORT_EVIDENCE_CONCURRENCY 必须为 1–4");
  return value;
}

/** 任务按输入顺序归位，单篇失败不丢弃其他已完成项；取消则立即停止领取新任务。 */
export async function extractDocumentsIncrementally<T, R>(documents: T[], extract: (document: T, index: number) => Promise<R>, concurrency = classificationConcurrency()) {
  const results: Array<PromiseSettledResult<R>> = new Array(documents.length);
  let next = 0, completed = 0, failed = 0;
  let fatal: unknown;
  // 串行发布进度，避免较早的数据库写入覆盖较新的计数。
  let publishing = Promise.resolve();
  const progress = () => {
    const snapshot = { phase: "evidence" as const, completed, total: documents.length, failed };
    publishing = publishing.then(() => reportClassificationProgress(snapshot));
    return publishing;
  };
  await progress();
  const worker = async () => {
    while (next < documents.length) {
      assertOperationActive();
      const index = next++;
      if (fatal) {
        results[index] = { status: "rejected", reason: fatal }; completed++; failed++; await progress(); continue;
      }
      try { results[index] = { status: "fulfilled", value: await extract(documents[index], index) }; }
      catch (reason) {
        assertOperationActive(); results[index] = { status: "rejected", reason }; failed++;
        const status = (reason as { status?: number; statusCode?: number })?.status || (reason as { statusCode?: number })?.statusCode;
        if (status === 401 || status === 403) fatal = reason;
      }
      completed++;
      await progress();
    }
  };
  const workers = await Promise.allSettled(Array.from({ length: Math.min(concurrency, documents.length) }, worker));
  // 等待所有在途请求收敛，取消后不会留下后台修复或写入。
  const cancelled = workers.find(worker => worker.status === "rejected");
  if (cancelled?.status === "rejected") throw cancelled.reason;
  return results;
}
