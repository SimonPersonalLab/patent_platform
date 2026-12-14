require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);
const { uniqueMessagesById, appendMessageOnce } = require("../../src/modules/conversations/domain/chat-message-identity.ts");

test("重复历史消息 ID 保留最新快照且不改变对话顺序", () => {
  const id = "10c1491d-f9cc-4455-ad0f-f566ea7b0ca2";
  const records = [{ id, content: "部分正文" }, { id: "next", content: "下一条" }, { id, content: "完整正文" }];
  const result = uniqueMessagesById(records);
  assert.deepEqual(result, [{ id, content: "完整正文" }, { id: "next", content: "下一条" }]);
  assert.equal(records.length, 3);
});

test("不同 ID 即使正文相同也保留，无 ID 记录不误合并", () => {
  const records = [{ id: "a", content: "你好" }, { id: "b", content: "你好" }, { content: "旧消息1" }, { content: "旧消息2" }];
  assert.deepEqual(uniqueMessagesById(records), records);
});

test("重复初始化流式消息不重复插入、不清空已收到的正文", () => {
  const message = { id: "assistant", content: "" };
  const inserted = appendMessageOnce([], message);
  const streamed = [{ ...inserted[0], content: "已收到正文" }];
  assert.equal(appendMessageOnce(streamed, message), streamed);
  assert.deepEqual(appendMessageOnce(streamed, { id: "next", content: "下一轮" }).map((item) => item.id), ["assistant", "next"]);
});
