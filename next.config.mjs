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
      "./node_modules/pdf-parse/**/*",
      "./node_modules/pdfjs-dist/**/*",
      "./node_modules/.pnpm/@napi-rs+canvas@*/node_modules/@napi-rs/canvas/**/*",
      "./node_modules/.pnpm/@napi-rs+canvas-win32-x64-msvc@*/**/*",
      "./node_modules/sharp/**/*",
      "./node_modules/.pnpm/@img+sharp-win32-x64@*/**/*",
      // Smithy 的协议子路径由 exports 选择，迁移包需保留完整实现。
      "./node_modules/.pnpm/@smithy+core@*/node_modules/@smithy/core/**/*",
    ],
    "/api/patents/*/export": ["./assets/fonts/NotoSerifSC-Regular.ttf"],
  },
  outputFileTracingExcludes: {
    "/*": ["./logs/**", "./output/**"],
  },
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
