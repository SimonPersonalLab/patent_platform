require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { AnalysisWorkflow } = require("../../src/modules/patents/components/analysis-workflow.tsx");
const { AnalysisMarkdown } = require("../../src/modules/patents/components/analysis-markdown.tsx");

const patent = {
  fileName: "CN123456789A",
  result: {
    inventionName: "电池冷却装置",
    applicationType: "发明",
    technicalField: "电池热管理",
    technicalOverview: "采用**循环泵**散热。",
    technicalProblem: "温差较大\n流量不足",
    technicalSolution: "## 控制流程\n\n1. 采集温度\n2. 调节流量",
    technicalEffect: "- 减小温差\n- 降低损耗",
    customFocus: "比较流量",
    customAnalysis: "| 阶段 | 流量 |\n| --- | ---: |\n| 初始 | **1 L/min** |",
  },
  meta: { includedSections: [] },
};

test("单篇解析保留公开号和普通换行，渲染速览、章节、编号步骤、列表和特性表格", () => {
  const html = renderToStaticMarkup(createElement(AnalysisWorkflow, { analyses: [patent], hidden: false }));
  assert.match(html, /CN123456789A/);
  assert.match(html, /采用<strong>循环泵<\/strong>散热/);
  assert.match(html, /<p class="whitespace-pre-wrap">温差较大\n流量不足<\/p>/);
  assert.match(html, /<h5[^>]*>控制流程<\/h5>\s*<ol[^>]*>\s*<li>采集温度<\/li>\s*<li>调节流量/);
  assert.match(html, /<ul[^>]*>\s*<li>减小温差<\/li>\s*<li>降低损耗/);
  assert.match(html, /关注方向：比较流量/);
  assert.match(html, /<table\b.*<th scope="col".*>流量<\/th>.*<td.*<strong>1 L\/min<\/strong>/s);
});

test("综合研判的概述和相同点与单篇分析使用同一渲染规则", () => {
  const summary = {
    overview: "**温度范围**为10~20℃，流量为2~5 L/min。",
    commonTechnicalProblems: [], commonTechnicalSolutions: [], technicalEffects: [], differences: [],
  };
  const render = () => renderToStaticMarkup(createElement(AnalysisWorkflow, {
    analyses: [patent, { ...patent, fileName: "CN123456790A" }], summary, hidden: false,
  }));
  assert.match(render(), /<strong>温度范围<\/strong>为10~20℃，流量为2~5 L\/min。/);
  summary.commonTechnicalSolutions = ["使用**冷却回路**。"];
  assert.match(render(), /使用<strong>冷却回路<\/strong>。/);
});

test("解析正文只显示链接和图片说明，不挂载外部资源或原始 HTML", () => {
  const body = [
    "[参考文献](https://example.invalid/track) ![图一](https://example.invalid/tracker.png)",
    "[标记](javascript:alert(1))",
    "<script>执行代码()</script>",
    '<iframe src="https://example.invalid"></iframe>',
    '<img src="https://example.invalid/x" onerror="执行代码()">',
  ].join("\n\n");
  const html = renderToStaticMarkup(createElement(AnalysisMarkdown, null, body));
  assert.match(html, /参考文献 图一/);
  assert.match(html, /标记/);
  assert.doesNotMatch(html, /<(?:a|img|script|iframe|link)\b|href=|src=|onerror=|执行代码|example\.invalid|javascript:/i);
});

test("长词可折行，宽表格只在独立区域横向滚动", () => {
  const wide = "ABC123".repeat(150);
  const html = renderToStaticMarkup(createElement(AnalysisMarkdown, null, `|项目|参数|\n|---|---|\n|编号|${wide}|`));
  assert.ok(html.includes(wide));
  assert.match(html, /overflow-wrap:anywhere/);
  assert.match(html, /aria-label="专利解析表格"[^>]*tabindex="0"[^>]*overflow-x-auto[^>]*><table/);
});
