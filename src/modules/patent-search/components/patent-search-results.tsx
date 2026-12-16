import Link from "next/link";
import { PatentItem } from "@/modules/patents/domain/types";
import { Button } from "@/shared/ui/button";
import { PatentResultsLayout } from "@/modules/patents/components/patent-results-layout";
import { PatentText } from "@/modules/patents/components/patent-text";
import { PatentQuickAnalysis } from "@/modules/patents/components/patent-quick-analysis";
import { formatPublicationNumber } from "@/modules/patents/domain/patent-number";
import { ResultSourceLabels } from "@/modules/report/components/result-source-filter";
import type { ResultSource } from "@/modules/report/domain/result-sources";

interface PatentSearchResultsProps {
  results: PatentItem[];
  sources?: ResultSource[];
  searchFormulaConversationId?: string | null;
}

export function PatentSearchResults({
  results,
  sources,
  searchFormulaConversationId,
}: PatentSearchResultsProps) {
  return (
    <PatentResultsLayout>
      {results.map((patent) => (
        <div
          key={patent.id}
          className="@container/patent-card min-w-0 rounded-lg border border-border bg-card p-6 transition-all hover:shadow-md"
        >
          <div className="flex flex-col items-start gap-4 @min-[36rem]/patent-card:flex-row">
            <div className="min-w-0 flex-1">
              <div className="mb-2 flex items-center gap-2">
                <h4 className="break-words text-lg font-semibold text-foreground">
                  <PatentText>{patent.title}</PatentText>
                </h4>
              </div>
              <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 break-words text-sm text-muted-foreground">
                <span className="min-w-0">{formatPublicationNumber({ docNumber: patent.publicationNumber, kind: patent.kind })}</span>
                <span className="min-w-0">{patent.applicant}</span>
                <span>申请日：{patent.publicationDate || "日期未知"}</span>
              </div>
              <p className="break-words text-sm text-muted-foreground line-clamp-2">
                <span className="font-semibold">摘要：</span>
                <PatentText>{patent.abstract}</PatentText>
              </p>
              {sources && <ResultSourceLabels sources={sources} ids={patent.retrievalRouteIds} />}
            </div>
            <div className="flex shrink-0 flex-wrap gap-2"><PatentQuickAnalysis number={patent.publicationNumber} kind={patent.kind} title={patent.title} /><Button
              asChild
              variant="outline"
              size="sm"
              className="shrink-0 bg-transparent"
            >
              <Link
                href={`/patents/${patent.id}?returnTo=patent-search-formula${
                  searchFormulaConversationId
                    ? `&conversationId=${encodeURIComponent(searchFormulaConversationId)}`
                    : ""
                }`}
              >
                查看详情
              </Link>
            </Button></div>
          </div>
        </div>
      ))}
    </PatentResultsLayout>
  );
}
