import type { PatentSearchConfig } from "./config";
import { createSearchRequest, type Json, type SearchRequest } from "./client";
import { normalizeIpc } from "../../domain/query";

/** 只提取结构化解析结果中的正文值，避免把 JSON 键名当技术关键词。 */
export function patentPlainText(value: unknown): string {
  if (typeof value === "string") {
    const text = value.trim();
    if (/^[\[{]/.test(text)) {
      try {
        return patentPlainText(JSON.parse(text));
      } catch {
        /* 普通正文按原文处理 */
      }
    }
    return text;
  }
  if (Array.isArray(value))
    return value.map(patentPlainText).filter(Boolean).join("\n");
  if (value && typeof value === "object")
    return Object.values(value).map(patentPlainText).filter(Boolean).join("\n");
  return "";
}

function validDate(value: unknown) {
  const text =
    value instanceof Date
      ? value.toISOString().slice(0, 10)
      : String(value || "").trim();
  const normalized = /^\d{8}$/.test(text)
    ? `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6)}`
    : text;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return undefined;
  const time = new Date(`${normalized}T00:00:00Z`);
  return Number.isFinite(time.getTime()) &&
    time.toISOString().slice(0, 10) === normalized
    ? normalized
    : undefined;
}

function textList(value: unknown): string[] {
  return (
    Array.isArray(value)
      ? value
      : typeof value === "string"
        ? value.split(/[;,，、\n]/)
        : []
  )
    .map((item) => String(item).trim())
    .filter(Boolean);
}

export function buildPatentIndexDocument(row: Record<string, unknown>) {
  const patentId = String(row.patent_id || row.id || "");
  if (!patentId || patentId.length > 200)
    throw new Error("索引文档缺少有效专利 ID");
  return {
    patent_id: patentId,
    doc_number: String(row.doc_number || ""),
    kind: String(row.kind || ""),
    title: patentPlainText(row.title),
    abstract: patentPlainText(row.abstract),
    claims_text: patentPlainText(row.claims_text ?? row.claims),
    description_text: patentPlainText(row.description_text ?? row.description),
    applicant: textList(row.applicants ?? row.applicant),
    ipc_codes: [...new Set(textList(row.ipc_codes).map(normalizeIpc))],
    cpc_codes: [...new Set(textList(row.cpc_codes).map(normalizeIpc))],
    country: String(row.pub_country || row.country || "CN"),
    app_date: validDate(row.app_date),
    pub_date: validDate(row.pub_date),
    grant_date: validDate(row.grant_date),
    content_version:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.content_version || row.updated_at || ""),
  };
}

export function buildPatentIndexDefinitions(
  config: PatentSearchConfig,
  vectorDimension?: number,
) {
  const text = { type: "text", analyzer: "cjk" };
  const keyword = { type: "keyword" };
  const properties = {
    patent_id: keyword,
    doc_number: keyword,
    kind: keyword,
    country: keyword,
    ipc_codes: keyword,
    cpc_codes: keyword,
    content_version: keyword,
    title: text,
    abstract: text,
    claims_text: text,
    applicant: {
      ...text,
      fields: { keyword: { type: "keyword", ignore_above: 2048 } },
    },
    app_date: { type: "date", format: "strict_date" },
    pub_date: { type: "date", format: "strict_date" },
    grant_date: { type: "date", format: "strict_date" },
  };
  const definitions: Record<string, Json> = {
    [config.textIndex]: {
      mappings: {
        dynamic: "strict",
        // 完整正文参与倒排检索；详情和证据通过专利 ID 回 PostgreSQL 读取。
        _source: { excludes: ["claims_text", "description_text"] },
        properties: { ...properties, description_text: text },
      },
    },
  };
  if (vectorDimension !== undefined) {
    if (
      !Number.isInteger(vectorDimension) ||
      vectorDimension < 1 ||
      vectorDimension > 16000
    )
      throw new Error("向量维度无效");
    definitions[config.semanticIndex] = {
      settings: { "index.knn": true },
      mappings: {
        dynamic: "strict",
        properties: {
          patent_id: keyword,
          ipc_codes: keyword,
          kind: keyword,
          country: keyword,
          applicant: properties.applicant,
          pub_date: properties.pub_date,
          content_version: keyword,
          embedding_model_version: keyword,
          content_hash: keyword,
          [config.vectorField]: {
            type: "knn_vector",
            dimension: vectorDimension,
            method: {
              name: "hnsw",
              engine: "lucene",
              space_type: "cosinesimil",
            },
          },
        },
      },
    };
  }
  return definitions;
}

/** 供受控 ETL 调用；不会在搜索请求中创建或重建索引，也不生成文献向量。 */
export async function indexPatentBatch(
  rows: Record<string, unknown>[],
  config: PatentSearchConfig,
  request: SearchRequest = createSearchRequest(config),
) {
  if (!rows.length) return { indexed: 0 };
  if (rows.length > 500) throw new Error("单批最多索引 500 篇专利，请分批处理");
  let lines: string[] = [];
  let bytes = 0;
  const flush = async () => {
    if (!lines.length) return;
    const response = await request("_bulk", lines.join("\n") + "\n");
    if (response.errors)
      throw new Error(
        "专利批量索引部分失败，请重试该批次；按专利 ID 写入可幂等重试",
      );
    lines = [];
    bytes = 0;
  };
  for (const row of rows) {
    const document = buildPatentIndexDocument(row);
    const action = JSON.stringify({
      index: { _index: config.textIndex, _id: document.patent_id },
    });
    const body = JSON.stringify(document);
    const length = Buffer.byteLength(action) + Buffer.byteLength(body) + 2;
    if (length > 95 * 1024 * 1024)
      throw new Error(
        `专利 ${document.patent_id} 正文超过单文档请求限制，未截断原文，请单独处理`,
      );
    if (bytes + length > 8 * 1024 * 1024) await flush();
    lines.push(action, body);
    bytes += length;
  }
  await flush();
  return { indexed: rows.length };
}
