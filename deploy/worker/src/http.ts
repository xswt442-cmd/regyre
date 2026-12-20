import type { AccessIdentity } from "./types.js";

const ownerCookieName = "__Host-regyre";

const sensitiveResponseHeaders = [
  "cf-access-client-id",
  "cf-access-client-secret",
  "cf-access-jwt-assertion",
  "set-cookie",
];

const cacheHeaders = [
  "age",
  "cdn-cache-control",
  "cloudflare-cdn-cache-control",
  "etag",
  "expires",
  "last-modified",
  "surrogate-control",
];

const hopByHopHeaders = [
  "connection",
  "content-length",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

export interface LogEvent {
  event: string;
  route: string;
  status: number;
  identity?: AccessIdentity;
  version?: string;
  reason?: string;
}

export function logEvent(entry: LogEvent): void {
  const serialized = JSON.stringify(entry);
  if (entry.status >= 500) {
    console.error(serialized);
  } else {
    console.log(serialized);
  }
}

export function jsonError(
  status: number,
  error: string,
  version?: string,
): Response {
  const headers = noStoreHeaders();
  headers.set("Content-Type", "application/json; charset=utf-8");
  if (version !== undefined && version.length > 0) {
    headers.set("X-Regyre-Worker-Version", version);
  }
  return new Response(JSON.stringify({ error }), { status, headers });
}

export function emptyResponse(status: number, version?: string): Response {
  const headers = noStoreHeaders();
  if (version !== undefined && version.length > 0) {
    headers.set("X-Regyre-Worker-Version", version);
  }
  return new Response(null, { status, headers });
}

export const spaCspScriptHash =
  "'sha256-GTTpZCIM62TKaJxw9hfJGRqG8BW3mwLLWJXkaJz6tuk='";

export const spaContentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' ${spaCspScriptHash}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join("; ");

const strictTransportSecurityValue = "max-age=31536000; includeSubDomains";
const hashedAssetPathPattern = /^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i;

export function sanitizeResponse(
  upstream: Response,
  currentUrl: URL,
  canonicalOrigin: string,
  originBaseUrl: string,
  version: string,
): Response {
  const sessionCookies =
    currentUrl.pathname === "/api/session"
      ? sessionSetCookies(upstream.headers)
      : [];
  const headers = new Headers(upstream.headers);
  for (const name of [
    ...hopByHopHeaders,
    ...cacheHeaders,
    ...sensitiveResponseHeaders,
  ]) {
    headers.delete(name);
  }
  for (const name of [...headers.keys()]) {
    const lower = name.toLowerCase();
    if (lower.startsWith("cf-access-") || lower.startsWith("x-regyre-")) {
      headers.delete(name);
    }
  }

  const location = headers.get("Location");
  if (location !== null) {
    headers.set(
      "Location",
      publicLocation(location, currentUrl, canonicalOrigin, originBaseUrl),
    );
  }

  const contentType = headers.get("Content-Type")?.toLowerCase() ?? "";
  const isHtml =
    contentType.startsWith("text/html") || contentType.includes("text/html;");
  const isImmutableAsset =
    upstream.status === 200 &&
    !isHtml &&
    hashedAssetPathPattern.test(currentUrl.pathname);

  if (isImmutableAsset) {
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
    headers.delete("Pragma");
  } else {
    for (const [name, value] of noStoreHeaders()) {
      headers.set(name, value);
    }
  }
  for (const cookie of sessionCookies) {
    headers.append("Set-Cookie", cookie);
  }
  headers.set("Strict-Transport-Security", strictTransportSecurityValue);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set(
    "Permissions-Policy",
    "camera=(), geolocation=(), microphone=()",
  );
  if (isHtml) {
    headers.set("Content-Security-Policy", spaContentSecurityPolicy);
  }
  headers.set("X-Regyre-Worker-Version", version);

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

export function ownerCookie(headers: Headers): string | null {
  const cookie = headers.get("Cookie");
  if (cookie === null) {
    return null;
  }
  const allowed = cookie
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${ownerCookieName}=`));
  return allowed.length === 0 ? null : allowed.join("; ");
}

export function sanitizeAssetRequest(request: Request): Request {
  const headers = new Headers();
  const accept = request.headers.get("Accept");
  if (accept !== null) {
    headers.set("Accept", accept);
  }
  return new Request(request.url, {
    method: request.method,
    headers,
  });
}

function sessionSetCookies(headers: Headers): string[] {
  return headers
    .getSetCookie()
    .filter((cookie) => cookie.startsWith(`${ownerCookieName}=`));
}

function publicLocation(
  location: string,
  currentUrl: URL,
  canonicalOrigin: string,
  originBaseUrl: string,
): string {
  let target: URL;
  try {
    target = new URL(location, currentUrl);
  } catch {
    throw new Error("origin returned an invalid Location");
  }
  if (target.username !== "" || target.password !== "") {
    throw new Error("origin returned a Location containing credentials");
  }
  if (target.origin === originBaseUrl) {
    return canonicalOrigin + target.pathname + target.search + target.hash;
  }
  return target.toString();
}

function noStoreHeaders(): Headers {
  const headers = new Headers();
  headers.set("Cache-Control", "no-store");
  headers.set("Pragma", "no-cache");
  headers.set("Strict-Transport-Security", strictTransportSecurityValue);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set(
    "Permissions-Policy",
    "camera=(), geolocation=(), microphone=()",
  );
  return headers;
}
