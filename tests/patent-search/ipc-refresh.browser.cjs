const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

test("修改正向关键词只更新 IPC 推荐，旧响应、排除词及服务故障不改写手动条件", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000" });
  page.setDefaultTimeout(8000);
  const requests = [];
  const errors = [];
  const first = Promise.withResolvers();
  const release = Promise.withResolvers();
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/**", async route => {
    const request = route.request();
    if (!request.url().endsWith("/ipc-recommendations")) {
      if (request.method() === "POST" && !request.url().endsWith("/ipc-meanings")) errors.push(request.url());
      return route.fulfill({ json: { items: [] } });
    }
    requests.push(request.postDataJSON().keywords);
    if (requests.length === 1) {
      first.resolve();
      await release.promise;
      return route.fulfill({ json: { items: [{ code: "H01M", description: "旧推荐" }] } });
    }
    if (requests.length === 3)
      return route.fulfill({ status: 503, json: { error: "IPC 推荐暂时不可用" } });
    return route.fulfill({ json: {
      items: [{ code: "H02K", description: "电机" }], unverified: true,
      warning: "模型推荐，未经字典核实",
    } });
  });
  await page.goto("/patent-search");
  const keywords = page.getByRole("textbox", { name: "检索关键词" });
  const ipc = page.getByRole("textbox", { name: "IPC 分类号" });
  const button = name => page.getByRole("button", { name, exact: true });
  const recommendations = page.getByRole("region", { name: "根据关键词推荐 IPC" });
  await ipc.fill("G06F");
  await keywords.fill("电");
  await keywords.fill("电池");
  await first.promise;
  await keywords.fill("电机 AND NOT 转子");
  const add = button("添加推荐分类号 H02K");
  await add.waitFor();
  release.resolve();
  await recommendations.getByText("模型推荐，未经字典核实").waitFor();
  await button("编辑 IPC 分类号").click();
  assert.equal(await ipc.inputValue(), "G06F");
  await add.click();
  await keywords.fill("电机、散热");
  await recommendations.getByText("IPC 推荐暂时不可用").waitFor();
  await button("重试推荐").click();
  await button("H02K 已添加").waitFor();
  assert.equal(await recommendations.getByText("旧推荐").count(), 0);
  await button("编辑 IPC 分类号").click();
  assert.equal(await ipc.inputValue(), "G06F、H02K");
  await keywords.fill("");
  await recommendations.waitFor({ state: "detached" });
  assert.deepEqual(requests, [["电池"], ["电机"], ["电机", "散热"], ["电机", "散热"]]);
  assert.deepEqual(errors, []);
});

test("向量加载期间只轮询进度，就绪后重排一次并保留选中项", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000" });
  page.setDefaultTimeout(15000);
  let posts = 0, polls = 0;
  const ready = Promise.withResolvers();
  await page.route("**/api/**", async route => {
    const request = route.request();
    if (!request.url().endsWith("/ipc-recommendations")) return route.fulfill({json:{items:[]}});
    if (request.method() === "GET") {
      polls++;
      await ready.promise;
      return route.fulfill({json:{state:"ready",ready:20,total:20}});
    }
    posts++;
    if (posts === 1) return route.fulfill({json:{items:[{code:"H01M",description:"电池"}],
      refreshing:true, progress:{state:"loading",ready:10,total:20}, warning:"正在加载 IPC 向量"}});
    return route.fulfill({json:{items:[{code:"H01M10/613",description:"冷却",evidence:{
      code:"H01M10/613",score:.7,lexical:.4,similarity:.76,support:2,sample:3,families:0,parents:["H01M","H01M10/00"],
    }}],trials:[{label:"宽泛",formula:"液冷板",count:6,inspected:5,matched:3}]}});
  });
  await page.goto("/patent-search");
  await page.getByRole("textbox",{name:"检索关键词"}).fill("液冷板");
  await page.getByText(/10\/20，就绪后自动刷新/).waitFor();
  await page.getByRole("button",{name:"添加推荐分类号 H01M",exact:true}).click();
  ready.resolve();
  await page.getByRole("button",{name:"添加推荐分类号 H01M10/613",exact:true}).waitFor();
  await page.getByText("推荐依据与试检索",{exact:true}).click();
  await page.getByText(/宽泛.*液冷板.*6 篇/).waitFor();
  assert.equal(await page.getByRole("button",{name:"已添加 H01M",exact:true}).isDisabled(),true);
  assert.equal(posts,2);
  assert.equal(polls,1);
});
