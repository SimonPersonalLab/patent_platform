import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// 只有显式验收才启用。密钥只留在测试进程，独立应用仅取得本机短期令牌。
export async function modelGateway(env) {
  const providers = {
    text: [env.OPENAI_BASE_URL, env.OPENAI_CHAT_MODEL, env.OPENAI_API_KEY],
    vision: [env.OPENAI_VISION_URL, env.OPENAI_VISION_MODEL, env.OPENAI_VISION_API_KEY],
  };
  const routes = new Map();
  for (const [name, [base, model, key]] of Object.entries(providers)) {
    assert.ok(base && model && key && !/^(your-|local-test|placeholder)/i.test(key), "请配置 " + name + " 的模型、地址和密钥");
    const url = new URL(base.replace(/\/+$/, "").replace(/\/chat\/completions$/, "") + "/chat/completions");
    assert.ok(url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash,
      "模型验收要求使用不带凭据和查询参数的 HTTPS 地址");
    routes.set("/" + name + "/chat/completions", { url, model, key, name });
  }
  const token = randomUUID();
  let attempts = 0, textCalls = 0, receivedImage = false;
  const server = createServer(async (req, res) => {
    const route = routes.get(req.url);
    if (req.method !== "POST" || !route || req.headers.authorization !== "Bearer " + token)
      return res.writeHead(403).end();
    if (++attempts > 24) return res.writeHead(400).end("验收请求已达上限");
    try {
      let body = "";
      for await (const chunk of req.setEncoding("utf8")) body += chunk;
      if (JSON.parse(body).model !== route.model) return res.writeHead(400).end();
      const response = await fetch(route.url, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(120000), body,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + route.key },
      });
      console.log("模型请求", route.name, "HTTP", response.status);
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return res.writeHead(response.status).end("模型服务返回错误");
      }
      if (route.name === "vision" && body.includes("data:image/jpeg;base64,")) receivedImage = true;
      if (route.name === "text") textCalls++;
      res.writeHead(200, { "Content-Type": response.headers.get("content-type") || "application/json" });
      await pipeline(Readable.fromWeb(response.body), res);
    } catch (error) {
      console.error("模型连接中断", route.name, error.cause?.code || error.name);
      if (!res.headersSent) res.writeHead(502);
      res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  return {
    settings: {
      OPENAI_BASE_URL: url + "/text", OPENAI_CHAT_MODEL: env.OPENAI_CHAT_MODEL, OPENAI_API_KEY: token,
      OPENAI_VISION_URL: url + "/vision", OPENAI_VISION_MODEL: env.OPENAI_VISION_MODEL, OPENAI_VISION_API_KEY: token,
    },
    get receivedImage() { return receivedImage; },
    get textCalls() { return textCalls; },
    close() { server.close(); server.closeAllConnections(); },
  };
}

export async function checkSearchModels(url, gateway) {
  const post = async (path, data) => {
    const response = await fetch(url + path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
      signal: AbortSignal.timeout(125000),
    });
    assert.equal(response.status, 200, path + " HTTP " + response.status);
    return response.json();
  };
  const keywords = ["液冷板", "电池模组"];
  const before = gateway.textCalls;
  const groups = await post("/api/agent/patent-search/keywords", { keywords });
  assert.deepEqual(groups.keywordGroups.flatMap(group => group.keywords).sort(), [...keywords].sort());
  assert.ok(gateway.textCalls > before, "关键词分组未调用真实模型");
  const result = await post("/api/report/search-formula-generation", { keywords, outputFormat: "format2" });
  assert.ok(keywords.every(word => result.formula.includes(word)), "检索式缺失输入关键词");
  console.log("PASS 真实模型关键词分组与检索式生成");
}
