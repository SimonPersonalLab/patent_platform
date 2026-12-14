export interface ModelFailureDiagnostic {
  code: string;
  message: string;
  retryable: boolean;
  httpStatus?: number;
  parameter?: string;
}

/** SDK 和流式运行时可能多次包装错误；只读取错误字段，不回显响应或请求正文。 */
export function diagnoseModelFailure(
  error: unknown,
): ModelFailureDiagnostic | undefined {
  const queue: unknown[] = [error];
  const seen = new Set<unknown>();
  const messages: string[] = [];
  let status: number | undefined;
  for (let count = 0; queue.length && count < 20; count++) {
    const value = queue.shift();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    if (typeof value === "string") {
      messages.push(value.slice(0, 8000));
      continue;
    }
    if (typeof value !== "object") continue;
    const record = value as Record<string, unknown>;
    const httpStatus = Number(record.statusCode || record.status);
    if (httpStatus >= 400 && httpStatus <= 599) status = httpStatus;
    for (const key of [
      "name",
      "message",
      "code",
      "param",
      "parameter",
      "detail",
    ])
      if (typeof record[key] === "string")
        messages.push(record[key].slice(0, 8000));
    for (const key of ["cause", "error", "lastError"]) queue.push(record[key]);
    if (Array.isArray(record.errors)) queue.push(...record.errors.slice(-5));
    if (typeof record.responseBody === "string") {
      // 只用于识别受控参数名，结果中不包含服务返回的原始文本。
      messages.push(record.responseBody.slice(0, 8000));
    }
  }
  const text = messages.join("\n");
  const parameter = [
    "tool_choice",
    "tools",
    "response_format",
    "json_schema",
    "stream_options",
    "max_completion_tokens",
    "max_tokens",
    "temperature",
    "enable_thinking",
    "thinking",
  ].find((name) => new RegExp(`\\b${name}\\b`, "i").test(text));
  const result = (
    code: string,
    message: string,
    retryable = false,
  ): ModelFailureDiagnostic => ({
    code,
    message,
    retryable,
    ...(status ? { httpStatus: status } : {}),
    ...(parameter ? { parameter } : {}),
  });
  if (status === 401 || status === 403)
    return result(
      "model_authentication_failed",
      `模型服务鉴权失败（HTTP ${status}），请检查服务密钥或访问权限。`,
    );
  if (status === 429)
    return result(
      "model_rate_limited",
      "模型服务限流或配额不足（HTTP 429），请稍后重试。",
      true,
    );
  if (
    status === 408 ||
    status === 504 ||
    /TimeoutError|APITimeoutError|AbortError|timed?\s*out|deadline reached/i.test(
      text,
    )
  )
    return result(
      "model_timeout",
      "模型调用超时，可能仍在排队或生成，请稍后重试。",
      true,
    );
  const rejected =
    status === 400 ||
    status === 422 ||
    /not supported|unsupported|not enabled|must be set|不支持|未启用/i.test(
      text,
    );
  if (
    rejected &&
    (/tool_choice|tool.call.parser|enable.auto.tool.choice|function.calling/i.test(
      text,
    ) ||
      parameter === "tools")
  )
    return result(
      "model_tool_calling_rejected",
      `模型接口拒绝了工具调用${status ? `（HTTP ${status}）` : ""}，请检查部署是否支持工具调用及工具选择参数。`,
    );
  if (
    (status === 400 || status === 404) &&
    /model.{0,80}(not found|does not exist|not exist|unavailable)|unknown model|invalid model|模型.{0,20}(不存在|无效|不可用)/i.test(
      text,
    )
  )
    return result(
      "model_unavailable",
      "配置的模型不存在或不可用，请核对服务中的实际模型名称。",
    );
  if (
    (status === 400 || status === 422) &&
    /context.length|context.window|maximum context|max.model.len|上下文.{0,10}(长度|超)/i.test(
      text,
    )
  )
    return result(
      "model_context_exceeded",
      "模型接口拒绝了本轮上下文长度，请减少输入或检查部署的上下文上限。",
    );
  if (rejected && parameter)
    return result(
      "model_parameter_rejected",
      `模型接口拒绝请求参数 ${parameter}${status ? `（HTTP ${status}）` : ""}，请检查该接口的兼容配置。`,
    );
  if (status === 400 || status === 422)
    return result(
      "model_request_rejected",
      `模型接口拒绝了请求（HTTP ${status}），请检查模型名称和请求格式。`,
    );
  if (status && status >= 500)
    return result(
      "model_service_unavailable",
      `模型服务或网关异常（HTTP ${status}），请稍后重试。`,
      true,
    );
  if (
    /NoSuchToolError|InvalidToolArgumentsError|InvalidToolInputError|ToolCallRepairError/i.test(
      text,
    )
  )
    return result(
      "model_tool_output_invalid",
      "模型返回的工具名称或参数无效，请重试或检查模型的工具调用能力。",
      true,
    );
  if (
    /TypeValidationError|InvalidResponseDataError|InvalidJSONError|JSONParseError|invalid.*event.stream|invalid.*SSE/i.test(
      text,
    )
  )
    return result(
      "model_response_invalid",
      "模型接口返回的数据或流式格式不兼容，请检查接口是否支持标准流式响应。",
      true,
    );
  if (
    /ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|fetch failed|CERT_HAS_EXPIRED|UNABLE_TO_VERIFY/i.test(
      text,
    )
  )
    return result(
      "agent_service_connection_failed",
      "模型或数据服务连接失败，请检查网络、接口地址及服务状态。",
      true,
    );
  return undefined;
}
