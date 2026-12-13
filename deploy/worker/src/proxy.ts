import type { RuntimeConfig } from "./config.js";
import {
  jsonError,
  ownerCookie,
  sanitizeResponse,
  type LogEvent,
} from "./http.js";
import type { AccessIdentity } from "./types.js";

const forwardedRequestHeaders = [
  "Accept",
  "Content-Type",
  "Last-Event-ID",
  "Mcp-Protocol-Version",
  "Mcp-Session-Id",
  "Origin",
];

const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const maximumRedirects = 3;

export type OriginFetcher = (request: Request) => Promise<Response>;

export async function fetchBookAccess(
  bookSegment: string,
  config: RuntimeConfig,
  incomingHeaders: Headers,
  fetchOrigin: OriginFetcher,
): Promise<"visible" | "not_found" | "unavailable"> {
  let response: Response;
  try {
    response = await fetchOrigin(
      originRequest(
        new URL(`/api/books/${bookSegment}`, config.originBaseUrl),
        "GET",
        null,
        incomingHeaders,
        config,
        "owner",
      ),
    );
  } catch {
    return "unavailable";
  }

  const status = response.status;
  await response.body?.cancel();
  if (status === 200) {
    return "visible";
  }
  if (status === 400 || status === 404) {
    return "not_found";
  }
  return "unavailable";
}

export async function fetchOwnerSession(
  config: RuntimeConfig,
  incomingHeaders: Headers,
  fetchOrigin: OriginFetcher,
): Promise<Response> {
  return fetchOrigin(
    originRequest(
      new URL("/api/session", config.originBaseUrl),
      "GET",
      null,
      incomingHeaders,
      config,
      "owner",
    ),
  );
}

export async function proxyRequest(
  request: Request,
  config: RuntimeConfig,
  identity: AccessIdentity,
  fetchOrigin: OriginFetcher,
  authorizeRedirect?: (nextUrl: URL, nextMethod: string) => Promise<Response | null>,
): Promise<Response> {
  const publicUrl = new URL(request.url);
  const target = new URL(config.originBaseUrl);
  target.pathname = publicUrl.pathname;
  target.search = publicUrl.search;

  let currentUrl = target;
  let method = request.method;
  let body = request.body;

  try {
    for (let redirects = 0; ; redirects += 1) {
      const upstream = await fetchOrigin(
        originRequest(currentUrl, method, body, request.headers, config, identity),
      );
      if (!redirectStatuses.has(upstream.status)) {
        return sanitizeResponse(
          upstream,
          currentUrl,
          config.canonicalOrigin,
          config.originBaseUrl,
          config.version,
        );
      }

      const location = upstream.headers.get("Location");
      if (location === null) {
        return sanitizeResponse(
          upstream,
          currentUrl,
          config.canonicalOrigin,
          config.originBaseUrl,
          config.version,
        );
      }
      const next = redirectTarget(location, currentUrl);
      if (next.origin !== config.originBaseUrl) {
        return sanitizeResponse(
          upstream,
          currentUrl,
          config.canonicalOrigin,
          config.originBaseUrl,
          config.version,
        );
      }
      if (redirects >= maximumRedirects) {
        await upstream.body?.cancel();
        return jsonError(502, "upstream_redirect_limit", config.version);
      }

      const nextMethod = redirectMethod(upstream.status, method, body !== null);
      if (nextMethod === null) {
        return sanitizeResponse(
          upstream,
          currentUrl,
          config.canonicalOrigin,
          config.originBaseUrl,
          config.version,
        );
      }

      if (authorizeRedirect !== undefined) {
        const denied = await authorizeRedirect(next, nextMethod);
        if (denied !== null) {
          await upstream.body?.cancel();
          return denied;
        }
      }

      await upstream.body?.cancel();
      method = nextMethod;
      body = null;
      currentUrl = next;
    }
  } catch {
    return jsonError(502, "upstream_unavailable", config.version);
  }
}

export function requestLog(
  route: string,
  status: number,
  identity: AccessIdentity | undefined,
  version: string | undefined,
  reason?: string,
): LogEvent {
  return {
    event: "regyre_worker_request",
    route,
    status,
    identity,
    version,
    reason,
  };
}

function originRequest(
  url: URL,
  method: string,
  body: ReadableStream<Uint8Array> | null,
  incomingHeaders: Headers,
  config: RuntimeConfig,
  identity: AccessIdentity,
): Request {
  const headers = new Headers();
  for (const name of forwardedRequestHeaders) {
    const value = incomingHeaders.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }
  headers.set("CF-Access-Client-Id", config.originAccessClientId);
  headers.set("CF-Access-Client-Secret", config.originAccessClientSecret);
  headers.set("X-Regyre-Gateway-Secret", config.gatewaySecret);
  headers.set("X-Regyre-Client", identity);
  const clientIp = incomingHeaders.get("CF-Connecting-IP")?.trim();
  if (clientIp !== undefined && clientIp !== "") {
    headers.set("X-Regyre-Client-IP", clientIp);
  }
  if (identity === "owner") {
    const cookie = ownerCookie(incomingHeaders);
    if (cookie !== null) {
      headers.set("Cookie", cookie);
    }
  }

  return new Request(url, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? null : body,
    redirect: "manual",
    cache: "no-store",
  });
}

function redirectTarget(location: string, currentUrl: URL): URL {
  const target = new URL(location, currentUrl);
  if (target.username !== "" || target.password !== "") {
    throw new Error("origin redirect contains credentials");
  }
  return target;
}

function redirectMethod(
  status: number,
  method: string,
  hasBody: boolean,
): string | null {
  if (status === 303 && method !== "HEAD") {
    return "GET";
  }
  if ((status === 301 || status === 302) && method === "POST") {
    return "GET";
  }
  if (!hasBody) {
    return method;
  }
  return null;
}
