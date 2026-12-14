require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
for (const extension of [".ts", ".tsx"]) {
  require.extensions[extension] = (module, filename) =>
    module._compile(
      ts.transpileModule(fs.readFileSync(filename, "utf8"), {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
        },
      }).outputText,
      filename,
    );
}
const { PatentText } = require("../../src/modules/patents/components/patent-text.tsx");
const { patentDisplayTextLength } = require("../../src/modules/patents/domain/patent-display-text.ts");
const render = (children, maxLength) =>
  renderToStaticMarkup(
    React.createElement(PatentText, { maxLength }, children),
  );

test("恢复 CN117594869B 原始摘要中的损坏下标标签及不等式", () => {
  const text =
    "压力P<subgt;1</subgt;满足110kPa<P<subgt;1</subgt;<130kPa，减压热处理的压力P<subgt;2</subgt;满足0kPa<P<subgt;2</subgt;<1kPa。";
  const html = render(text);
  assert.equal((html.match(/<sub>1<\/sub>/g) || []).length, 2);
  assert.equal((html.match(/<sub>2<\/sub>/g) || []).length, 2);
  assert.ok(html.includes("110kPa&lt;P"));
  assert.ok(html.includes("&lt;130kPa"));
  assert.ok(!html.includes("subgt"));
});

test("兼容标准、转义、重复转义的化学式上下标", () => {
  const html = render(
    "Li&lt;sub&gt;6&lt;/sub&gt;PS<sub>5</sub>Cl，SO<subgt;4</subgt;<supgt;2−</supgt;，x&amp;lt;sup&amp;gt;2&amp;lt;/sup&amp;gt; &le; 10 &amp; 稳定",
  );
  assert.ok(html.includes("Li<sub>6</sub>PS<sub>5</sub>Cl"));
  assert.ok(html.includes("SO<sub>4</sub><sup>2−</sup>"));
  assert.ok(html.includes("x<sup>2</sup> ≤ 10 &amp; 稳定"));
  assert.ok(
    render("x<sub>a<sup>2</sup></sub>").includes("<sub>a<sup>2</sup></sub>"),
  );
});

test("摘要按可见字符折叠，不截断标签或 Unicode 字符", () => {
  const text = "Li<subgt;123</subgt;O后文";
  assert.equal(patentDisplayTextLength(text), 8);
  assert.equal(render(text, 4), "Li<sub>12</sub>…");
  assert.equal(render("😀<sup>2</sup>后文", 2), "😀<sup>2</sup>…");
  assert.ok(!render(text, 8).endsWith("…"));
  assert.equal(render(text, 0), "…");
});

test("普通文字和比较符号保持原意，不猜测不完整上下标", () => {
  assert.equal(render("0 < P < 1，x > 2"), "0 &lt; P &lt; 1，x &gt; 2");
  assert.equal(render("P<sub>1"), "P&lt;sub&gt;1");
  assert.equal(render("P</sup>1"), "P&lt;/sup&gt;1");
  assert.equal(render("浓度&#x2081;、温度&#176;C"), "浓度₁、温度°C");
  assert.equal(render("无数据 &#x110000;"), "无数据 &amp;#x110000;");
});

test("只创建上下标元素，其他 HTML 及事件属性始终是普通文字", () => {
  const html = render(
    '&lt;script&gt;alert(1)&lt;/script&gt;<img src=x onerror=alert(2)><sub onclick="alert(3)">1</sub>',
  );
  assert.ok(!/<(?:script|img|sub)(?:\s|>)/i.test(html));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("&lt;img src=x onerror=alert(2)&gt;"));
  assert.ok(html.includes("&lt;sub onclick=&quot;alert(3)&quot;&gt;"));
});
