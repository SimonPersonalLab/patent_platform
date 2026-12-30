const { test } = require("node:test");
const assert = require("node:assert/strict");
const { realpathSync } = require("node:fs");
const fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path");
const { createRequire } = require("node:module");
const { pathToFileURL } = require("node:url");
const { installPortableResolution } = require("../../tools/portable-runtime/resolve-links.cjs");

test("无需符号链接，CJS和ESM都使用包所属的正确依赖版本", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "portable-runtime-"));
  const write = async (file, value) => { const p = path.join(root, file); await fs.mkdir(path.dirname(p), {recursive:true}); await fs.writeFile(p,value); };
  let hooks;
  try {
    await write("node_modules/owner/index.cjs", "module.exports=require('dep');");
    await write("node_modules/owner/main.mjs", "import value from 'dep'; export default value;");
    await write("node_modules/dep/index.js", "module.exports='错误的全局版本';");
    await write("node_modules/.pnpm/owner/node_modules/owner/index.cjs", "module.exports=require('dep');");
    await write("node_modules/.pnpm/owner/node_modules/owner/main.mjs", "import value from 'dep'; export default value;");
    await write("node_modules/.pnpm/owner/node_modules/dep/package.json", '{"main":"index.js"}');
    await write("node_modules/.pnpm/owner/node_modules/dep/index.js", "module.exports='正确的私有版本';");
    await write("node_modules/.pnpm/native/index.js", "module.exports='显式可选依赖';");
    hooks = installPortableResolution(root,[{alias:"node_modules/owner",target:"node_modules/.pnpm/owner/node_modules/owner"}], {"portable-optional-native":"node_modules/.pnpm/native"});
    const req = createRequire(path.join(root,"server.js"));
    assert.equal(req("./node_modules/owner/index.cjs"),"正确的私有版本");
    assert.equal((await import(pathToFileURL(path.join(root,"node_modules/owner/main.mjs")).href)).default,"正确的私有版本");
    assert.equal(req("portable-optional-native"),"显式可选依赖");
    await write("node_modules/owner/optional.mjs", "import value from 'portable-optional-native'; export default value;");
    await write("node_modules/.pnpm/owner/node_modules/owner/optional.mjs", "import value from 'portable-optional-native'; export default value;");
    assert.equal((await import(pathToFileURL(path.join(root,"node_modules/owner/optional.mjs")).href)).default,"显式可选依赖");
    assert.throws(()=>req("unregistered-optional-dependency"),/Cannot find/);
  } finally { hooks?.deregister(); await fs.rm(root,{recursive:true,force:true}); }
});

test("映射不能引用应用之外的文件", () => {
  assert.throws(()=>installPortableResolution(process.cwd(),[{alias:"../escape",target:"node_modules/test"}]),/超出应用目录/);
  assert.throws(()=>installPortableResolution(process.cwd(),[{alias:"node_modules/test",target:path.resolve("outside")}]),/相对路径/);
});

test("目录别名和真实路径启动时均能解析映射的依赖", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "portable-root-"));
  const app = path.join(root, "app"), alias = path.join(root, "alias");
  let hooks;
  try {
    await fs.mkdir(path.join(app, "private"), { recursive: true });
    await fs.writeFile(path.join(app, "private/index.js"), "module.exports = 'private'");
    await fs.symlink(app, alias, process.platform === "win32" ? "junction" : "dir");
    hooks = installPortableResolution(alias, [{ alias: "node_modules/portable-local-dep", target: "private" }]);
    // Windows 运行器的临时目录可能同时存在短名和长名。两种入口都须使用同一映射。
    const roots = new Set([alias, app, realpathSync(alias), realpathSync.native(alias), await fs.realpath(app)]);
    for (const dir of roots) {
      const req = createRequire(path.join(dir, "server.js"));
      assert.equal(req("portable-local-dep"), "private", dir);
      const outside = createRequire(path.join(dir + "-other", "server.js"));
      assert.throws(() => outside("portable-local-dep"), { code: "MODULE_NOT_FOUND" });
    }
  } finally {
    hooks?.deregister();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("缺失的依赖目录也可解析公开子路径，保持CJS与ESM的exports条件", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"portable-subpaths-"));
  const write = async (file, data) => {const full=path.join(root,file);await fs.mkdir(path.dirname(full),{recursive:true});await fs.writeFile(full,data);};
  let hooks;
  try {
    await write("node_modules/owner/index.cjs","module.exports=require('@smithy/core/protocols');");
    await write("node_modules/owner/main.mjs","import value from '@smithy/core/protocols'; export default value;");
    await write("repair/core/package.json",JSON.stringify({name:"@smithy/core",exports:{"./protocols":{import:"./esm.mjs",require:"./cjs.cjs"}}}));
    await write("repair/core/cjs.cjs","module.exports='correct cjs';");
    await write("repair/core/esm.mjs","export default 'correct esm';");
    await write("node_modules/@smithy/core/package.json",JSON.stringify({name:"@smithy/core",main:"./wrong.cjs"}));
    await write("node_modules/@smithy/core/wrong.cjs","module.exports='wrong version';");
    hooks=installPortableResolution(root,[{alias:"node_modules/owner/node_modules/@smithy/core",target:"repair/core"}]);
    const req=createRequire(path.join(root,"server.js"));
    assert.equal(req("./node_modules/owner/index.cjs"),"correct cjs");
    assert.equal((await import(pathToFileURL(path.join(root,"node_modules/owner/main.mjs")).href)).default,"correct esm");
    assert.throws(()=>createRequire(path.join(root,"node_modules/owner/index.cjs"))("@smithy/core/private"),{code:"ERR_PACKAGE_PATH_NOT_EXPORTED"});
  } finally {hooks?.deregister();await fs.rm(root,{recursive:true,force:true});}
});

test("Turbopack哈希别名保留真实包exports，ESM命名Pool可构造", async () => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'portable-hashed-pg-'));
  const write=async(file,data)=>{const dest=path.join(root,file);await fs.mkdir(path.dirname(dest),{recursive:true});await fs.writeFile(dest,data);};
  let hooks;
  try {
    await write('owner.cjs',"module.exports=require('pg-71df57fbe79e18ab');");
    await write('owner.mjs',"import {Pool} from 'pg-71df57fbe79e18ab';export default new Pool();");
    await write('runtime/pg/package.json',JSON.stringify({name:'pg',main:'./index.cjs',exports:{'.':{import:'./index.mjs',require:'./index.cjs'}}}));
    // 动态赋值的CJS导出不保证能由Node静态分析得到命名导出，必须选择ESM包装层。
    await write('runtime/pg/index.cjs',"const value={};value['P'+'ool']=class Pool{};module.exports=value;");
    await write('runtime/pg/index.mjs',"import pg from './index.cjs';export const Pool=pg.Pool;export default pg;");
    hooks=installPortableResolution(root,[{alias:'node_modules/pg-71df57fbe79e18ab',target:'runtime/pg'}]);
    const req=createRequire(path.join(root,'server.js'));
    assert.equal(typeof req('./owner.cjs').Pool,'function');
    const instance=(await import(pathToFileURL(path.join(root,'owner.mjs')).href)).default;
    assert.equal(instance.constructor.name,'Pool');
  }finally{hooks?.deregister();await fs.rm(root,{recursive:true,force:true});}
});
