import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(fileURLToPath(import.meta.url));
const destination = path.resolve(root,"../../output/feedback-admin-offline");
function copy(source, target) {
  if (statSync(source).isDirectory()) {
    mkdirSync(target,{recursive:true});
    for (const entry of readdirSync(source)) if(entry !== "node_modules") copy(path.join(source,entry),path.join(target,entry));
  } else {
    mkdirSync(path.dirname(target),{recursive:true});
    writeFileSync(target,readFileSync(source));
  }
}
mkdirSync(destination,{recursive:true});
for (const file of ["server.mjs","package.json","config.env.example","启动反馈管理.cmd","README.md","public"]) copy(path.join(root,file),path.join(destination,file));
copy(process.execPath,path.join(destination,process.platform === "win32" ? "node.exe" : "node"));
const copied = new Map();
function copyPackage(name, from) {
  const require = createRequire(from);
  let directory=path.dirname(require.resolve(name));
  while (true) {
    const manifest=path.join(directory,"package.json");
    if(existsSync(manifest) && JSON.parse(readFileSync(manifest,"utf8")).name === name) break;
    const parent=path.dirname(directory);
    if(parent===directory) throw new Error(`找不到依赖目录：${name}`);
    directory=parent;
  }
  const pkg=JSON.parse(readFileSync(path.join(directory,"package.json"),"utf8"));
  if(copied.has(name)) { if(copied.get(name)!==pkg.version) throw new Error(`依赖版本冲突：${name}`); return; }
  copied.set(name,pkg.version);
  copy(directory,path.join(destination,"node_modules",name));
  for(const dependency of Object.keys(pkg.dependencies || {})) copyPackage(dependency,path.join(directory,"package.json"));
}
copyPackage("pg",path.join(root,"package.json"));
writeFileSync(path.join(destination,"package-manifest.json"),JSON.stringify({node:process.version,platform:process.platform,packages:Object.fromEntries(copied)},null,2));
console.log(`离线运行目录：${destination}\n包含 Node 和 ${copied.size} 个依赖包；未复制数据库密码或管理员配置。`);
