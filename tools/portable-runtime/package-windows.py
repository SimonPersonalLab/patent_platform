import datetime
import hashlib
import io
import json
import pathlib
import sys
import tarfile


BUILD = pathlib.Path(".next")
SOURCE_PATHS = (
    "app", "src", "public", "assets", "tools/portable-runtime",
    "tune-all.cmd", "compare-associations.cmd", "tune-recommendations.cmd", "check-recommendations.cmd", "rebuild-ipc-vectors.cmd", "build-ipc-vectors.cmd",
    *(f"tools/recommendation-eval/{file}" for file in (
        "all.cjs", "all-report.cjs", "ALL.md", "association.cjs", "association-store.cjs", "association-schema.sql", "association-compare.cjs", "association-report.cjs", "ASSOCIATION.md",
        "pipeline.cjs", "pipeline-data.cjs", "pipeline-model.cjs", "pipeline-score.cjs", "pipeline-report.cjs", "PIPELINE.md",
        "README.md", "keywords.json", "tune.cjs", "runtime.cjs", "samples.cjs",
        "optimize.cjs", "report.cjs", "ipc-check.cjs", "ipc-cache.cjs", "rebuild-ipc.cjs", "evaluate.cjs", "smoke.json", "context.json",
    )),
    "package.json", "pnpm-lock.yaml", ".env.example", "package-windows.cmd",
    "next.config.mjs", "next-env.d.ts", "tsconfig.json", "postcss.config.mjs",
    "instrumentation.ts", "components.json",
)
GENERATED_FILES = ("server.js", "更新说明.txt", "release-manifest.json")
BUILD_EXCLUDES = {"cache", "dev", "standalone", "diagnostics", "types", "trace", "trace-build", "turbopack"}
LEGACY_SOURCE_EXCLUDES = {
    ".git", ".next", ".next.bak-20261130-0915", ".playwright-mcp", ".pnpm-store", ".workbuddy",
    "node_modules", "logs", "output", ".env", "debug.log", "tsconfig.tsbuildinfo",
}


def archive_sha256(path):
    # Python 3.9 和 3.10 尚无 hashlib.file_digest。按块读取，避免整包进入内存。
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def add_text(archive, name, text):
    contents = text.encode("utf-8")
    entry = tarfile.TarInfo(name)
    entry.size = len(contents)
    archive.addfile(entry, io.BytesIO(contents))


def replace_entry(name):
    return name in GENERATED_FILES or any(
        name == path or name.startswith(path + "/") for path in (".next", *SOURCE_PATHS)
    )


def copy_base(target, path):
    required = {"node.exe", "start.cmd", "prepare-dependencies.cjs"}
    with tarfile.open(path, "r:*") as source:
        names = {entry.name.removeprefix("./") for entry in source}
        if not required <= names or "pnpm-lock.yaml" not in names:
            raise ValueError("请选择含 Node、启动脚本和锁文件的完整运行 TAR")
        if ".env" in names:
            raise ValueError("完整包基线包含实际 .env")
        if source.extractfile("pnpm-lock.yaml").read() != pathlib.Path("pnpm-lock.yaml").read_bytes():
            raise ValueError("依赖锁文件已变化，需要先准备匹配当前项目的完整离线依赖基线")
        for entry in source:
            name = entry.name.removeprefix("./")
            if replace_entry(name) or name.startswith(".env."):
                continue
            if not entry.isfile() and not entry.isdir():
                raise ValueError(f"基线包含非普通文件或目录：{name}")
            with_source = source.extractfile(entry) if entry.isfile() else None
            try:
                target.addfile(entry, with_source)
            finally:
                if with_source is not None:
                    with_source.close()


