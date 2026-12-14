const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

// 与 tsconfig 的别名一致，让直接加载 TS 的测试和应用使用同一套源码路径。
const projectRoot = path.resolve(__dirname, "../..");
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request.startsWith("@/"))
    request = path.join(projectRoot, "src", request.slice(2));
  else if (request.startsWith("@app/"))
    request = path.join(projectRoot, "app", request.slice(5));
  return resolveFilename.call(this, request, ...args);
};

for (const extension of [".ts", ".tsx"]) {
  require.extensions[extension] = (module, filename) => {
    module._compile(
      ts.transpileModule(fs.readFileSync(filename, "utf8"), {
        compilerOptions: {
          esModuleInterop: true,
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
        },
      }).outputText,
      filename,
    );
  };
}
