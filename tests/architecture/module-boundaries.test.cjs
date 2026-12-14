const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "../..");
const walk = (directory) =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filename = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(filename) : [filename];
  });
const files = walk(path.join(root, "src")).filter((file) => /\.tsx?$/.test(file));
const imports = (filename) => {
  const source = ts.createSourceFile(filename, fs.readFileSync(filename, "utf8"), ts.ScriptTarget.Latest, true);
  const result = [];
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
      result.push({ specifier: node.moduleSpecifier.text, typeOnly: node.isTypeOnly || node.importClause?.isTypeOnly });
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteral(node.arguments[0]))
      result.push({ specifier: node.arguments[0].text, typeOnly: false });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return result;
};
const resolve = (file, specifier) =>
  specifier.startsWith("@/") ? path.join(root, "src", specifier.slice(2)) :
  specifier.startsWith("@app/") ? path.join(root, "app", specifier.slice(5)) :
  specifier.startsWith(".") ? path.resolve(path.dirname(file), specifier) : null;
const relative = (file) => path.relative(root, file).replaceAll("\\", "/");

test("业务和公共代码不能反向引用 Next.js 路由实现", () => {
  for (const file of files) for (const entry of imports(file)) {
    const target = resolve(file, entry.specifier);
    if (target) assert.ok(!relative(target).startsWith("app/"), `${relative(file)} → ${entry.specifier}`);
  }
});

test("公共组件和基础设施不能依赖具体业务模块", () => {
  for (const file of files.filter((file) => /^src\/(shared|infrastructure)\//.test(relative(file))))
    for (const entry of imports(file)) {
      const target = resolve(file, entry.specifier);
      if (target) assert.ok(!/^src\/(modules|bootstrap)\//.test(relative(target)), `${relative(file)} → ${entry.specifier}`);
    }
});

test("业务契约和规则不能加载服务端实现或界面组件", () => {
  for (const file of files.filter((file) => /\/modules\/[^/]+\/(domain\/|contracts(?:\/|\.ts))/.test(relative(file))))
    for (const entry of imports(file)) {
      const target = resolve(file, entry.specifier);
      if (target && !entry.typeOnly)
        assert.ok(!/\/(server|components|infrastructure|bootstrap)\//.test(relative(target)), `${relative(file)} → ${entry.specifier}`);
    }
});