def make_archive(mode, destination, base):
    build_id = (BUILD / "BUILD_ID").read_text().strip()
    if not build_id or not (BUILD / "required-server-files.json").is_file():
        raise ValueError("生产构建产物不完整")
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    release = destination / f"PatentPlatform-{stamp}-{mode.lower()}"
    release.mkdir()
    partial = release / "package.partial"
    name = f"PatentPlatform-{stamp}-{mode.lower()}.tar"
    try:
        with tarfile.open(partial, "w") as archive:
            if mode == "Full":
                copy_base(archive, base)
            for path in sorted(BUILD.iterdir()):
                if path.name not in BUILD_EXCLUDES:
                    archive.add(path, arcname=path.as_posix(),
                                filter=lambda e: None if e.name.endswith(".nft.json") else e)
            for path in SOURCE_PATHS:
                archive.add(path, arcname=path)
            add_text(archive, "server.js", """const path = require("node:path");
const { config } = require("./.next/required-server-files.json");
process.env.NODE_ENV = "production";
process.chdir(__dirname);
process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config);
require("next/dist/server/lib/start-server").startServer({
  dir: path.resolve(__dirname), isDev: false, config,
  hostname: process.env.HOSTNAME || "0.0.0.0",
  port: Number(process.env.PORT || 3000), allowRetry: false,
}).catch(error => { console.error(error); process.exitCode = 1; });
""")
            instructions = (
                "停止旧版。先确认旧目录与更新包的 pnpm-lock.yaml 完全一致。备份旧目录并解压更新包到临时目录。"
                "将更新包的 .next 整目录替换到旧目录，再复制其余文件。保留旧目录的 .env、Node 和 node_modules。"
                "运行原有的 start.cmd。此更新包适用于根目录含 start.cmd 和 node.exe 的 Windows 运行包。"
                if mode == "Update" else
                "解压到空目录。将测试机原有的 .env 复制到解压根目录，再运行 start.cmd。"
            )
            add_text(archive, "更新说明.txt", instructions + "\n"
                     "关键词和 IPC 复测请双击 tune-recommendations.cmd，应用权重后重启平台。"
                     "详情见 tools/recommendation-eval/README.md。\n")
        with tarfile.open(partial) as check:
            if check.extractfile(".next/BUILD_ID").read().decode().strip() != build_id:
                raise ValueError("包内构建编号校验失败")
            for path in (*SOURCE_PATHS, "app/layout.tsx", "app/page.tsx", "app/api"):
                check.getmember(path)
        digest = archive_sha256(partial)
        partial.rename(release / name)
        (release / (name + ".sha256.txt")).write_text(f"{digest}  {name}\n", encoding="ascii")
        print(release / name)
    finally:
        partial.unlink(missing_ok=True)


def make_runtime_update(destination):
    """只发布生产运行文件，复用目标电脑现有的 Node、依赖及环境配置。"""
    build_id = (BUILD / "BUILD_ID").read_text(encoding="utf-8").strip()
    if not build_id or not (BUILD / "required-server-files.json").is_file():
        raise ValueError("生产构建产物不完整")
    for required in (BUILD / "server", BUILD / "static", pathlib.Path("public"),
                     pathlib.Path("assets/fonts/NotoSerifSC-Regular.ttf"), pathlib.Path("package.json")):
        if not required.exists():
            raise ValueError(f"运行文件缺失：{required}")
    lock_hash = hashlib.sha256(pathlib.Path("pnpm-lock.yaml").read_bytes()).hexdigest()
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    release = destination / f"PatentPlatform-{stamp}-runtime-update"
    release.mkdir()
    partial = release / "package.partial"
    name = f"PatentPlatform-{stamp}-runtime-update.tar"
    try:
        with tarfile.open(partial, "w") as archive:
            for item in sorted(BUILD.iterdir()):
                if item.name not in BUILD_EXCLUDES:
                    archive.add(item, arcname=item.as_posix(),
                                filter=lambda entry: None if entry.name.endswith(".nft.json") else entry)
            for path in ("public", "assets", "package.json"):
                archive.add(path, arcname=path)
            add_text(archive, "server.js", """const path = require("node:path");
const { config } = require("./.next/required-server-files.json");
process.env.NODE_ENV = "production";
process.chdir(__dirname);
process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config);
require("next/dist/server/lib/start-server").startServer({
  dir: path.resolve(__dirname), isDev: false, config,
  hostname: process.env.HOSTNAME || "0.0.0.0",
  port: Number(process.env.PORT || 3000), allowRetry: false,
}).catch(error => { console.error(error); process.exitCode = 1; });
""")
            add_text(archive, "release-manifest.json", json.dumps({
                "packageType": "runtime-update",
                "buildId": build_id,
                "createdAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "requiredExistingLockSha256": lock_hash,
                "includesDependencies": False,
            }, ensure_ascii=False, indent=2) + "\n")
            add_text(archive, "更新说明.txt", (
                "本包仅含生产构建文件和运行资源，需覆盖到已有 Windows 离线运行包的根目录。\n"
                "停止平台并备份旧目录；先核对旧目录 pnpm-lock.yaml 的 SHA-256：" + lock_hash + "。\n"
                "在空临时目录解压本包，将旧 .next 目录整体移开，再复制本包全部文件到旧目录，运行原 start.cmd。\n"
                "保留原目录的 .env、node.exe、start.cmd、node_modules 和数据目录；本包不包含这些内容。\n"
            ))
        with tarfile.open(partial) as check:
            members = {item.name.removeprefix("./").rstrip("/") for item in check}
            for required in (".next/BUILD_ID", ".next/required-server-files.json", ".next/server", ".next/static",
                             "public/检索报告模板.docx", "public/专利交底书模板.docx",
                             "assets/fonts/NotoSerifSC-Regular.ttf", "server.js", "package.json", "release-manifest.json"):
                if required not in members:
                    raise ValueError(f"运行包缺少：{required}")
            if any(name == prefix or name.startswith(prefix + "/") for name in members
                   for prefix in ("node_modules", "src", "app", "tests", "tools", "logs", "output", ".env")):
                raise ValueError("运行包包含不应打包的依赖、源码、测试或环境文件")
            if check.extractfile(".next/BUILD_ID").read().decode().strip() != build_id:
                raise ValueError("包内构建编号校验失败")
        digest = archive_sha256(partial)
        partial.rename(release / name)
        (release / (name + ".sha256.txt")).write_text(f"{digest}  {name}\n", encoding="ascii")
        print(release / name)
    finally:
        partial.unlink(missing_ok=True)


