import { NextResponse, type NextRequest } from "next/server";
import { anonymousCookieOptions, COOKIE_NAME } from "./src/modules/conversations/server/anonymous-session";

// 首次进入工作区时先建立匿名会话。否则多个并发的历史、草稿、检索请求可能各自创建不同的会话。
export function proxy(request: NextRequest) {
  const response = NextResponse.next();
  if (request.method === "GET" && !/^[0-9a-f-]{36}$/i.test(request.cookies.get(COOKIE_NAME)?.value || "")) {
    const protocol = request.headers.get("x-forwarded-proto")?.split(",")[0].trim().toLowerCase()
      || request.nextUrl.protocol.replace(/:$/, "");
    response.cookies.set(COOKIE_NAME, crypto.randomUUID(), anonymousCookieOptions(protocol));
  }
  return response;
}

export const config = { matcher: ["/", "/report", "/patent-search", "/patent-search-formula"] };
