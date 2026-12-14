/** 即使模型 SDK 未及时结束 Promise，也按程序预算停止等待；晚到结果不能再回填。 */
export async function withModelDeadline<T>(
  action: (signal: AbortSignal) => Promise<T>,
  overall: AbortSignal,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  const expired = (deadlineScope: "overall" | "stage") =>
    Object.assign(new Error("Material model deadline reached"), {
      name: "TimeoutError",
      deadlineScope,
    });
  if (overall.aborted) throw overall.reason instanceof Error && overall.reason.name === "OperationCancelledError" ? overall.reason : expired("overall");
  let rejectDeadline!: (error: Error) => void;
  const deadline = new Promise<never>((_resolve, reject) => {
    rejectDeadline = reject;
  });
  const abort = (deadlineScope: "overall" | "stage") => {
    const error = expired(deadlineScope);
    controller.abort(error);
    rejectDeadline(error);
  };
  const abortOverall = () => {
    // 用户主动停止不能被包装成“模型超时”。
    if (overall.reason instanceof Error && overall.reason.name === "OperationCancelledError") {
      controller.abort(overall.reason);
      rejectDeadline(overall.reason);
    } else abort("overall");
  };
  overall.addEventListener("abort", abortOverall, { once: true });
  const timer = setTimeout(() => abort("stage"), timeoutMs);
  try {
    return await Promise.race([
      Promise.resolve().then(() => {
        if (controller.signal.aborted) throw controller.signal.reason;
        return action(controller.signal);
      }),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
    overall.removeEventListener("abort", abortOverall);
  }
}
