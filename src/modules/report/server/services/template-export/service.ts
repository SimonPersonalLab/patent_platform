import type { ReportData } from "../../../contracts/export";
import { readFile } from "fs/promises";
import { join } from "path";
import AdmZip from "adm-zip";
import { formatEvaluationSummary } from "../../../domain/evaluation-summary";
import { reportBodyParagraphs } from "../../../domain/report-body";
import { formatReportReference } from "../../../domain/report-reference-format";

export async function generateReportDocumentFromTemplate(
  data: ReportData,
): Promise<Buffer> {
  const {
    proposalName,
    ipcList,
    generatedFormula,
    searchResults,
    usageProspect,
    authorizationProspect,
    proposalGrade,
    conclusion,
  } = data;
  const templatePath = join(process.cwd(), "public", "检索报告模板.docx");
  const templateBuffer = await readFile(templatePath);

  const zip = new AdmZip(templateBuffer);

  let documentXml = zip.readAsText("word/document.xml");
  if (data.searchInfo?.semanticInputs.length)
    documentXml = documentXml.replace("检索词（或检索式）", "检索信息");

  // 在模板原有三段中填入完整行，保留段落属性与字体，不额外追加评估字段段落。
  const summary = formatEvaluationSummary(data);
  documentXml = documentXml.replace(/<w:tr\b[^>]*>[\s\S]*?<\/w:tr>/g, (row) => {
    if (!row.includes("提案等级")) return row;
    return row.replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g, (paragraph) => {
      const text = paragraph.replace(/<[^>]+>/g, "");
      const line = text.includes("提案等级") ? summary.gradeLine : text.includes("授权前景") ? summary.authorizationLine : text.includes("用途前景") ? summary.usageLine : undefined;
      if (!line) return paragraph;
      const start = paragraph.match(/^<w:p\b[^>]*>/)![0];
      const paragraphProperties = paragraph.match(/<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/)?.[0] || "";
      const run = paragraph.replace(paragraphProperties, "").match(/<w:r\b[^>]*>[\s\S]*?<\/w:r>/)?.[0] || "";
      const runProperties = run.match(/<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/)?.[0] || "";
      return `${start}${paragraphProperties}<w:r>${runProperties}<w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`;
    });
  });

  const ipcCodes = ipcList.map((ipc) => ipc.code).join("、");

  const replacements: Record<string, string> = {
    提案名称: proposalName,
    检索日期: data.searchDate || new Date().toLocaleDateString("zh-CN"),
    检索领域: ipcCodes || "未使用",
    检索式: generatedFormula,
    提案等级: proposalGrade,
    授权前景: authorizationProspect,
    用途前景: usageProspect,
  };

  for (const [placeholder, value] of Object.entries(replacements)) {
    // 模板占位符位于 w:t 中，只插入文本；换行仍保留在同一个合法的 w:r 内。
    const escapedValue = escapeXml(value).replace(/\r?\n/g, '</w:t><w:br/><w:t xml:space="preserve">');
    const pattern = new RegExp(
      `{{[^}]*${escapeRegExp(placeholder)}[^}]*}}`,
      "g",
    );
    documentXml = documentXml.replace(pattern, () => escapedValue);
  }

  // 模板把结论占位符拆到多个文本节点中，末尾还含一个空段。保留原标签，正文逐段排版。
  documentXml = documentXml.replace(/<w:tc\b[^>]*>[\s\S]*?<\/w:tc>/g, cell => {
    if (cell.replace(/<[^>]+>/g, "").trim() !== "结论：{{结论}}") return cell;
    return cell.replace(/<w:p\b[\s\S]*<\/w:p>/, () => wordParagraph("结论：") + bodyParagraphs(conclusion));
  });
  documentXml = processSearchResults(documentXml, searchResults);

  zip.addFile("word/document.xml", Buffer.from(documentXml, "utf-8"));

  return zip.toBuffer();
}

function processSearchResults(
  documentXml: string,
  searchResults: ReportData["searchResults"],
): string {
  const pattern = /<w:tr w14:paraId="04A067BB">[\s\S]*?<\/w:tr>/;
  return documentXml.replace("<w:t>摘要信息（申请人、相似技术点）</w:t>", "<w:t>摘要信息</w:t>").replace(pattern, templateRow => {
    const row = templateRow.replace(/ w14:paraId="[^"]*"/g, "");
    return searchResults.map(item => {
      const { category, referenceLines, comparison } = formatReportReference(item);
      const cells = [
        wordParagraph(category),
        referenceLines.map(line => wordParagraph(line, { after: 120 })).join(""),
        bodyParagraphs(comparison.join("\n")) || "<w:p/>",
      ];
      let cell = 0;
      return row.replace(/(<w:tc><w:tcPr>[\s\S]*?<\/w:tcPr>)[\s\S]*?(<\/w:tc>)/g,
        (_, properties, end) => properties + cells[cell++] + end);
    }).join("");
  });
}

function bodyParagraphs(text: string) {
  return reportBodyParagraphs(text).map(line => wordParagraph(line.text, { indent: line.indent })).join("");
}

function wordParagraph(text: string, { after = 0, indent }: { after?: number; indent?: boolean } = {}) {
  // 以百分之一行、百分之一字符指定段后半行和首行两字符。440 缇对应模板的 11 磅正文字号。
  const properties = indent === undefined
    ? `<w:spacing w:after="${after}"/>`
    : '<w:spacing w:before="0" w:after="120" w:afterLines="50"/>' + (indent
      ? '<w:ind w:firstLine="440" w:firstLineChars="200"/><w:jc w:val="both"/>'
      : '<w:jc w:val="left"/>');
  const runProperties = '<w:rPr><w:rFonts w:hint="eastAsia"/><w:color w:val="000000"/></w:rPr>';
  const runs = text.split(/\r?\n/).map(line =>
    '<w:r>' + runProperties + '<w:t xml:space="preserve">' + escapeXml(line) + '</w:t></w:r>',
  ).join("<w:r><w:br/></w:r>");
  return '<w:p><w:pPr>' + properties + '</w:pPr>' + runs + '</w:p>';
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
