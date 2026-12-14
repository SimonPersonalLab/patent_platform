"use client";

import { Fragment } from "react";
import { getFormulaOperators, replaceFormulaOperator, type FormulaOperatorValue } from "../domain/formula-operators";

export function FormulaOperatorEditor({ formula, onChange, disabled = false }: {
  formula: string;
  onChange: (formula: string) => void;
  disabled?: boolean;
}) {
  const operators = getFormulaOperators(formula);
  if (!operators.length) return null;
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">直接选择逻辑关系：AND（同时满足），OR（满足任一），NOT（排除，写作 AND NOT）。修改会同步到下方检索式。</p>
      <div aria-label="检索式逻辑关系" className="rounded-lg border bg-muted/30 p-3 font-mono text-sm leading-loose [overflow-wrap:anywhere]">
        {operators.map((operator, index) => (
          <Fragment key={index}>
            <span className="whitespace-pre-wrap">{formula.slice(index ? operators[index - 1].end : 0, operator.start)}</span>
            <select
              aria-label={`第 ${index + 1} 处逻辑关系`}
              className="mx-1 min-h-9 rounded-md border border-input bg-background px-2 text-sm font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              value={operator.value}
              disabled={disabled}
              onChange={(event) => onChange(replaceFormulaOperator(formula, index, event.target.value as FormulaOperatorValue))}
            >
              <option value="AND">AND</option>
              <option value="OR">OR</option>
              <option value="AND NOT">NOT（排除）</option>
              {operator.value === "OR NOT" && <option value="OR NOT">OR NOT</option>}
            </select>
          </Fragment>
        ))}
        <span className="whitespace-pre-wrap">{formula.slice(operators[operators.length - 1].end)}</span>
      </div>
    </div>
  );
}
