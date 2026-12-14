export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerTracing } = await import("./src/infrastructure/observability/tracing");
    await registerTracing();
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
