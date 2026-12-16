export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerTracing } = await import("./src/infrastructure/observability/tracing");
    await registerTracing();
    if (process.env.NEXT_PHASE !== "phase-production-build" && process.env.NODE_ENV !== "test" &&
        process.env.IPC_PRELOAD !== "false" && process.env.IPC_REDIS_VECTOR_KEY && process.env.REDIS_URL) {
      void import("./src/modules/patent-search/server/ipc/recommendation")
        .then(({ warmIpcIndex }) => warmIpcIndex())
        .catch(() => console.warn("IPC 预加载未完成，首次推荐将重试。"));
    }
    if (process.env.NODE_ENV === "production" && process.env.NEXT_PHASE !== "phase-production-build") {
      try {
        const { reclaimInterruptedConversations } = await import("./src/modules/conversations/server/service");
        await reclaimInterruptedConversations();
      } catch (error) {
        console.error("回收服务重启中断的会话失败", error);
      }
    }
  }
}
