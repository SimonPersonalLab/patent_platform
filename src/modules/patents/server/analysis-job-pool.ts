/** 等待所有工作线程退出；一项失败时由调用者记录，不能遗留未等待的后台写入。 */
export async function runAnalysisPool<T>(
  items: T[],
  concurrency: number,
  work: (item: T, index: number) => Promise<void>,
) {
  let next = 0;
  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(items.length, concurrency) }, async () => {
      while (next < items.length) {
        const index = next++;
        await work(items[index], index);
      }
    }),
  );
  const failure = settled.find((item) => item.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
}
