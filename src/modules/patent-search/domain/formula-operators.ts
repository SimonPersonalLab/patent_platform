export type FormulaOperatorValue = "AND" | "OR" | "AND NOT" | "OR NOT";
export type FormulaOperator = { start: number; end: number; value: FormulaOperatorValue };

/** 与检索语法保持一致：引号内的文字、英文单词中的 AND/OR 不作为运算符。 */
export function getFormulaOperators(formula: string): FormulaOperator[] {
  const result: FormulaOperator[] = [];
  for (const token of formula.matchAll(/"[^"\r\n]*"|[()=]|[^\s()=]+/g)) {
    if (token[0].startsWith('"')) continue;
    const pattern = /^[A-HY](?:OR[A-HY])+$/i.test(token[0])
      ? /OR/gi
      : /(?<=[\u4e00-\u9fff])(AND|OR|NOT)(?=[\u4e00-\u9fff])/gi;
    const matches = /^(AND|OR)$/i.test(token[0])
      ? [{ index: 0, 0: token[0] }]
      : [...token[0].matchAll(pattern)];
    for (const match of matches) {
      const value = match[0].toUpperCase();
      if (value !== "AND" && value !== "OR") continue;
      const start = token.index! + match.index!;
      result.push({ start, end: start + match[0].length, value });
    }
  }
  return result.map(operator => {
    const not = /^\s+NOT\b/i.exec(formula.slice(operator.end));
    return not ? { ...operator, end: operator.end + not[0].length, value: `${operator.value} NOT` as FormulaOperatorValue } : operator;
  });
}

export function replaceFormulaOperator(formula: string, index: number, value: FormulaOperatorValue) {
  const operator = getFormulaOperators(formula)[index];
  if (!operator) return formula;
  return formula.slice(0, operator.start) + ` ${value} ` + formula.slice(operator.end);
}
