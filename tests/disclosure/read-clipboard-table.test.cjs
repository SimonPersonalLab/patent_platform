require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { DOMParser } = require("@xmldom/xmldom");
const { readClipboardTable } = require("../../src/modules/disclosure/components/read-clipboard-table.ts");

// Node 中仅用离线 DOM 提供节点遍历，测试不创建页面或发出资源请求。
function mockTemplate(t) {
  const document = globalThis.document;
  t.after(() => {
    if (document) globalThis.document = document;
    else delete globalThis.document;
  });
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, "template");
      return {
        set innerHTML(html) {
          this.content = new DOMParser().parseFromString("<body>" + html + "</body>", "text/html").documentElement;
        },
      };
    },
  };
}
const read = (text, html = "") => readClipboardTable({
  getData: type => type === "text/plain" ? text : type === "text/html" ? html : "",
});
const cell = (text, rowSpan = 1, columnSpan = 1) => ({ text, rowSpan, columnSpan });

test("Word / Excel 单表优先读取 HTML，保留多段落、换行、合并和单元格可见文字", t => {
  mockTemplate(t);
  const html = 'Version:1.0\r\nStartHTML:0001\r\nEndHTML:0123\r\nSourceURL:https://example.invalid/a\r\n' +
    '<html><head><style>.excel {color:red}</style></head><body><!--StartFragment--><div><table>' +
    '<tr><th rowspan="2"><p>方案</p><p>第<strong>二</strong>段<br/>换行</p></th><th colspan="2">温度</th></tr>' +
    '<tr><td class="excel"><a href="https://example.invalid/a">入口</a></td><td>出口</td></tr>' +
    '<tr><td>01<script>run()</script></td><td>18&nbsp;℃</td><td style="display:block">25 ℃</td></tr>' +
    '</table></div><!--EndFragment--></body></html>';
  const rows = read("表头\t内容\n第一行\t第二行", html);
  assert.deepEqual(rows, [
    [cell("方案\n第二段\n换行", 2), cell("温度", 1, 2)],
    [cell("入口"), cell("出口")],
    [cell("01"), cell("18 ℃"), cell("25 ℃")],
  ]);
});

test("普通正文、混合图文、表外文字不拦截，不用纯文本回退吞掉正文", t => {
  mockTemplate(t);
  const table = "<table><tr><td>一</td><td>二</td></tr></table>";
  for (const html of ["前文" + table, table + "<p>注释</p>", '<img src="x"/>' + table, "<div>前文" + table + "</div>", "<img src='x'/>"])
    assert.equal(read("a\tb\nc\td", html), null);
  for (const text of ["", "标准说明\n正文", "a\tb", "a\tb\n", "a\tb\nc\td\te", "a\tb\nc\td\n结论"])
    assert.equal(read(text), null);
});

test("多行等宽 TSV 保留空单元格、前导零和行尾空列", () => {
  assert.deepEqual(read("编号\t温度\t备注\r\n001\t18℃\t\r\n002\t\t待测\r\n"), [
    [cell("编号"), cell("温度"), cell("备注")],
    [cell("001"), cell("18℃"), cell("")],
    [cell("002"), cell(""), cell("待测")],
  ]);
});

test("多张、嵌套、空白和跨越边界的表格明确报错", t => {
  mockTemplate(t);
  const table = "<table><tr><td>一</td><td>二</td></tr></table>";
  assert.throws(() => read("", table + table), /一次复制一张/);
  assert.throws(() => read("", "<table><tr><td>" + table + "</td></tr></table>"), /嵌套/);
  assert.throws(() => read("", "<table><tr><td>&nbsp;</td></tr></table>"), /为空/);
  assert.throws(() => read("", '<table><tr><td rowspan="2">甲</td></tr></table>'), /合并区域/);
  assert.throws(() => read("", '<table><tr><td colspan="31">甲</td></tr></table>'), /30 列/);
  assert.throws(() => read("", '<table><tr><td colspan="2e0">甲</td></tr></table>'), /合并范围/);
  assert.throws(() => read("", '<table><tr><td>甲</td><td rowspan="2">乙</td></tr><tr><td colspan="2">丙</td></tr></table>'), /合并区域/);
});

test("限制表格行列、单元格数量、单格长度、总字数和不支持的控制字符", () => {
  const grid = (height, width, length = 1) =>
    Array(height).fill(Array(width).fill("字".repeat(length)).join("\t")).join("\n");
  assert.equal(read(grid(200, 10, 20)).length, 200);
  assert.equal(read(grid(2, 30))[0].length, 30);
  assert.throws(() => read(grid(201, 2)), /200 行/);
  assert.throws(() => read(grid(2, 31)), /30 列/);
  assert.throws(() => read(grid(200, 11)), /2000/);
  assert.throws(() => read(grid(2, 2, 3001)), /3000/);
  assert.throws(() => read(grid(10, 10, 401)), /4 万/);
  assert.throws(() => read("项\t目\n甲\t乙\0"), /控制字符/);
});
