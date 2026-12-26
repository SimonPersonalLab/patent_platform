export interface PatentSearchResult {
  passage?: import("./exploration").Passage;
  id: string;
  docNumber: string;
  country?: string;
  kind: string;
  title: string;
  abstract: string;
  appDate: string;
  pubDate: string;
  applicant: string;
  ipcCodes: string[];
  matchSources?: Array<"keyword" | "semantic">;
  /** 仅包含搜索引擎明确返回命中的原始检索路线 ID。 */
  retrievalRouteIds?: string[];
  matchedSnippets?: Record<string, string[]>;
}

export interface PatentSearchResponse {
  exploration?: import("./exploration").ExplorationSnapshot;
  degraded?: boolean;
  effectiveSearchScope?: "title_abstract";
  degradationNotice?: string;
  degradedSample?: boolean;
  paginatedAll?: boolean;
  nextCursor?: string;
  total: number;
  totalIsExact?: boolean;
  limit: number;
  offset: number;
  items: PatentSearchResult[];
  retrieval?: {
    backend: "opensearch";
    vector: { status: string; count: number };
    warnings: string[];
    windowed?: boolean;
  };
}

export type PatentSortBy = "pub_date_desc" | "pub_date_asc" | "relevance";

export interface PatentSearchParams {
  keywordGroups?: Array<{ keywords: string[]; operator: "AND" | "OR" }>;
  browseAll?: boolean;
  /** 浏览结果时，仅保留通过原检索条件校验的语义候选。 */
  semanticOnly?: boolean;
  cursor?: string;
  searchScope?: "title_abstract" | "title_abstract_claims" | "all";
  /** 按公开文献号精确查询，供工作台和问答共用。 */
  docNumber?: string;
  timeoutMs?: number;
  /** 少量问答召回无需遍历全库统计总数。 */
  includeTotal?: boolean;
  /** 问答仅取有限匹配样本，避免无排序索引时全表排序。 */
  boundedRecall?: boolean;
  formula?: string;
  /** 仅显式的外层并集可按组标注命中，默认不启用。 */
  traceFormulaGroups?: boolean;
  id?: string;
  /** OpenSearch 默认检索标题、摘要及权利要求；旧 PostgreSQL 后端仍仅检索标题摘要。 */
  keywords?: string[];
  /** 标题或摘要命中任一排除词即剔除，与正向检索范围独立。 */
  excludedKeywords?: string[];
  /** 人工填写的关键词布尔表达式，优先于平铺词表及同义词分组。 */
  keywordExpression?: string;
  /** 多关键词命中方式；检索计划中的技术关系路由使用 all。 */
  keywordMatch?: "any" | "all";
  /** 问答从用户原始问题保留的必要主题词，与关键词召回独立按 AND 约束。 */
  requiredKeywords?: string[];
  /** IPC 分类号前缀(如 G06F 匹配所有子类) */
  ipcCodes?: string[];
  /** 申请人模糊匹配 */
  applicant?: string;
  /** 公开日范围-起始(YYYY-MM-DD) */
  dateFrom?: string;
  /** 公开日范围-结束(YYYY-MM-DD) */
  dateTo?: string;
  /** 申请日范围-起始(YYYY-MM-DD)，与公开日独立。 */
  appDateFrom?: string;
  /** 申请日范围-结束(YYYY-MM-DD)，与公开日独立。 */
  appDateTo?: string;
  /** 文献类型过滤(如 B / U / A / S) */
  kind?: string;
  /** 排序方式 */
  sortBy?: PatentSortBy;
  /** 分页大小,默认 20 */
  limit?: number;
  /** 分页偏移量,默认 0 */
  offset?: number;
}
