import type { ReportEvaluationDraftData } from "../domain/evaluation-confirmation";
export type DraftSaveStatus = "saving" | "saved" | "error";

/** 同一页面的请求顺序执行；尚未发出的旧草稿跳过，避免晚到请求覆盖新输入。 */
export function createEvaluationDraftSaver(
  save: (id: string, draft: ReportEvaluationDraftData) => Promise<void>,
  status: (id: string, value: DraftSaveStatus) => void,
) {
  let queue: Promise<unknown> = Promise.resolve();
  const revisions = new Map<string, number>();
  return (id: string, draft: ReportEvaluationDraftData) => {
    const revision = (revisions.get(id) || 0) + 1;
    revisions.set(id, revision);
    status(id, "saving");
    const snapshot = { ...draft };
    const job = queue.then(async () => {
      if (revisions.get(id) !== revision) return true;
      try {
        await save(id, snapshot);
        if (revisions.get(id) === revision) status(id, "saved");
        return true;
      } catch {
        if (revisions.get(id) === revision) status(id, "error");
        return false;
      }
    });
    queue = job;
    return job;
  };
}
