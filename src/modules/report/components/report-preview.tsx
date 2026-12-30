"use client";

import type { ReportData } from "@/modules/report/contracts/export";
import { formatEvaluationSummary } from "@/modules/report/domain/evaluation-summary";
import { reportBodyParagraphs } from "@/modules/report/domain/report-body";
import { formatReportReference } from "@/modules/report/domain/report-reference-format";
import { Label } from "@/shared/ui/label";
import { SectionNavigation, SectionNavigationButton } from "@/shared/ui/section-navigation";
import { Textarea } from "@/shared/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";

function ReportBody({ text }: { text: string }) {
  return (
    <div className="space-y-[0.5lh] whitespace-pre-wrap break-words">
      {reportBodyParagraphs(text).map((line, index) => (
        <p key={index} className={line.indent ? "indent-[2em] text-justify" : "text-left"}>{line.text}</p>
      ))}
    </div>
  );
}

function SearchInformation({ data }: { data: ReportData }) {
  const info = data.searchInfo;
  const formula = info?.formula ?? data.generatedFormula;
  if (!formula && !info?.semanticInputs.length && !info?.scope.length)
    return <p className="text-sm text-muted-foreground">未保存检索条件</p>;
  return <div className="min-w-0 space-y-4 text-sm leading-6 [overflow-wrap:anywhere]">
    {formula && <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h4 className="font-medium">检索式检索</h4>
        {info?.formulaHits != null && <span className="text-xs tabular-nums text-muted-foreground">命中 {info.formulaHits} 篇</span>}
      </div>
      <p className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/60 px-3 py-2.5 font-mono">{formula}</p>
    </div>}
    {info && info.semanticInputs.length > 0 && <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h4 className="font-medium">语义检索</h4>
        {info.connector && <span className="text-xs text-muted-foreground">特征关系 {info.connector}</span>}
        {info.semanticHits != null && <span className="ml-auto text-xs tabular-nums text-muted-foreground">命中 {info.semanticHits} 篇</span>}
      </div>
      <ul className="max-h-72 divide-y overflow-y-auto rounded-lg bg-muted/60 px-3">
        {info.semanticInputs.map(({ label, text }, index) => (
          <li key={index} className="flex items-start gap-3 py-2.5">
            {label && <span className="max-w-[35%] shrink-0 font-mono text-xs font-semibold leading-6 text-primary">{label}</span>}
            <span className="min-w-0 whitespace-pre-wrap">{text}</span>
          </li>
        ))}
      </ul>
      {info.semanticNote && <p className="text-xs leading-5 text-muted-foreground">{info.semanticNote}</p>}
    </div>}
    {info?.overlap && <p className="font-medium tabular-nums">{info.overlap}</p>}
    {!!info?.scope.length && <p className="text-muted-foreground">{info.scope.join(" · ")}</p>}
  </div>;
}

export function ReportPreview({
  data,
  onConclusionChange,
  disabled = false,
}: {
  data: ReportData;
  onConclusionChange?: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <article
      aria-label="完整专利检索报告"
      className="space-y-7 [&>section]:scroll-mt-20"
    >
      <header className="mb-4 space-y-2">
        <h2 className="text-xl font-semibold">专利检索报告</h2>
        <p className="break-words font-medium">提案名称：{data.proposalName}</p>
        <p className="text-sm text-muted-foreground">
          检索日期：{data.searchDate}
        </p>
      </header>
      <SectionNavigation label="报告目录">
        {["检索信息", "对比结果", "提案评估", "结论与建议"].map((title, index) => (
          <SectionNavigationButton key={title} disabled={disabled}
            onClick={event => {
              const section = event.currentTarget.closest("article")?.querySelectorAll("section")[index];
              section?.scrollIntoView({ block: "start" });
              section?.focus({ preventScroll: true });
            }}>{title}</SectionNavigationButton>
        ))}
      </SectionNavigation>
      <section tabIndex={-1} className="space-y-3" aria-label="检索信息">
        <h3 className="font-semibold">检索信息</h3>
        <SearchInformation data={data} />
      </section>
      <section tabIndex={-1} className="space-y-3" aria-label="相关文献及对比结果">
        <h3 className="font-semibold">相关文献及对比结果</h3>
        <p className="text-xs text-muted-foreground">公开/公告号及专利名称</p>
        {data.searchResults.length ? (
          <div className="overflow-hidden rounded-lg border">
            <Table className="block w-full">
              <caption className="sr-only">
                纳入报告的对比专利、相同点、不同点和专利类型
              </caption>
              <TableHeader className="sr-only">
                <TableRow>
                  <TableHead scope="col" className="w-[10%]">
                    类型
                  </TableHead>
                  <TableHead scope="col" className="w-[38%] whitespace-normal">
                    引用文件（公开/公告号及专利名称）
                  </TableHead>
                  <TableHead scope="col" className="w-[52%] whitespace-normal">
                    摘要信息
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="block">
                {data.searchResults.map((item) => {
                  const { category, referenceLines, comparison } = formatReportReference(item);
                  return (
                    <TableRow key={JSON.stringify([item.scopeId, item.id])} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 p-4 hover:bg-transparent sm:p-5">
                      <TableCell className="rounded-md bg-accent px-3 py-1.5 text-center font-semibold text-primary">{category}</TableCell>
                      <TableCell className="whitespace-normal break-words p-0 leading-6">
                        {referenceLines.map((line, index) => <p key={index}
                          className={referenceLines.length > 1 && index === 0 ? "font-mono text-xs text-muted-foreground" : "text-base font-semibold"}>
                          {index === 1 ? item.title : line}
                        </p>)}
                      </TableCell>
                      <TableCell className="col-span-2 whitespace-normal bg-card p-0 pt-2 align-top leading-6 text-foreground">
                        <ReportBody text={comparison.join("\n")} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            本次没有可纳入报告的 X、Y、A 类文献。
          </p>
        )}
        <p className="text-xs leading-5 text-muted-foreground">
          X：单篇文献对应完整方案；Y：与其他文献组合评价；A：相关背景或部分技术内容。
        </p>
      </section>
      <section tabIndex={-1} className="space-y-3" aria-label="用户确认的提案评估">
        <h3 className="font-semibold">{data.evaluationAutomatic ? "提案评估（根据已确认事实自动计算）" : data.evaluationConfirmed === false ? "提案评估（待用户确认）" : "提案评估（用户确认）"}</h3>
        <div className="space-y-2 rounded-xl bg-muted/50 p-4 text-sm leading-7">
          {Object.entries(formatEvaluationSummary(data)).map(([key, text]) => <p key={key}>{text}</p>)}
        </div>
      </section>
      <section tabIndex={-1} className="space-y-3" aria-label="结论与建议">
        {onConclusionChange ? (
          <>
            <Label htmlFor="final-report-conclusion" className="font-semibold">
              结论与建议
            </Label>
            <Textarea
              id="final-report-conclusion"
              disabled={disabled}
              className="min-h-40 resize-y p-4 text-justify leading-7"
              maxLength={20_000}
              value={data.conclusion}
              onChange={(event) => onConclusionChange(event.target.value)}
            />
          </>
        ) : (
          <>
            <h3 className="font-semibold">结论与建议</h3>
            <div className="text-sm leading-7">
              <ReportBody text={data.conclusion} />
            </div>
          </>
        )}
      </section>
    </article>
  );
}
