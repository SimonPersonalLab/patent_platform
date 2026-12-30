const fs = require("node:fs");
const path = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");
const { registerHooks, createRequire, isBuiltin } = require("node:module");

/** 恢复 pnpm 包的规范路径，不依赖盘符、符号链接权限或原开发目录。 */
function installPortableResolution(root, entries, optionalPackages = {}) {
  if (typeof registerHooks !== "function") throw new Error("请使用迁移包内置的 Node 运行时启动。");
  const requestedRoot = path.resolve(root);
  const linkedRoot = fs.realpathSync(requestedRoot);
  // Windows 的 junction 可能保留 8.3 短目录名，而原生 realpath 返回长目录名。
  // 只在安装时解析应用根目录，createRequire 的 server.js 本身可以不存在。
  const windows = process.platform === "win32";
  const appRoot = windows ? fs.realpathSync.native(requestedRoot) : linkedRoot;
  const comparison = value => windows ? value.toLowerCase() : value;
  const roots = new Set([requestedRoot, linkedRoot]);
  // 链接目标的上级目录也可能有别名，例如 macOS 的 /var 和 /private/var。
  if (fs.lstatSync(requestedRoot).isSymbolicLink()) {
    const target = fs.readlinkSync(requestedRoot);
    if (path.isAbsolute(target)) roots.add(target);
  }
  const rootAliases = [...roots].filter(root => comparison(root) !== comparison(appRoot));
  function physicalPath(filename) {
    if (!rootAliases.length) return filename;
    const key = comparison(filename);
    for (const root of rootAliases) {
      if (key.startsWith(comparison(root + path.sep))) return appRoot + filename.slice(root.length);
    }
    return filename;
  }
  function contained(relative) {
    if (typeof relative !== "string" || path.isAbsolute(relative)) throw new Error("迁移依赖映射必须为相对路径。");
    const resolved = path.resolve(appRoot, relative);
    if (!comparison(resolved).startsWith(comparison(appRoot + path.sep))) throw new Error("迁移依赖映射超出应用目录。");
    return resolved;
  }
  const mappings = entries.map(entry => ({ alias: contained(entry.alias), target: contained(entry.target) }))
    .filter(entry => comparison(entry.alias) !== comparison(entry.target))
    .sort((a, b) => b.alias.length - a.alias.length);
  const optional = new Map(Object.entries(optionalPackages).map(([name, relative]) => [name, contained(relative)]));
  const appRequire = createRequire(path.join(appRoot, "server.js"));
  const aliases = new Map(mappings.map(entry => [comparison(entry.alias), entry.target]));
  function canonicalPath(filename) {
    const key = comparison(filename);
    const entry = mappings.find(entry => key === comparison(entry.alias) || key.startsWith(comparison(entry.alias + path.sep)));
    return entry ? entry.target + filename.slice(entry.alias.length) : filename;
  }
  function packageRequest(specifier) {
    if (!specifier || /^(?:\.|\/|\\|[a-zA-Z][a-zA-Z\d+.-]*:)/.test(specifier)) return null;
    const parts = specifier.split("/");
    const count = specifier.startsWith("@") ? 2 : 1;
    if (parts.length < count || parts.some(part => part === ".." || part === ".")) return null;
    return { name: parts.slice(0,count).join("/"), subpath: parts.slice(count).join("/") };
  }
  function scopedTarget(name, parentURL) {
    if (!parentURL?.startsWith("file:")) return null;
    let folder = path.dirname(canonicalPath(physicalPath(fileURLToPath(parentURL))));
    while (comparison(folder).startsWith(comparison(appRoot + path.sep)) || comparison(folder) === comparison(appRoot)) {
      const ownMetadata = path.join(folder,"package.json");
      if (fs.existsSync(ownMetadata)) {
        const own = JSON.parse(fs.readFileSync(ownMetadata,"utf8"));
        if (own.name === name && own.exports) return null;
      }
      const candidate = path.join(folder,"node_modules",name);
      const target = aliases.get(comparison(candidate));
      if (target) return target;
      // 原目录已有独立版本时，不跳过它去使用上层版本。
      if (fs.existsSync(path.join(candidate,"package.json"))) return null;
      const parent = path.dirname(folder); if (parent === folder) break; folder = parent;
    }
    return null;
  }
  function resolvePackage(target, request, specifier, context, nextResolve) {
    const metadataPath = path.join(target,"package.json");
    const metadata = fs.existsSync(metadataPath) ? JSON.parse(fs.readFileSync(metadataPath,"utf8")) : {};
    // 包自身解析保留 exports 的 require/import 条件和公开子路径限制。
    if (metadata.exports && typeof metadata.name === "string") {
      // Turbopack为外置包附加哈希别名；仍须按真实包名选择import/require导出。
      const canonicalSpecifier = metadata.name + (request.subpath ? "/" + request.subpath : "");
      if (context.conditions.includes("require"))
        return {url:pathToFileURL(createRequire(metadataPath).resolve(canonicalSpecifier)).href,shortCircuit:true};
      return nextResolve(canonicalSpecifier,{...context,parentURL:pathToFileURL(metadataPath).href});
    }
    const filename = appRequire.resolve(path.join(target,request.subpath));
    return {url:pathToFileURL(filename).href,shortCircuit:true};
  }
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      if (isBuiltin(specifier)) return nextResolve(specifier, context);
      let result;
      const request = packageRequest(specifier);
      const target = request && scopedTarget(request.name,context.parentURL);
      try { result = target ? resolvePackage(target,request,specifier,context,nextResolve) : nextResolve(specifier, context); }
      catch (error) {
        if (target || !["MODULE_NOT_FOUND", "ERR_MODULE_NOT_FOUND"].includes(error.code) || !request || !optional.has(request.name)) throw error;
        result = resolvePackage(optional.get(request.name),request,specifier,context,nextResolve);
      }
      if (!result.url.startsWith("file:")) return result;
      const filename = physicalPath(fileURLToPath(result.url));
      const key = comparison(filename);
      for (const entry of mappings) {
        if (key !== comparison(entry.alias) && !key.startsWith(comparison(entry.alias + path.sep))) continue;
        const canonical = entry.target + filename.slice(entry.alias.length);
        if (!fs.existsSync(canonical)) throw new Error(`迁移依赖文件缺失：${path.relative(appRoot, canonical)}`);
        return { ...result, url: pathToFileURL(canonical).href };
      }
      return result;
    },
  });
}

module.exports = { installPortableResolution };
