/** 追踪为可选功能；必须显式开启，且不能阻断应用启动。 */
export async function registerTracing(env: NodeJS.ProcessEnv = process.env) {
  if (env.LANGFUSE_TRACING_ENABLED?.trim().toLowerCase() !== "true")
    return false;

  const baseUrl = env.LANGFUSE_BASE_URL?.trim();
  const publicKey = env.LANGFUSE_PUBLIC_KEY?.trim();
  const secretKey = env.LANGFUSE_SECRET_KEY?.trim();
  try {
    if (!baseUrl || !publicKey || !secretKey) throw new Error("missing_config");
    if ([baseUrl, publicKey, secretKey].some((value) => /REPLACE_|your[-_]|[<>*]/i.test(value)))
      throw new Error("placeholder_config");
    const url = new URL(baseUrl);
    if (!/^https?:$/.test(url.protocol)) throw new Error("invalid_protocol");

    // 关闭或配置不完整时，不加载追踪 SDK，也不创建导出器。
    const [{ NodeSDK }, { LangfuseSpanProcessor }] = await Promise.all([
      import("@opentelemetry/sdk-node"),
      import("@langfuse/otel"),
    ]);
    const sdk = new NodeSDK({
      spanProcessors: [new LangfuseSpanProcessor({ baseUrl, publicKey, secretKey })],
    });
    await sdk.start();
    return true;
  } catch {
    // 不打印地址、密钥或 SDK 原始异常，业务启动不依赖追踪配置。
    console.warn("[tracing] 日志追踪未启用：配置无效或初始化失败，应用继续运行。");
    return false;
  }
}
