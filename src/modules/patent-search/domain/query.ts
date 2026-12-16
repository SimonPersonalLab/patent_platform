import { parsePatentFormula, type PatentFormulaNode } from "./formula";
import type { PatentSearchParams } from "../contracts/search";
import type { Json } from "../contracts/opensearch";
import { normalizeKeywordGroups } from "./formula-builder";
import { parseKeywordExpression } from "./keyword-expression";

export const normalizeIpc = (value: string) =>
  value
    .replace(/\s/g, "")
    .replace(/\(\d{4}\.\d{2}\)$/, "")
    .toUpperCase();
export const keywordFields = (scope: PatentSearchParams["searchScope"]) =>
  scope === "title_abstract"
    ? ["title^4", "abstract^2"]
    : scope === "all"
      ? ["title^4", "abstract^2", "claims_text^2", "description_text"]
      : ["title^4", "abstract^2", "claims_text^2"];

export function filtersFor(params: PatentSearchParams): Json[] {
  const filters: Json[] = [];
  const excluded = [
    ...new Set(
      (params.excludedKeywords || [])
        .map((term) => term.trim())
        .filter(Boolean),
    ),
  ];
  if (excluded.length)
    filters.push({
      bool: {
        must_not: excluded.map((term) => phrase(term, ["title", "abstract"])),
      },
    });
  for (const term of params.requiredKeywords || []) {
    if (term.trim())
      filters.push({
        multi_match: {
          query: term.trim(),
          fields: ["title", "abstract"],
          type: "phrase",
        },
      });
  }
  if (params.ipcCodes?.length)
    filters.push({
      bool: {
        should: params.ipcCodes.map((code) => ({
          prefix: { ipc_codes: normalizeIpc(code) },
        })),
        minimum_should_match: 1,
      },
    });
  if (params.applicant)
    filters.push({ match_phrase: { applicant: params.applicant } });
  if (params.kind)
    filters.push(
      params.kind === "I"
        ? { terms: { kind: ["A", "B"] } }
        : { term: { kind: params.kind } },
    );
  if (params.dateFrom || params.dateTo)
    filters.push({
      range: {
        pub_date: {
          ...(params.dateFrom ? { gte: params.dateFrom } : {}),
          ...(params.dateTo ? { lte: params.dateTo } : {}),
        },
      },
    });
  if (params.appDateFrom || params.appDateTo)
    filters.push({
      range: {
        app_date: {
          ...(params.appDateFrom ? { gte: params.appDateFrom } : {}),
          ...(params.appDateTo ? { lte: params.appDateTo } : {}),
        },
      },
    });
  return filters;
}

function phrase(value: string, fields: string[]): Json {
  return { multi_match: { query: value, fields, type: "phrase" } };
}

export function formulaToQuery(node: PatentFormulaNode): Json {
  if (node.type === "and")
    return {
      bool: { must: [formulaToQuery(node.left), formulaToQuery(node.right)] },
    };
  if (node.type === "or")
    return {
      bool: {
        should: [formulaToQuery(node.left), formulaToQuery(node.right)],
        minimum_should_match: 1,
      },
    };
  if (node.type === "not")
    return { bool: { must_not: [formulaToQuery(node.child)] } };
  // 通配符必须显式使用；普通中文关键词走倒排索引，不生成前导通配符。
  const fields: Record<string, string[]> = {
    FULL: keywordFields("all"),
    TIAB: ["title", "abstract"],
    TI: ["title"],
    AB: ["abstract"],
    CL: ["claims_text"],
    DESC: ["description_text"],
    PA: ["applicant"],
    PN: ["doc_number"],
  };
  if (node.field === "IPC" || node.field === "CPC") {
    const value = normalizeIpc(node.value);
    const field = node.field === "IPC" ? "ipc_codes" : "cpc_codes";
    return value.includes("*")
      ? { wildcard: { [field]: value.endsWith("*") ? value : `${value}*` } }
      : { prefix: { [field]: value } };
  }
  if (node.value.includes("*")) {
    if (!["PA", "PN"].includes(node.field))
      throw new Error(
        "文本字段暂不支持星号通配符，请使用短语或布尔运算；IPC/CPC 可使用前缀通配符",
      );
    return {
      bool: {
        should: fields[node.field].map((field) => ({
          wildcard: {
            [field === "applicant" ? "applicant.keyword" : field]: {
              value: `*${node.value.replace(/[?\\]/g, "\\$&")}*`,
              case_insensitive: true,
            },
          },
        })),
        minimum_should_match: 1,
      },
    };
  }
  if (node.field === "PN")
    return {
      wildcard: {
        doc_number: {
          value: `*${node.value.replace(/[?\\]/g, "\\$&")}*`,
          case_insensitive: true,
        },
      },
    };
  return phrase(node.value, fields[node.field]);
}

export function containsDescription(node: PatentFormulaNode): boolean {
  return node.type === "term"
    ? node.field === "DESC"
    : node.type === "not"
      ? containsDescription(node.child)
      : containsDescription(node.left) || containsDescription(node.right);
}

export function lexicalQuery(params: PatentSearchParams): Json {
  // 工作台中的简式沿用逐特征检索的全文范围，显式 TIAB 等字段始终优先。
  if (params.formula)
    return formulaToQuery(parsePatentFormula(params.formula, params.searchScope === "all" ? "FULL" : "TIAB"));
  if (params.keywordExpression) {
    function compile(node: PatentFormulaNode, negated = false): Json {
      if (node.type === "term")
        return phrase(
          node.value,
          negated ? ["title", "abstract"] : keywordFields(params.searchScope),
        );
      if (node.type === "not")
        return { bool: { must_not: [compile(node.child, !negated)] } };
      const clauses = [
        compile(node.left, negated),
        compile(node.right, negated),
      ];
      return node.type === "and"
        ? { bool: { must: clauses } }
        : { bool: { should: clauses, minimum_should_match: 1 } };
    }
    return compile(parseKeywordExpression(params.keywordExpression).tree);
  }
  if (params.keywordGroups || params.browseAll) {
    const groups = normalizeKeywordGroups(
      params.keywords || [],
      params.keywordGroups,
    );
    if (!groups.length) return { match_all: {} };
    return {
      bool: {
        must: groups.map((group) => ({
          bool: {
            should: group.keywords.map((term) =>
              phrase(term, keywordFields(params.searchScope)),
            ),
            minimum_should_match: 1,
          },
        })),
      },
    };
  }
  const clauses = (params.keywords || [])
    .filter((word) => word.trim())
    .map((word) => phrase(word.trim(), keywordFields(params.searchScope)));
  if (!clauses.length) return { match_all: {} };
  return params.keywordMatch === "all"
    ? { bool: { must: clauses } }
    : { bool: { should: clauses, minimum_should_match: 1 } };
}

export const sourceFields = [
  "patent_id",
  "doc_number",
  "country",
  "kind",
  "title",
  "abstract",
  "app_date",
  "pub_date",
  "applicant",
  "ipc_codes",
  "content_version",
];

export function searchSort(params: PatentSearchParams): Json[] {
  return params.sortBy === "relevance" || params.boundedRecall
    ? [{ _score: "desc" }, { patent_id: "asc" }]
    : [
        {
          pub_date: {
            order: params.sortBy === "pub_date_asc" ? "asc" : "desc",
            missing: "_last",
            unmapped_type: "date",
          },
        },
        { patent_id: "asc" },
      ];
}
