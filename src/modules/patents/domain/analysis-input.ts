import { parsePatentNumber } from "./patent-number";

/** 从混合输入中提取文献号，其他文字保留为用户关注方向。 */
export function splitPatentAnalysisInput(text: string) {
  const numbers: string[] = [];
  const customFocus = text
    .replace(
      /(?<![a-z0-9])(?:CN\s*)?\d{7,13}(?:[A-Z]\d?)?(?![a-z0-9])/gi,
      (value) => {
        const number = parsePatentNumber(value);
        if (!number) return value;
        numbers.push(number.normalized);
        return "";
      },
    )
    .replace(/^\s*(?:专利公开号|公开号|公告号)\s*[:：]?/gm, "")
    .replace(/^[\s,，;；、：:]+|[\s,，;；、：:]+$/g, "")
    .trim();
  return { numbers: [...new Set(numbers)], customFocus };
}
