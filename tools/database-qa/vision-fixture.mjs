import { once } from "node:events";
import { createServer } from "node:http";

// 仅校验真实页面渲染和传图。文字来自测试 PDF 本身，模拟端不提供文档内容。
export async function mockVision(port = 0, host = "127.0.0.1") {
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url !== "/v1/chat/completions" || !body.includes("data:image/jpeg;base64,")) {
      res.writeHead(400).end();
      return;
    }
    server.receivedImage = true;
    server.emit("image");
    const content = JSON.stringify({ blocks: [], unreadable: false, nativeTextUsable: true });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ id: "local", object: "chat.completion", model: "test-vision",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }] }));
  });
  server.listen(port, host);
  await once(server, "listening");
  return server;
}
