import { patentNumberForAnalysis } from "@/modules/patents/domain/patent-number";
import { MAX_SELECTED_PATENTS } from "./search-conditions";

export type Publication = { title: string; docNumber: string; kind?: string; pubDate?: string };
export const MAX_REFERENCE_FILES = 10;
export const MAX_REFERENCE_FILE_SIZE = 10 * 1024 * 1024;

export function splitPublicationNumbers(value: string) {
  return value.normalize("NFKC").toUpperCase().trim().split(/[\s,，、;；]+/u).filter(Boolean);
}

export function publicationIssue(numbers: string[], existing: Publication[] = [], count = 0) {
  if (!numbers.length) return "请输入公开号，例如 CN210576040U";
  if (numbers.length + count > MAX_SELECTED_PATENTS) return `已选专利和公开号合计最多 ${MAX_SELECTED_PATENTS} 篇`;
  const seen = new Set(existing.map(item => patentNumberForAnalysis(item.docNumber || "", item.kind)));
  for (const value of numbers) {
    if (!/^CN\d{7,9}(?:[A-Z]\d?)?$/.test(value))
      return `公开号「${value.slice(0, 30)}」格式有误，请填写 CN 开头的公开号，例如 CN210576040U`;
    if (seen.has(value)) return `${value} 已在对比文献中，请勿重复添加`;
    seen.add(value);
  }
  return null;
}

export function fileIssue(file: Pick<File, "name" | "size">) {
  if (!/\.(doc|docx|pdf|txt)$/i.test(file.name)) return "仅支持 DOC、DOCX、PDF 或 TXT 格式";
  if (file.name.length > 300) return "文件名过长，请缩短文件名后再上传";
  if (!file.size) return "文件为空";
  if (file.size > MAX_REFERENCE_FILE_SIZE) return "单篇文件不能超过 10 MB";
  return null;
}

// 上传入口和服务端在解析前检查文件内容是否与扩展名相符。
export function referenceHeaderIssue(name: string, bytes: Uint8Array) {
  const starts = (...header: number[]) => header.every((value, i) => bytes[i] === value);
  const valid = /\.pdf$/i.test(name) ? new TextDecoder().decode(bytes).includes("%PDF-")
    : /\.docx$/i.test(name) ? starts(80, 75, 3, 4)
    : /\.doc$/i.test(name) ? starts(208, 207, 17, 224, 161, 177, 26, 225) || starts(123, 92, 114, 116, 102)
    : !bytes.includes(0) && !starts(80, 75, 3, 4) && !starts(37, 80, 68, 70);
  return valid ? null : "文件内容与扩展名不符，请检查文件格式";
}
