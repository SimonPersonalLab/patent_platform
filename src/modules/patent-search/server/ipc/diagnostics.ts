export const ipcMessages = {
  IPC_REDIS_NOT_CONFIGURED: "未配置 REDIS_URL，请配置 IPC 字典所在 Redis。",
  IPC_STORE_INVALID: "CLASSIFICATION_STORE 配置无效，应为 redis。",
  IPC_REDIS_AUTH: "Redis 认证失败，请检查用户名、密码及访问权限。",
  IPC_REDIS_TYPE: "IPC_REDIS_KEY 对应的数据不是 Hash，请检查字典键名。",
  IPC_REDIS_TIMEOUT: "读取 Redis IPC 字典超时，请检查连接和字典加载速度。",
  IPC_REDIS_CONNECTION: "无法连接 Redis IPC 字典，请检查地址、端口及服务状态。",
  IPC_REDIS_PERMISSION: "Redis 拒绝读取 IPC 字典，请检查 HSCAN/HMGET 访问权限。",
  IPC_DICTIONARY_EMPTY: "IPC 字典为空或键名不正确，请检查 IPC_REDIS_KEY 对应的数据。",
  IPC_DICTIONARY_INVALID: "IPC 字典有记录但没有有效条目；字段应为分类号，值为包含 title_zh 的 JSON，内部编号须与字段一致。",
  IPC_VECTOR_NOT_CONFIGURED: "未配置 IPC 使用的向量模型或地址，本次仅按字典文字匹配。",
  IPC_VECTOR_AUTH: "IPC 向量服务认证失败，本次仅按字典文字匹配。",
  IPC_VECTOR_TIMEOUT: "IPC 向量服务响应超时，本次仅按字典文字匹配。",
  IPC_VECTOR_CONNECTION: "IPC 向量服务连接失败，本次仅按字典文字匹配。",
  IPC_VECTOR_HTTP: "IPC 向量服务返回失败状态，本次仅按字典文字匹配。",
  IPC_VECTOR_FORMAT: "IPC 向量服务返回的数据格式或维度不正确，本次仅按有效字典匹配。",
  IPC_VECTOR_INCOMPLETE: "Redis 中部分 IPC 向量缺失或无效，请核对向量版本或离线补建。",
  IPC_VECTOR_BUILDING: "IPC 字典向量尚未全部就绪，本次主要使用文字匹配，部分语义结果可能缺失。",
  IPC_NO_QUERY_TERMS: "需求中没有可用于 IPC 推荐的技术词，请补充技术对象或技术手段。",
  IPC_NO_MATCH: "IPC 字典已读取，但没有找到匹配候选。",
  IPC_RECOMMENDATION_FAILED: "IPC 推荐处理失败，请结合服务端请求日志进一步排查。",
  IPC_MODEL_FALLBACK: "字典未返回候选，已使用大模型推荐并自动填入 IPC，可在筛选条件中修改。",
  IPC_MODEL_UNVERIFIED: "当前字典不可用，模型推荐编号仅通过格式校验，尚未由字典核实；模型说明不代表官方分类释义。",
  IPC_MODEL_NO_MATCH: "大模型未给出可用 IPC 候选，未自动添加分类限制。",
  IPC_MODEL_TIMEOUT: "备用大模型推荐超时，未自动添加 IPC，可继续关键词检索。",
  IPC_MODEL_AUTH: "备用大模型认证或权限失败，请检查结构化任务模型配置。",
  IPC_MODEL_FORMAT: "备用大模型返回格式或 IPC 编号无效，未自动添加分类限制。",
  IPC_MODEL_FAILED: "备用大模型请求失败，请检查结构化任务模型服务。",
} as const;
export type IpcDiagnosticCode = keyof typeof ipcMessages;
export class IpcDiagnosticError extends Error {
  constructor(public readonly diagnosticCode: IpcDiagnosticCode) {
    super(ipcMessages[diagnosticCode]);
    this.name = "IpcDiagnosticError";
  }
}
/** 仅输出受控分类，不将异常正文中的服务地址、密码或模型响应发送给页面。 */
export function ipcFailureCode(error: unknown, stage: "redis" | "vector" | "recommendation"): IpcDiagnosticCode {
  if (error instanceof IpcDiagnosticError) return error.diagnosticCode;
  let current = error;
  let text = "";
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const value = current as { name?: string; message?: string; code?: string; cause?: unknown };
    text += ` ${value.name} ${value.message} ${value.code}`;
    current = value.cause;
  }
  if (stage === "redis") {
    if (/WRONGPASS|NOAUTH|AUTH failed|invalid.*password/i.test(text)) return "IPC_REDIS_AUTH";
    if (/NOPERM/i.test(text)) return "IPC_REDIS_PERMISSION";
    if (/WRONGTYPE/i.test(text)) return "IPC_REDIS_TYPE";
    if (/timeout|timed.?out|超时/i.test(text)) return "IPC_REDIS_TIMEOUT";
    return "IPC_REDIS_CONNECTION";
  }
  if (stage === "vector") return /timeout|timed.?out|AbortError/i.test(text) ? "IPC_VECTOR_TIMEOUT" : "IPC_VECTOR_CONNECTION";
  return "IPC_RECOMMENDATION_FAILED";
}
export const ipcDiagnosticMessage = (code: IpcDiagnosticCode) => `[${code}] ${ipcMessages[code]}`;
