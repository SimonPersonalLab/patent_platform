import { randomUUID } from "node:crypto";
import { cookies, headers } from "next/headers";

const COOKIE_NAME = "patent_anon_id";

export async function getAnonymousResourceId() {
  const cookieStore = await cookies();
  const existing = cookieStore.get(COOKIE_NAME)?.value;
  if (existing && /^[0-9a-f-]{36}$/i.test(existing)) return existing;
  const resourceId = randomUUID();
  const configuredSecure = process.env.ANONYMOUS_COOKIE_SECURE;
  const protocol = configuredSecure === undefined
    ? (await headers()).get("x-forwarded-proto")?.split(",")[0].trim().toLowerCase()
    : undefined;
  cookieStore.set(COOKIE_NAME, resourceId, {
    httpOnly: true,
    sameSite: "lax",
    secure: configuredSecure === undefined
      ? protocol === "http" ? false : protocol === "https" ? true : process.env.NODE_ENV === "production"
      : configuredSecure !== "false",
    maxAge: 60 * 60 * 24 * 30,
    path: "/",
  });
  return resourceId;
}
