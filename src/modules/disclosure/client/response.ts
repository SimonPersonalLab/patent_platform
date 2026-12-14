/** 服务异常时可能返回纯文本或 HTML，不能直接将其当作 JSON。 */
export async function readDisclosureResponse(response: Response) {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(
      response.ok
        ? "交底书服务返回的数据格式异常，请稍后重试"
        : `交底书服务暂不可用（HTTP ${response.status}），请查看服务端日志后重试`,
    );
  }
  if (!response.ok) {
    const message =
      body &&
      typeof body === "object" &&
      "error" in body &&
      typeof body.error === "string"
        ? body.error
        : `交底书服务暂不可用（HTTP ${response.status}），请查看服务端日志后重试`;
    throw new Error(/signal timed out|timed?\s*out|deadline|timeout/i.test(message)
      ? "本次处理超时，原文稿已保留。请确认任务已停止后重试。"
      : message);
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new Error("交底书服务返回的数据格式异常，请稍后重试");
  return body as Record<string, any>;
}
