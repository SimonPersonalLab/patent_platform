"use client";
import Link from "next/link";
import { Button } from "@/shared/ui/button";
import { PatentQuickAnalysis } from "@/modules/patents/components/patent-quick-analysis";
import { ReportFeatureMatchSummary, type FeatureMatchSummary } from "./report-feature-match-summary";
import { ClassificationTypeLabel, ReportClassificationValidation } from "./report-classification-validation";
import type { ReviewedClassification } from "../contracts/classification";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { buildFeatureTree } from "../domain/feature-tree";
import { formatDisclosureEvidence } from "../domain/classification-display";
import { patentReportDetailHref, rememberPatentReportLocation } from "@/modules/patent-search/client/navigation";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import {
  formatPatentPublicationNumber,
  getReportComparisonSummary,
  type ComparisonSummary,
  type FeatureComparison,
} from "@/modules/report/domain/comparison-summary";

type Category = "X" | "Y" | "A" | "EXCLUDE" | "REVIEW_REQUIRED";
type ComparisonRow = {
  patent: FeatureMatchSummary & {
    id: string;
    title: string;
    docNumber: string;
    kind?: string;
    source?: "database" | "uploaded";
  };
  classification: Pick<ReviewedClassification, "candidateCategory" | "judgmentPath" | "ruleValidation" | "manualReview"> & {
    category: Category;
    featureMappings: FeatureComparison[];
    comparisonSummary?: ComparisonSummary;
  };
};

const categoryStyle: Record<Category, string> = {
  X: "border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300",
  Y: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300",
  A: "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-300",
  EXCLUDE: "border-border bg-muted text-muted-foreground",
  REVIEW_REQUIRED: "border-border bg-muted text-muted-foreground",
};
const categoryLabel: Record<Category, string> = {
  X: "X",
  Y: "Y",
  A: "A",
  EXCLUDE: "不纳入报告",
  REVIEW_REQUIRED: "待人工复核",
};

