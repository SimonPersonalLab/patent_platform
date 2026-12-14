const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

async function session(protocol, secure, existing) {
  let saved;
  const context = { exports: {}, process: { env: { NODE_ENV: "production", ...(secure === undefined ? {} : { ANONYMOUS_COOKIE_SECURE: secure }) } },
    require(name) {
      if (name === "node:crypto") return require(name);
      if (name === "next/headers") return {
        headers: async () => new Headers(protocol ? { "x-forwarded-proto": protocol } : {}),
        cookies: async () => ({ get: () => existing ? { value: existing } : undefined, set: (name, value, options) => { saved = { name, value, options }; } }),
      };
      throw new Error(name);
    }, Headers,
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/modules/conversations/server/anonymous-session.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context);
  return { id: await context.exports.getAnonymousResourceId(), saved };
}

test("生产环境局域网HTTP可保存会话，后续请求沿用相同用户", async () => {
  const first = await session("http");
  assert.equal(first.saved.options.secure, false);
  assert.equal(first.saved.options.httpOnly, true);
  const second = await session("http", undefined, first.id);
  assert.equal(second.id, first.id);
  assert.equal(second.saved, undefined);
});

test("HTTPS使用安全Cookie，显式配置优先且未知协议保持生产安全默认", async () => {
  assert.equal((await session("https")).saved.options.secure, true);
  assert.equal((await session("https, http")).saved.options.secure, true);
  assert.equal((await session("http", "true")).saved.options.secure, true);
  assert.equal((await session("https", "false")).saved.options.secure, false);
  assert.equal((await session(undefined)).saved.options.secure, true);
});
