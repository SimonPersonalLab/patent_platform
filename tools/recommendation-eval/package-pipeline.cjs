const fs = require("node:fs"),
  path = require("node:path"),
  ts = require("typescript");
const roots = [
  "src/modules/report/server/feature-search-plan.ts",
  "src/modules/report/server/services/disclosure-feature-extraction/service.ts",
  "src/modules/patent-search/server/recommendation-weights.ts",
  "src/modules/patent-search/server/search/config.ts",
  "src/modules/patent-search/server/search/client.ts",
  "src/modules/patent-search/server/search/indexing.ts",
  "src/modules/patent-search/server/search/recommendation-corpus.ts",
  "src/modules/patent-search/server/ipc/ipc-redis.ts",
  "src/modules/patent-search/server/ipc/recommendation.ts",
  "src/modules/patent-search/server/ipc/rank.ts",
  "src/modules/patent-search/server/services/keyword-recommendation/evidence.ts",
  "src/modules/patent-search/server/services/keyword-recommendation/service.ts",
  "src/modules/patent-search/domain/keyword-policy.ts",
  "src/modules/report/server/services/feature-query-preparation/keyword-policy.ts",
  "src/modules/patents/server/repository.ts",
  "src/infrastructure/ai/task-model-config.ts",
];
const files = new Set();
function include(p) {
  if (files.has(p)) return;
  files.add(p);
  const raw = fs.readFileSync(p, "utf8");
  const js = ts.transpileModule(raw, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove,
    },
  }).outputText;
  for (const item of ts.preProcessFile(js, true, true).importedFiles) {
    const ref = item.fileName;
    if (!ref.startsWith("@/") && !ref.startsWith(".")) continue;
    const src = ref.startsWith("@/") ? "src/" + ref.slice(2) : path.posix.join(path.posix.dirname(p), ref);
    if (!src.startsWith("src/")) throw Error(src);
    include(src.endsWith(".ts") ? src : src + ".ts");
  }
}
roots.forEach(include);
files.add("tools/portable-runtime/vectorize-ipc.cjs");
for (const f of [
  "keywords.json",
  "runtime.cjs",
  "samples.cjs",
  "optimize.cjs",
  "ipc-check.cjs",
  "report.cjs",
  "all.cjs",
  "all-report.cjs",
  "ALL.md",
  "association.cjs",
  "association-store.cjs",
  "association-schema.sql",
  "association-compare.cjs",
  "association-report.cjs",
  "ASSOCIATION.md",
  "pipeline.cjs",
  "pipeline-model.cjs",
  "pipeline-score.cjs",
  "pipeline-data.cjs",
  "pipeline-report.cjs",
  "PIPELINE.md",
])
  files.add("tools/recommendation-eval/" + f);
const script = String.raw`
import json,sys,zipfile,pathlib
base=pathlib.Path("output/recommendation-windows")
base.mkdir(parents=True,exist_ok=True)
files=json.load(sys.stdin)
archive=base/"PatentPlatform-Association-PostgreSQL-Windows-v4.zip"
with zipfile.ZipFile(archive,"w",compression=zipfile.ZIP_DEFLATED,compresslevel=9) as z:
 z.write("compare-associations.cmd")
 z.write("tune-all.cmd")
 z.write("tools/recommendation-eval/ALL.md","一键调优.md")
 z.writestr("使用说明.md",pathlib.Path("tools/recommendation-eval/ASSOCIATION.md").read_text(encoding="utf8").replace("(PIPELINE.md)","(三项联合评测.md)").replace("(ALL.md)","(一键调优.md)"))
 z.writestr("三项联合评测.md",pathlib.Path("tools/recommendation-eval/PIPELINE.md").read_text(encoding="utf8").replace("(ASSOCIATION.md)","(使用说明.md)").replace("(ALL.md)","(一键调优.md)"))
 z.writestr("开始前请读.txt",b"\xef\xbb\xbf"+("专利检索调优工具 v4\r\n\r\n解压至原应用目录，使 tune-all.cmd、compare-associations.cmd、association-pg-kit 与 .env 同级。保留原配置和运行文件。\r\n双击 tune-all.cmd 将直接运行 RUN、关键词和 IPC 权重搜索、FLOW，并打开一份完整报告。不会切换平台参数。\r\n启动前请确认允许将留出题标题、摘要、特征、词对、固定题语境和候选词发送给配置的文字与向量服务，可能产生费用。\r\n如需本地联调，双击 compare-associations.cmd 输入 DRYALL，不调用模型。详见一键调优.md。\r\n").encode())
 for f in files: z.write(f,"association-pg-kit/"+f)
with zipfile.ZipFile(archive) as z:
 assert z.testzip() is None
 assert all(b"\r\n" in z.read(n) for n in ("tune-all.cmd","compare-associations.cmd"))
 assert "association-pg-kit/tools/recommendation-eval/association-schema.sql" in z.namelist()
 assert "association-pg-kit/src/infrastructure/database/patent-store.ts" in z.namelist()
 assert not any(".env" in f or ".sqlite" in f or "output/" in f or ".." in f for f in z.namelist())
print(archive)
`;
require("node:child_process").execFileSync("python3", ["-c", script], {
  input: JSON.stringify([...files].sort()),
  stdio: ["pipe", "inherit", "inherit"],
});
