/** 专利解析上传：单文件与全部文件的总大小均不得超过 20 MiB。 */
export const MAX_PATENT_UPLOAD_BYTES = 20 * 1024 * 1024;
/** multipart 边界及字段预留 1 MiB。需与 next.config.mjs 的代理限制保持一致。 */
export const MAX_PATENT_MULTIPART_BYTES = 21 * 1024 * 1024;
