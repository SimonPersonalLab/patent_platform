import { parsePatentNumber } from "../../../../patents/domain/patent-number";
import { compilePatentFormula } from "../../../domain/formula";
import { independentFormulaGroups } from "@/modules/patent-search/domain/formula-groups";
import { normalizeKeywordGroups } from "@/modules/patent-search/domain/formula-builder";
import { compileKeywordExpressionSql, parseKeywordExpression } from "@/modules/patent-search/domain/keyword-expression";
import {
  OpenSearchNotConfiguredError,
  OpenSearchUnavailableError,
} from "@/modules/patent-search/server/search/client";

import { getPatentPool as getPool } from "../../../../../infrastructure/database/patent-store";
import type {
  PatentSearchParams,
  PatentSearchResponse,
} from "../../../contracts/search";

function normalize(input?: string | string[]): string[] {
  if (!input) return [];
  const arr = Array.isArray(input) ? input : [input];
  return arr
    .flatMap((s) => String(s).split(/[，、,\n\r]/))
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * CNIPA ETL 中的 IPC 可能包含不定数量空格和版本号，
 * 例如 `G06N    3/08    (2023.01)`。查询条件统一使用无空格、无版本号的前缀。
 */
export function normalizeIpcCodes(input?: string | string[]): string[] {
  return [
    ...new Set(
      normalize(input)
        .map((code) => code.replace(/\s+/g, ""))
        .map((code) => code.replace(/\(\d{4}\.\d{2}\)$/i, ""))
        .filter(Boolean),
    ),
  ];
}

export async function searchPatents(
  params: PatentSearchParams,
  options: { backend?: "postgres" } = {},
): Promise<PatentSearchResponse> {
  // 号码查询始终使用权威库，不依赖全文索引或向量；工作台单独使用号码分页游标。
  if (params.docNumber && params.browseAll && options.backend !== "postgres")
    return searchPatentNumberPage(params);
  const {
    formula,
    id,
    docNumber,
    timeoutMs,
    includeTotal = true,
    boundedRecall = false,
    keywords = [],
    keywordMatch = "any",
    ipcCodes = [],
    applicant,
    dateFrom,
    dateTo,
    appDateFrom,
    appDateTo,
    kind,
    sortBy = "pub_date_desc",
    limit = 20,
    offset = 0,
  } = params;

  const kw = params.keywordExpression
    ? parseKeywordExpression(params.keywordExpression).keywords
    : normalize(keywords);
  const required = normalize(params.requiredKeywords || []);
  const ipc = normalizeIpcCodes(ipcCodes);

  // 至少要有一个过滤条件,避免全表扫描
  if (
    !formula &&
    !id &&
    !docNumber &&
    !kw.length &&
    !required.length &&
    !ipc.length &&
    !applicant &&
    !dateFrom &&
    !dateTo &&
    !appDateFrom &&
    !appDateTo &&
    !kind
  ) {
    return { total: 0, limit, offset, items: [] };
  }

  // 精确详情读取始终使用权威数据库；全文检索配置后不静默回退全表扫描。
  if (!id && !docNumber && options.backend !== "postgres") {
    const { getPatentSearchConfig, searchOpenSearchPatents } =
      await import("../../search/search");
    const config = getPatentSearchConfig();
    if (config)
      return searchOpenSearchPatents(
        { ...params, keywords: kw, ipcCodes: ipc },
        config,
      );
    if (params.searchScope && params.searchScope !== "title_abstract")
      throw new OpenSearchNotConfiguredError();
  }

  const client = await getPool().connect();
  try {
    if (timeoutMs) {
      await client.query("BEGIN");
      await client.query("SELECT set_config('statement_timeout', $1, true)", [
        String(timeoutMs),
      ]);
    }
    const conditions: string[] = [];
    const paramsArr: unknown[] = [];
    let paramIdx = 1;
    const branches = params.traceFormulaGroups && formula
      ? independentFormulaGroups(formula).map(group => compilePatentFormula(group, paramsArr)) : [];
    if (formula) {
      // 结果页复用 WHERE 中相同的参数和表达式判定命中组，不重新搜索或改变分页。
      conditions.push(branches.length ? `(${branches.join(" OR ")})` : compilePatentFormula(formula, paramsArr));
      paramIdx = paramsArr.length + 1;
    }
    if (id) {
      paramsArr.push(id);
      conditions.push(`p.id = $${paramIdx}`);
      paramIdx++;
    }
    if (docNumber) {
      const number = parsePatentNumber(docNumber);
      if (!number) throw new Error("专利文献号码格式无效");
      paramsArr.push(number.variants);
      conditions.push(`p.doc_number = ANY($${paramIdx}::text[])`);
      paramIdx++;
      if (number.kind) {
        paramsArr.push(
          number.kind.length === 1 ? `${number.kind}%` : number.kind,
        );
        conditions.push(`p.kind LIKE $${paramIdx}`);
        paramIdx++;
      }
    }

    // 关键词命中标题或摘要；技术关系检索可要求全部关键词共同出现。
    if (params.keywordExpression) {
      conditions.push(compileKeywordExpressionSql(params.keywordExpression, paramsArr));
      paramIdx = paramsArr.length + 1;
    } else if (kw.length) {
      if (params.keywordGroups || params.browseAll) {
        for (const group of normalizeKeywordGroups(kw, params.keywordGroups)) {
          const terms = group.keywords.map((keyword) => {
            paramsArr.push(`%${keyword}%`);
            return `(p.title ILIKE $${paramIdx} OR p.abstract ILIKE $${paramIdx++})`;
          });
          conditions.push(`(${terms.join(" OR ")})`);
        }
      } else if (keywordMatch === "all") {
        for (const keyword of kw) {
          paramsArr.push(`%${keyword}%`);
          conditions.push(
            `(p.title ILIKE $${paramIdx} OR p.abstract ILIKE $${paramIdx})`,
          );
          paramIdx++;
        }
      } else {
        paramsArr.push(kw.map((k) => `%${k}%`));
        conditions.push(
          `(p.title ILIKE ANY($${paramIdx}) OR p.abstract ILIKE ANY($${paramIdx}))`,
        );
        paramIdx++;
      }
    }

    // 排除词按字面匹配标题摘要；NULL 字段视为空文本，通配符不改变排除范围。
    for (const keyword of normalize(params.excludedKeywords)) {
      paramsArr.push(`%${keyword.replace(/[\\%_]/g, "\\$&")}%`);
      conditions.push(
        `NOT (COALESCE(p.title::text, '') ILIKE $${paramIdx} OR COALESCE(p.abstract::text, '') ILIKE $${paramIdx})`,
      );
      paramIdx++;
    }

    for (const keyword of required) {
      paramsArr.push(`%${keyword}%`);
      conditions.push(
        `(p.title ILIKE $${paramIdx} OR p.abstract ILIKE $${paramIdx})`,
      );
      paramIdx++;
    }

    // IPC 分类号前缀匹配。ETL 原始值可能含不定空格和版本号，因此移除空格后再比较。
    if (ipc.length) {
      paramsArr.push(ipc.map((c) => `${c}%`));
      conditions.push(
        `EXISTS (SELECT 1 FROM cnipa.patent_ipc pi WHERE pi.patent_id = p.id AND regexp_replace(pi.ipc_code, '[[:space:]]+', '', 'g') ILIKE ANY($${paramIdx}))`,
      );
      paramIdx++;
    }

    // 申请人模糊匹配
    if (applicant) {
      paramsArr.push(`%${applicant}%`);
      conditions.push(
        `EXISTS (SELECT 1 FROM cnipa.patent_applicant pa WHERE pa.patent_id = p.id AND pa.name ILIKE $${paramIdx})`,
      );
      paramIdx++;
    }

    // ETL 的 pub_date 是 YYYY-MM-DD 文本，按同格式文本比较可保留列索引。
    // 不能将参数转为 date，否则 PostgreSQL 无法比较 text 与 date。
    if (dateFrom || dateTo) conditions.push("p.pub_date <> ''");
    if (dateFrom) {
      paramsArr.push(dateFrom);
      conditions.push(`p.pub_date >= $${paramIdx}::text`);
      paramIdx++;
    }
    if (dateTo) {
      paramsArr.push(dateTo);
      conditions.push(`p.pub_date <= $${paramIdx}::text`);
      paramIdx++;
    }

    // 申请日同样是 YYYY-MM-DD 文本，独立过滤，不借用公开日字段。
    if (appDateFrom || appDateTo) conditions.push("p.app_date <> ''");
    if (appDateFrom) {
      paramsArr.push(appDateFrom);
      conditions.push(`p.app_date >= $${paramIdx}::text`);
      paramIdx++;
    }
    if (appDateTo) {
      paramsArr.push(appDateTo);
      conditions.push(`p.app_date <= $${paramIdx}::text`);
      paramIdx++;
    }

    // 文献类型
    if (kind) {
      if (kind === "I") conditions.push("p.kind IN ('A', 'B')");
      else {
        paramsArr.push(kind);
        conditions.push(`p.kind = $${paramIdx}`);
        paramIdx++;
      }
    }

    const countParams = [...paramsArr];
    // PostgreSQL 后备检索按标题和摘要的关键词命中数排序，标题权重更高。
    const relevanceTerms = [...new Set([...kw, ...required])];
    const relevanceScores =
      sortBy === "relevance" && !boundedRecall
        ? relevanceTerms.map((term) => {
            paramsArr.push(`%${term}%`);
            const index = paramIdx++;
            return `(CASE WHEN p.title::text ILIKE $${index} THEN 4 ELSE 0 END + CASE WHEN p.abstract::text ILIKE $${index} THEN 2 ELSE 0 END)`;
          })
        : [];
    const orderClause =
      sortBy === "pub_date_asc"
        ? "p.pub_date ASC NULLS LAST, p.id ASC"
        : sortBy === "relevance"
          ? `${relevanceScores.length ? relevanceScores.join(" + ") : "(0 + 0)"} DESC, p.pub_date DESC NULLS LAST, p.id ASC`
          : "p.pub_date DESC NULLS LAST, p.id ASC";

    paramsArr.push(limit);
    const limitIdx = paramIdx++;
    paramsArr.push(offset);
    const offsetIdx = paramIdx;

    const baseWhere = conditions.join(" AND ");

    const sql = `
      SELECT
        p.id,
        p.doc_number,
        p.pub_country,
        p.kind,
        p.title,
        p.abstract,
        p.app_date,
        p.pub_date,
        ${branches.length ? `ARRAY[${branches.join(", ")}] AS matched_groups,` : ""}
        (SELECT string_agg(name, '; ') FROM cnipa.patent_applicant WHERE patent_id = p.id) AS applicants,
        (SELECT string_agg(ipc_code, ', ') FROM cnipa.patent_ipc WHERE patent_id = p.id) AS ipc_codes
      FROM cnipa.patent p
      WHERE ${baseWhere}
      ${boundedRecall ? "" : `ORDER BY ${orderClause}`}
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `;

    const countSql = `SELECT COUNT(*)::int AS n FROM cnipa.patent p WHERE ${baseWhere}`;

    // 同一连接必须等待上一条查询完成，再发起下一条。
    const res = await client.query(sql, paramsArr);
    const countRes = includeTotal
      ? await client.query(countSql, countParams)
      : undefined;

    const items = res.rows.map((r) => ({
      id: r.id,
      docNumber: r.doc_number,
      country: r.pub_country || "",
      kind: r.kind || "",
      title: r.title || "",
      abstract: r.abstract || "",
      appDate: String(r.app_date || ""),
      pubDate:
        r.pub_date instanceof Date
          ? r.pub_date.toISOString().slice(0, 10)
          : String(r.pub_date || ""),
      applicant: r.applicants || "",
      ipcCodes: r.ipc_codes ? r.ipc_codes.split(", ") : [],
      ...(branches.length && Array.isArray(r.matched_groups) ? {
        retrievalRouteIds: branches.flatMap((_, i) => r.matched_groups[i] === true ? ["formula-group:" + i] : []),
      } : {}),
    }));

    return {
      total: countRes ? countRes.rows[0]?.n || 0 : items.length,
      ...(includeTotal ? {} : { totalIsExact: false }),
      limit,
      offset,
      items,
    };
  } finally {
    try {
      if (timeoutMs) await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
}

/** 公开号查询不是故障降级；保留筛选条件，并以独立游标恢复原结果页。 */
async function searchPatentNumberPage(
  params: PatentSearchParams,
): Promise<PatentSearchResponse> {
  let offset = 0;
  if (params.cursor) {
    const match = /^pn:(0|[1-9]\d{0,9})$/.exec(params.cursor);
    if (!match || Number(match[1]) > 2_147_483_647)
      throw new Error("分页游标无效");
    offset = Number(match[1]);
  }
  const result = await searchPatents(
    {
      ...params,
      browseAll: false,
      cursor: undefined,
      offset,
      timeoutMs: params.timeoutMs ?? 10000,
    },
    { backend: "postgres" },
  );
  return {
    ...result,
    paginatedAll: true,
    ...(result.items.length && offset + result.items.length < result.total
      ? { nextCursor: `pn:${offset + result.items.length}` }
      : {}),
  };
}

/** 工作台故障降级固定使用 PG，游标不能与 OpenSearch 的游标混用。 */
export async function searchPatentsPostgres(
  params: PatentSearchParams,
  reason: "unavailable" | "not_configured" = "unavailable",
): Promise<PatentSearchResponse> {
  const limit = params.limit ?? 10;
  let offset = 0;
  if (params.cursor) {
    const match = /^pg:(0|[1-9]\d{0,9})$/.exec(params.cursor);
    if (!match) throw new Error("分页游标无效");
    offset = Number(match[1]);
    if (offset > 2_147_483_647) throw new Error("分页游标无效");
  }
  let result: PatentSearchResponse;
  let degradedSample = false;
  try {
    result = await searchPatents(
      {
        ...params,
        searchScope: "title_abstract",
        offset,
        cursor: undefined,
        timeoutMs: params.timeoutMs ?? 3_000,
      },
      { backend: "postgres" },
    );
  } catch (error) {
    if (
      offset !== 0 ||
      !error ||
      typeof error !== "object" ||
      !("code" in error) ||
      error.code !== "57014"
    )
      throw error;
    // 大库无标题摘要索引时，完整排序或 COUNT 可能超时。仅在首页提供明确标注的有限候选。
    result = await searchPatents(
      {
        ...params,
        searchScope: "title_abstract",
        offset: 0,
        cursor: undefined,
        boundedRecall: true,
        includeTotal: false,
        timeoutMs: params.timeoutMs ?? 10_000,
      },
      { backend: "postgres" },
    );
    degradedSample = true;
  }
  return {
    ...result,
    degraded: true,
    effectiveSearchScope: "title_abstract",
    degradationNotice: `${reason === "not_configured" ? "未配置 OpenSearch，当前使用" : "OpenSearch 暂不可用，已降级为"}标题/摘要检索，未检索权利要求和说明书，也未进行语义匹配。${degradedSample ? `完整检索超时，仅展示最多 ${limit} 条未排序候选，未统计总数，也不支持翻页；结果可能不完整。` : ""}`,
    ...(degradedSample ? { degradedSample: true } : {}),
    paginatedAll: true,
    ...(!degradedSample &&
    offset + result.items.length < result.total &&
    result.items.length &&
    offset + result.items.length <= 2_147_483_647
      ? { nextCursor: `pg:${offset + result.items.length}` }
      : {}),
  };
}

export async function searchQaPatents(
  params: PatentSearchParams,
): Promise<PatentSearchResponse> {
  try {
    return await searchPatents({
      ...params,
      searchScope: params.searchScope ?? "title_abstract_claims",
    });
  } catch (error) {
    if (
      !(error instanceof OpenSearchNotConfiguredError) &&
      !(error instanceof OpenSearchUnavailableError)
    )
      throw error;

    const fallback = await searchPatents(
      { ...params, searchScope: "title_abstract", timeoutMs: 10_000 },
      { backend: "postgres" },
    );
    return { ...fallback, degraded: true, effectiveSearchScope: "title_abstract" };
  }
}