def make_legacy_archive(destination, base):
    """沿用测试机的 app/ + runtimes/ 完整离线包目录结构。"""
    if base is None:
        raise ValueError("LegacyFull 需要指定旧的完整离线 TAR 作为 -BaseArchive")
    build_id = (BUILD / "BUILD_ID").read_text().strip()
    if not build_id or not (BUILD / "required-server-files.json").is_file():
        raise ValueError("生产构建产物不完整")
    source_paths = sorted(path for path in pathlib.Path(".").iterdir()
                          if path.name not in LEGACY_SOURCE_EXCLUDES and
                          not path.name.startswith(".next.") and
                          (not path.name.startswith(".env") or path.name == ".env.example") and
                          (path.is_file() or path.is_dir()))
    if not {"app", "src", "package.json", "pnpm-lock.yaml"} <= {path.name for path in source_paths}:
        raise ValueError("项目源码或依赖锁文件缺失")
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    release = destination / f"PatentPlatform-{stamp}-legacy-full"
    release.mkdir()
    partial = release / "package.partial"
    name = f"PatentPlatform-{stamp}-legacy-full.tar"
    replaced = {f"app/{path.name}" for path in source_paths} | {"app/.next", "app/release-manifest.json"}
    try:
        with tarfile.open(base, "r:*") as original:
            required = ("app/pnpm-lock.yaml", "app/portable-start.cjs", "runtimes/node/node.exe")
            for entry in required:
                original.getmember(entry)
            if original.extractfile("app/pnpm-lock.yaml").read() != pathlib.Path("pnpm-lock.yaml").read_bytes():
                raise ValueError("旧包依赖锁文件与当前项目不同，不能复用其离线依赖")
            try:
                original.getmember("app/.env")
            except KeyError:
                pass
            else:
                raise ValueError("旧包包含实际 .env，不能复制到发布包")
            with tarfile.open(partial, "w") as archive:
                for entry in original:
                    entry_name = entry.name.removeprefix("./").rstrip("/")
                    if any(entry_name == prefix or entry_name.startswith(prefix + "/") for prefix in replaced):
                        continue
                    if not (entry.isfile() or entry.isdir()):
                        raise ValueError(f"旧包包含非普通文件或目录：{entry_name}")
                    content = original.extractfile(entry) if entry.isfile() else None
                    try:
                        archive.addfile(entry, content)
                    finally:
                        if content is not None:
                            content.close()
                for path in sorted(BUILD.iterdir()):
                    if path.name not in BUILD_EXCLUDES:
                        archive.add(path, arcname=f"app/{path.as_posix()}",
                                    filter=lambda entry: None if entry.name.endswith(".nft.json") else entry)
                for path in source_paths:
                    archive.add(path, arcname=f"app/{path.name}")
                add_text(archive, "app/release-manifest.json", json.dumps({
                    "buildId": build_id,
                    "createdAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                    "packageType": "legacy-full",
                    "fix": "report-slow-model-analysis-budget",
                }, ensure_ascii=False, indent=2) + "\n")
        with tarfile.open(partial) as check:
            if check.extractfile("app/.next/BUILD_ID").read().decode().strip() != build_id:
                raise ValueError("包内构建编号校验失败")
            for path in ("app/src/infrastructure/ai/runtime-config.ts", "app/src/modules/report/server/runtime.ts",
                         "app/node_modules", "runtimes/node/node.exe", "app/portable-start.cjs"):
                check.getmember(path)
        digest = archive_sha256(partial)
        partial.rename(release / name)
        (release / (name + ".sha256.txt")).write_text(f"{digest}  {name}\n", encoding="ascii")
        print(release / name)
    finally:
        partial.unlink(missing_ok=True)


if __name__ == "__main__":
    mode, destination, *base = sys.argv[1:]
    base_archive = pathlib.Path(base[0]) if base and base[0] else None
    if mode == "RuntimeUpdate":
        make_runtime_update(pathlib.Path(destination))
    elif mode == "LegacyFull":
        make_legacy_archive(pathlib.Path(destination), base_archive)
    else:
        make_archive(mode, pathlib.Path(destination), base_archive)
