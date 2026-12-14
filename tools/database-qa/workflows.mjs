import { spawnSync } from "node:child_process";

// These suites exercise model-dependent outcomes with fixtures, including cancellations and retries.
const files = [
  "tests/infrastructure/cancellation-http.test.cjs",
  "tests/qa/qa-answer.test.cjs",
  "tests/qa/patent-qa.test.cjs",
  "tests/patent-search/search-formula.test.cjs",
  "tests/patent-search/search-material-parser.test.cjs",
  "tests/patent-search/opensearch-patent-search.test.cjs",
  "tests/patents/patent-upload-limits.test.cjs",
  "tests/disclosure/disclosure-docx-direct.test.cjs",
  "tests/disclosure/disclosure-writing-order.test.cjs",
  "tests/report/report-disclosure-upload.test.cjs",
  "tests/report/report-classification-v2.test.cjs",
  "tests/report/report-conclusion.test.cjs",
  "tests/report/report-evaluation-draft.test.cjs",
  "tests/feedback/feedback.test.cjs",
];
const result = spawnSync(
  process.execPath,
  ["--test", "--test-force-exit", "--test-timeout=30000", ...files],
  { stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
