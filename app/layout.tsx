import React from "react";
import type { Metadata } from "next";
import { Analytics } from "@vercel/analytics/next";
import { Toaster } from "@/shared/ui/sonner";
import { TextEditTools } from "@/shared/ui/text-edit-tools";
import "./globals.css";
import "@/shared/ui/notifications.css";

export const metadata: Metadata = {
  title: "专利智能助手 - Patent AI Assistant",
  description:
    "专业的专利智能对话平台，提供专利检索、交底书撰写和检索报告生成服务",
  generator: "v0.app",
  icons: {
    icon: [
      {
        url: "/icon-light-32x32.png",
        media: "(prefers-color-scheme: light)",
      },
      {
        url: "/icon-dark-32x32.png",
        media: "(prefers-color-scheme: dark)",
      },
      {
        url: "/icon.svg",
        type: "image/svg+xml",
      },
    ],
    apple: "/apple-icon.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="font-sans antialiased">
        {children}
        <TextEditTools />
        <Toaster position="top-right" richColors closeButton />
        {process.env.NEXT_PUBLIC_VERCEL_ANALYTICS_ENABLED === "true" && (
          <Analytics />
        )}
      </body>
    </html>
  );
}
