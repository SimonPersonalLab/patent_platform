import { RecommendationFeedback } from "./recommendation-feedback";
import type { WordEvidence } from "../server/services/keyword-recommendation/evidence";

export function KeywordEvidence({ entries, selected }: { selected: string[]; entries: { term: string; evidence?: WordEvidence }[] }) {
  if (!entries.some(item => item.evidence)) return null;
  return <details className="min-w-0 space-y-2 text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
    <summary className="cursor-pointer text-primary">查看词频与推荐依据</summary>
    <p>共现指与原词组任一词同时出现。新增指单独用 OR 扩展该词组时多命中的文献，相关性待核对。</p>
    {entries.map(({ term, evidence }) => {
      if (!evidence) return null;
      const { counts, score, sources, similarity, domain } = evidence;
      return <div key={term}>
        <p className="font-medium text-foreground">{term} · {sources.join("、")} · 综合分 {score}
          {evidence.role && ` · ${evidence.role}`}
          {similarity !== undefined && ` · 语义相似度 ${similarity.toFixed(3)}`}</p>
        {counts ? <p>全库 {counts.documents}/{counts.population} 篇，标题 {counts.title}、摘要 {counts.abstract}、权利要求 {counts.claims}，
          共现 {counts.together}，新增 {counts.additional}
          {counts.additionalInDomain !== undefined && `，其中同领域 ${counts.additionalInDomain} 篇`}
          {counts.domain !== undefined && `，${domain.join("、")} 领域 ${counts.domain} 篇`}</p> : <p>专利库统计暂不可用</p>}
      </div>;
    })}
    <RecommendationFeedback kind="keywords" offered={entries.map(item => item.term)} selected={selected} />
  </details>;
}
