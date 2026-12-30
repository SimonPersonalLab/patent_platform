import { randomUUID } from "node:crypto";
import { cookies, headers } from "next/headers";

export const COOKIE_NAME = "patent_anon_id";

export function anonymousCookieOptions(protocol?: string) {
  const configuredSecure = process.env.ANONYMOUS_COOKIE_SECURE;
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: configuredSecure === undefined
      ? protocol === "http" ? false : protocol === "https" ? true : process.env.NODE_ENV === "production"
      : configuredSecure !== "false",
    maxAge: 60 * 60 * 24 * 30,
    path: "/",
  };
}

export async function getAnonymousResourceId() {
  const cookieStore = await cookies();
  const existing = cookieStore.get(COOKIE_NAME)?.value;
  if (existing && /^[0-9a-f-]{36}$/i.test(existing)) return existing;
  const resourceId = randomUUID();
  const protocol = (await headers()).get("x-forwarded-proto")?.split(",")[0].trim().toLowerCase();
  cookieStore.set(COOKIE_NAME, resourceId, anonymousCookieOptions(protocol));
  return resourceId;
}
