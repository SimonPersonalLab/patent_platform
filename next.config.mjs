import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: process.env.PATENT_RELEASE_EXTERNAL_DEPS === "1" ? undefined : "standalone",
  outputFileTracingRoot: projectRoot,
  turbopack: { root: projectRoot },
  experimental: {
    cpus: 2,
    // 避免开发服务重启时恢复旧 PostCSS 编译状态。
    turbopackFileSystemCacheForDev: false,
    // 专利解析文件合计上限 20 MiB，预留 1 MiB multipart 开销。
    proxyClientMaxBodySize: "21mb",
  },
  // PDF.js 运行时需要从包目录加载 pdf.worker.mjs，不能被服务端构建拆分。
  serverExternalPackages: ["pdf-parse", "pdfjs-dist", "@napi-rs/canvas"],
  outputFileTracingIncludes: {
    "/*": [
      // 服务端只用 Node 入口和 PDF.js legacy 构建，保留字体、字符映射和解码资源。
      "./node_modules/pdf-parse/package.json",
      "./node_modules/pdf-parse/dist/pdf-parse/cjs/*.cjs",
      "./node_modules/pdf-parse/dist/pdf-parse/cjs/pdf.worker.mjs",
      "./node_modules/pdf-parse/dist/pdf-parse/esm/**/*.js",
      "./node_modules/pdfjs-dist/package.json",
      "./node_modules/pdfjs-dist/legacy/build/pdf.mjs",
      "./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
      "./node_modules/pdfjs-dist/cmaps/**/*",
      "./node_modules/pdfjs-dist/standard_fonts/**/*",
      "./node_modules/pdfjs-dist/wasm/**/*",
      "./node_modules/pdfjs-dist/iccs/**/*",
      // 保留 pdfjs-dist 可解析的入口和当前安装平台的原生绑定（含 Alpine musl）。
      "./node_modules/@napi-rs/canvas/**/*",
      "./node_modules/@napi-rs/canvas-*/**/*",
      "./node_modules/sharp/**/*",
      "./node_modules/.pnpm/@img+sharp-win32-x64@*/**/*",
      // Smithy 的协议子路径由 exports 选择，迁移包需保留完整实现。
      "./node_modules/.pnpm/@smithy+core@*/node_modules/@smithy/core/**/*",
    ],
    "/api/patents/*/export": ["./assets/fonts/NotoSerifSC-Regular.ttf"],
  },
  outputFileTracingExcludes: {
    "/*": [
      "./logs/**", "./output/**", "./tests/**", "./tests-ui/**", "./docs/**", "./*.docx", "./*.xlsx",
      "./src/**/*.ts", "./src/**/*.tsx",
    ],
  },
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
