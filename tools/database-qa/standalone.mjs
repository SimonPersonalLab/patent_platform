import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, readFileSync, readdirSync, readlinkSync, statSync, symlinkSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import AdmZip from "adm-zip";
import { PDFDocument } from "pdf-lib";

export { mockVision } from "./vision-fixture.mjs";

function checkFiles(root, dir = root) {
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    assert.ok(!/^(\.env($|\.)|config\.env$|\.npmrc$)/i.test(entry.name), "发现本地配置：" + file);
    if (entry.isSymbolicLink()) {
      assert.ok(resolve(dir, readlinkSync(file)).startsWith(root + sep), "链接指向发布目录以外：" + file);
    } else if (entry.isDirectory()) bytes += checkFiles(root, file);
    else if (entry.isFile()) bytes += statSync(file).size;
  }
  return bytes;
}

// Windows 更新包依赖目标机器的 node_modules。先校验锁文件及构建编号，再复用本轮安装的依赖。
export function stageRuntime(source, target) {
  const manifest = JSON.parse(readFileSync(join(source, "release-manifest.json"), "utf8"));
  assert.equal(manifest.packageType, "runtime-update");
  assert.equal(manifest.requiredExistingLockSha256,
    createHash("sha256").update(readFileSync("pnpm-lock.yaml")).digest("hex"));
  assert.equal(manifest.buildId, readFileSync(join(source, ".next/BUILD_ID"), "utf8").trim());
  assert.equal(manifest.buildId, readFileSync(".next/BUILD_ID", "utf8").trim());
  assert.ok(!existsSync(join(source, "node_modules")));
  checkFiles(resolve(source));
  cpSync(source, target, { recursive: true });
  symlinkSync(resolve("node_modules"), join(target, "node_modules"), "junction");
  console.log("PASS 更新包构建编号和依赖锁校验");
}

// 与 Dockerfile 使用相同的三份产物。保留相对链接，禁止解析到工作区的 node_modules。
export function stageRelease(target) {
  const source = ".next/standalone";
  assert.ok(existsSync(join(source, "server.js")), "请先使用默认配置执行 pnpm build");
  const extra = readdirSync(source).filter(name =>
    /^(app|src|tools|tests|tests-ui|docs|output|logs|\.git|\.env.*)$|\.(docx|xlsx)$/i.test(name));
  assert.deepEqual(extra, [], "独立包包含源码、开发文件或本地配置：" + extra.join(", "));
  for (const [from, to] of [[source, "."], [".next/static", ".next/static"], ["public", "public"]]) {
    cpSync(from, join(target, to), { recursive: true, verbatimSymlinks: true });
  }
  for (const file of ["assets/fonts/NotoSerifSC-Regular.ttf", "public/专利交底书模板.docx",
    "public/检索报告模板.docx", "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"]) {
    assert.ok(statSync(join(target, file)).size, "发布文件为空：" + file);
  }
  const mib = checkFiles(resolve(target)) / (1024 * 1024);
  if (process.env.PATENT_STANDALONE_MAX_MIB)
    assert.ok(mib <= Number(process.env.PATENT_STANDALONE_MAX_MIB), "发布包超过配置的体积上限");
  console.log("PASS 独立包内容、导出模板、字体及 PDF Worker 检查，共 " + mib.toFixed(1) + " MiB");
}

export async function checkUploads(base, vision, timeout = 30000) {
  let cookie;
  async function request(path, body, status = 200) {
    const headers = cookie ? { cookie } : {};
    if (typeof body === "string") headers["Content-Type"] = "application/json";
    const response = await fetch(base + path, { method: "POST", headers, body, signal: AbortSignal.timeout(timeout) });
    cookie = response.headers.get("set-cookie")?.split(";")[0] || cookie;
    const text = await response.text();
    assert.equal(response.status, status, path + " HTTP " + response.status + " " + text.slice(0, 150));
    return JSON.parse(text);
  }
  const materials = "/api/agent/reports/materials";
  await request(materials, new FormData(), 400);
  await request("/api/patent/parse/files", new FormData(), 400);
  const solution = "Temperature control adjusts coolant flow to reduce the battery temperature difference.";
  const doc = await PDFDocument.create();
  const page = doc.addPage();
  for (let i = 0; i < 5; i++) page.drawText(solution, { x: 30, y: 700 - i * 25, size: 10 });
  const zip = new AdmZip();
  zip.addFile("word/document.xml", Buffer.from(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    '<w:p><w:r><w:t>' + solution + '</w:t></w:r></w:p></w:body></w:document>'));
  for (const [ext, content] of [["txt", solution], ["docx", zip.toBuffer()], ["pdf", await doc.save()]]) {
    const form = new FormData();
    form.set("role", "solution");
    form.set("file", new Blob([content]), "test." + ext);
    const data = await request(materials, form);
    assert.ok(data.technicalSolution.includes(solution), ext + " 材料内容不符");
    if (ext === "pdf") assert.ok(vision.receivedImage, "PDF 未完成渲染和传图");
    console.log("PASS 材料上传与正文提取", ext);
  }
  const { task } = await request("/api/agent/disclosures", JSON.stringify({ title: "发布验收" }), 201);
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZkAAAAASUVORK5CYII=", "base64");
  const form = new FormData();
  form.set("operationId", randomUUID());
  form.set("baseVersion", String(task.version));
  form.set("file", new Blob([image], { type: "image/png" }), "test.png");
  const saved = await request("/api/agent/disclosures/" + task.id + "/upload", form);
  assert.equal(saved.task.state.images.length, 1);
  console.log("PASS 交底书 PNG 上传与保存");
}
