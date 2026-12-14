/** 段落编号属于排版；在原稿和建议两侧使用同一规则排除。 */
export function optimizationNumbers(text: string): string[] {
  const prose = text.replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10))
    .replace(/^\s*(?:\[\d{4}\]|［\d{4}］)\s*/gm, "")
    .replace(/^\s*(?:\d+[、．)）]|\d+\.(?=\s|[^\d])|[（(]\d+[）)])\s*/gm, "");
  return (prose.match(/[+-]?\d+(?:\.\d+)?(?:\s*[%％])?/g) || []).map(value => value.replace(/\s/g, "").replace(/％/g, "%"));
}

export function unsupportedOptimizationNumbers(before: string, solution: string, after: string): string[] {
  const evidence = new Set(optimizationNumbers(`${before}\n${solution}`));
  return [...new Set(optimizationNumbers(after).filter(value => !evidence.has(value)))];
}
