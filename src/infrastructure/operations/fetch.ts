import { operationSignal, assertOperationActive } from "./cancellation";

/** 将当前任务的取消信号传到模型网络请求，包含流式响应。 */
export const operationFetch: typeof fetch = (input, init) => {
  assertOperationActive();
  const signals = [
    operationSignal(),
    init?.signal,
    input instanceof Request ? input.signal : undefined,
  ].filter((signal): signal is AbortSignal => !!signal);
  return globalThis.fetch(input, {
    ...init,
    ...(signals.length ? { signal: AbortSignal.any(signals) } : {}),
  });
};