export function ClassificationTable({
  items,
  disabled,
  categoryDisabled,
  evidenceOnly,
  showEvidence,
  onRequestScheme,
  onCategoryChange,
  conversationId,
  plan,
}: {
  items: ComparisonRow[];
  disabled?: boolean;
  categoryDisabled?: boolean;
  evidenceOnly?: boolean;
  showEvidence?: boolean;
  onRequestScheme?: () => void;
  onCategoryChange: (index: number, category: Category) => void;
  conversationId?: string | null;
  plan?: RetrievalPlan;
}) {
  const displayIds = plan ? buildFeatureTree(plan).displayIds : undefined;
  if (!items.length) return <p className="text-sm text-muted-foreground">本次分析未保留对比文献。</p>;
  return (
    <div className="overflow-hidden rounded-xl border">
      <Table className="block w-full">
        <caption className="sr-only">
          {evidenceOnly ? "对比文献逐项证据与方案归属核对状态" : "对比专利与技术方案的相同点、不同点及专利类型"}
        </caption>
        <TableHeader className="sr-only">
          <TableRow className="hover:bg-transparent">
            <TableHead scope="col" className="h-14 w-[28%] px-4 font-semibold">
              专利信息
            </TableHead>
            <TableHead scope="col" className="h-14 w-[27%] px-4 font-semibold">
              相同点
            </TableHead>
            <TableHead scope="col" className="h-14 w-[27%] px-4 font-semibold">
              不同点
            </TableHead>
            <TableHead scope="col" className="h-14 w-[18%] px-4 font-semibold">
              专利类型
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="block">
          {items.map((item, index) => {
            const summary = getReportComparisonSummary(item.classification);
            const number = formatPatentPublicationNumber(item.patent);
            return (
              <TableRow
                key={item.patent.id}
                data-excluded={item.classification.category === "EXCLUDE" || undefined}
                className="grid grid-cols-1 gap-4 p-4 data-[excluded]:bg-muted/40 sm:grid-cols-[minmax(0,1fr)_9rem] sm:p-5"
              >
                <TableCell className="col-start-1 row-start-1 min-w-0 whitespace-normal break-words p-0 align-top">
                  <p className="font-semibold text-primary">
                    {conversationId && item.patent.source !== "uploaded" ? (
                      <Link href={patentReportDetailHref(item.patent.id, conversationId)} prefetch={false}
                        aria-disabled={disabled} tabIndex={disabled ? -1 : undefined}
                        onClick={event => {
                          if (disabled) return event.preventDefault();
                          rememberPatentReportLocation(conversationId);
                        }}
                        className="underline-offset-4 hover:underline aria-disabled:pointer-events-none aria-disabled:opacity-50" aria-label={`查看${item.patent.title}的专利详情`}>
                        {number} · 查看详情
                      </Link>
                    ) : number}
                  </p>
                  <p className="mt-1 text-base font-semibold leading-6">
                    {item.patent.title}
                  </p>
                  <ReportFeatureMatchSummary patent={item.patent} />
                  {item.patent.source !== "uploaded" && <div className="mt-3"><PatentQuickAnalysis number={number} title={item.patent.title} disabled={disabled} /></div>}
                  {(evidenceOnly || showEvidence) && item.classification.featureMappings.length > 0 && <details className="mt-3 text-sm">
                    <summary className="cursor-pointer font-medium">查看逐项证据</summary>
                    <ul className="mt-2 space-y-3">
                      {item.classification.featureMappings.map((mapping, index) => <li key={index}>
                        <p className="font-medium">{mapping.targetFeature}</p>
                        <p className="whitespace-pre-wrap break-words text-muted-foreground">
                          {formatDisclosureEvidence(mapping.referenceDisclosure)}
                        </p>
                      </li>)}
                    </ul>
                  </details>}
                </TableCell>
                <TableCell className="grid min-w-0 gap-1 whitespace-normal break-words p-0 leading-6 sm:col-span-2 sm:grid-cols-[5rem_minmax(0,1fr)]">
                  <span className="mb-1 block text-xs text-muted-foreground">
                    相同点
                  </span>
                  {summary.similarities}
                </TableCell>
                <TableCell className="grid min-w-0 gap-1 whitespace-normal break-words p-0 leading-6 sm:col-span-2 sm:grid-cols-[5rem_minmax(0,1fr)]">
                  <span className="mb-1 block text-xs text-muted-foreground">
                    不同点
                  </span>
                  {summary.differences}
                </TableCell>
                <TableCell className="col-start-1 row-start-2 min-w-0 whitespace-normal [overflow-wrap:anywhere] p-0 align-top sm:col-start-2 sm:row-start-1">
                  {evidenceOnly ? <>
                    <span className="mb-1 block text-xs text-muted-foreground">专利类型</span>
                    {onRequestScheme ? (
                      <Button type="button" size="sm" variant="outline" className="w-full"
                        aria-label={`为${item.patent.title}确认方案`} disabled={disabled || categoryDisabled} onClick={onRequestScheme}>
                        先确认方案
                      </Button>
                    ) : <p className="text-sm font-medium text-muted-foreground">{categoryLabel[item.classification.category]}</p>}
                    <ReportClassificationValidation result={item.classification} displayIds={displayIds} plan={plan} />
                  </> : <>
                    <ClassificationTypeLabel title={item.patent.title} disabled={disabled} scopeConfirmed={showEvidence}
                      result={item.classification} displayIds={displayIds} plan={plan} />
                    <Select
                      value={item.classification.category}
                      disabled={disabled || categoryDisabled}
                      onValueChange={(category: Category) =>
                        onCategoryChange(index, category)
                      }
                    >
                      <SelectTrigger
                        aria-label={`${item.patent.title}的专利类型`}
                        className={`w-full min-w-0 justify-between gap-1 rounded-lg px-2 font-semibold ${categoryStyle[item.classification.category]}`}
                      >
                        <SelectValue>
                          {categoryLabel[item.classification.category]}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="X">X</SelectItem>
                        <SelectItem value="Y">Y</SelectItem>
                        <SelectItem value="A">A</SelectItem>
                        <SelectItem value="REVIEW_REQUIRED">
                          待人工复核
                        </SelectItem>
                        <SelectItem value="EXCLUDE">不纳入报告</SelectItem>
                      </SelectContent>
                    </Select>
                    {item.classification.manualReview && (
                      <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
                        人工修改 · 原为{categoryLabel[item.classification.manualReview.originalCategory]}
                      </p>
                    )}
                  </>}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
