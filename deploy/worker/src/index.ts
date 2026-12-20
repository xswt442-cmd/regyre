import {
  AccessError,
  verifyMachineRequest,
} from "./auth.js";
import {
  ConfigurationError,
  loadRuntimeConfig,
  type RuntimeConfig,
} from "./config.js";
import {
  emptyResponse,
  jsonError,
  logEvent,
  sanitizeAssetRequest,
  sanitizeResponse,
} from "./http.js";
import {
  fetchBookAccess,
  fetchOwnerSession,
  proxyRequest,
  requestLog,
  type OriginFetcher,
} from "./proxy.js";
import type { AccessIdentity, Env } from "./types.js";
import type { JWTVerifyGetKey } from "jose";

export interface WorkerDependencies {
  fetchOrigin?: OriginFetcher;
  getKey?: JWTVerifyGetKey;
}

type Route =
  | {
      kind: "assets";
      bookSegment?: string;
      bookBlocked?: boolean;
      staticAsset?: boolean;
    }
  | {
      kind: "proxy";
      identity: AccessIdentity;
      sessionGate?: boolean;
    }
  | { kind: "reject"; identity: AccessIdentity };

export function createWorker(
  dependencies: WorkerDependencies = {},
): ExportedHandler<Env> {
  const fetchOrigin = dependencies.fetchOrigin ?? ((request) => fetch(request));

  return {
    async fetch(request, env): Promise<Response> {
      const url = new URL(request.url);
      const rawVersion = typeof env.VERSION === "string" ? env.VERSION : undefined;

      let config: RuntimeConfig;
      try {
        config = loadRuntimeConfig(env);
      } catch (error) {
        const reason =
          error instanceof ConfigurationError
            ? "invalid_configuration"
            : "configuration_error";
        logEvent(requestLog("configuration", 500, undefined, rawVersion, reason));
        return jsonError(500, "worker_misconfigured", rawVersion);
      }

      if (url.origin !== config.canonicalOrigin) {
        logEvent(
          requestLog("canonical_origin", 404, undefined, config.version, "noncanonical_origin"),
        );
        return emptyResponse(404, config.version);
      }

      const route = classifyRoute(url.pathname, request.method);

      const identity = route.kind === "assets" ? "owner" : route.identity;
      if (identity === "agent") {
        try {
          await verifyMachineRequest(request, config, dependencies.getKey);
        } catch (error) {
          const accessError =
            error instanceof AccessError
              ? error
              : new AccessError(503, "access_verification_unavailable");
          logEvent(
            requestLog(
              route.kind,
              accessError.status,
              identity,
              config.version,
              accessError.code,
            ),
          );
          return jsonError(
            accessError.status,
            accessError.code,
            config.version,
          );
        }
      }

      if (!originAllowed(request, config, identity)) {
        logEvent(
          requestLog(route.kind, 403, identity, config.version, "origin_not_allowed"),
        );
        return jsonError(403, "origin_not_allowed", config.version);
      }

      if (route.kind === "reject") {
        logEvent(
          requestLog("missing_route", 404, identity, config.version, "no_route"),
        );
        return jsonError(404, "not_found", config.version);
      }

      if (route.kind === "assets") {
        return handleAssetRequest(request, url, route, config, identity, fetchOrigin);
      }

      return handleProxyRequest(request, route, config, identity, fetchOrigin);
    },
  };
}

async function handleAssetRequest(
  request: Request,
  url: URL,
  route: Extract<Route, { kind: "assets" }>,
  config: RuntimeConfig,
  identity: AccessIdentity,
  fetchOrigin: OriginFetcher,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    logEvent(
      requestLog(route.kind, 405, identity, config.version, "method_not_allowed"),
    );
    return jsonError(405, "method_not_allowed", config.version);
  }

  let assetStatus: 404 | undefined;
  if (route.bookBlocked === true) {
    assetStatus = 404;
  } else if (route.bookSegment !== undefined) {
    const access = await fetchBookAccess(
      route.bookSegment,
      config,
      request.headers,
      fetchOrigin,
    );
    if (access === "unavailable") {
      logEvent(
        requestLog(
          route.kind,
          502,
          identity,
          config.version,
          "book_access_check_failed",
        ),
      );
      return jsonError(502, "upstream_unavailable", config.version);
    }
    if (access === "not_found") {
      assetStatus = 404;
    }
  }

  try {
    const asset = await config.assets.fetch(sanitizeAssetRequest(request));
    const sanitized = sanitizeResponse(
      asset,
      url,
      config.canonicalOrigin,
      config.originBaseUrl,
      config.version,
    );
    const contentType =
      sanitized.headers.get("Content-Type")?.toLowerCase() ?? "";
    const missingStaticAsset =
      route.staticAsset === true &&
      sanitized.status === 200 &&
      contentType.includes("text/html");
    let response: Response;
    if (missingStaticAsset) {
      await sanitized.body?.cancel();
      response = jsonError(404, "not_found", config.version);
    } else if (
      assetStatus === undefined ||
      sanitized.status === assetStatus ||
      sanitized.status < 200 ||
      sanitized.status >= 300
    ) {
      response = sanitized;
    } else {
      response = new Response(sanitized.body, {
        status: assetStatus,
        statusText: "Not Found",
        headers: sanitized.headers,
      });
    }
    logEvent(requestLog(route.kind, response.status, identity, config.version));
    return response;
  } catch {
    logEvent(requestLog(route.kind, 500, identity, config.version, "asset_error"));
    return jsonError(500, "asset_unavailable", config.version);
  }
}

async function handleProxyRequest(
  request: Request,
  route: Extract<Route, { kind: "proxy" }>,
  config: RuntimeConfig,
  identity: AccessIdentity,
  fetchOrigin: OriginFetcher,
): Promise<Response> {
  if (route.sessionGate === true) {
    const session = await checkOwnerSession(request, config, fetchOrigin);
    if (session === "required") {
      logEvent(
        requestLog(route.kind, 401, identity, config.version, "session_required"),
      );
      return jsonError(401, "session_required", config.version);
    }
    if (session === "unavailable") {
      logEvent(
        requestLog(route.kind, 502, identity, config.version, "session_check_failed"),
      );
      return jsonError(502, "session_check_failed", config.version);
    }
  }

  const response = await proxyRequest(
    request,
    config,
    route.identity,
    fetchOrigin,
    async (nextUrl, nextMethod) => {
      const nextRoute = classifyRoute(nextUrl.pathname, nextMethod);
      if (nextRoute.kind !== "proxy" || nextRoute.identity !== route.identity) {
        return jsonError(502, "upstream_redirect_disallowed", config.version);
      }
      if (nextRoute.sessionGate === true) {
        const session = await checkOwnerSession(request, config, fetchOrigin);
        if (session === "required") {
          return jsonError(401, "session_required", config.version);
        }
        if (session === "unavailable") {
          return jsonError(502, "session_check_failed", config.version);
        }
      }
      return null;
    },
  );
  logEvent(requestLog(route.kind, response.status, identity, config.version));
  return response;
}

function classifyRoute(pathname: string, method: string): Route {
  if (pathname === "/mcp") {
    return { kind: "proxy", identity: "agent" };
  }
  if (pathname.startsWith("/mcp/")) {
    return { kind: "reject", identity: "agent" };
  }
  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return {
      kind: "proxy",
      identity: "owner",
      sessionGate: requiresOwnerSession(pathname, method),
    };
  }
  if (pathname === "/readyz") {
    return { kind: "proxy", identity: "owner", sessionGate: true };
  }
  if (pathname === "/") {
    return { kind: "assets" };
  }
  if (isStaticAssetPath(pathname)) {
    return { kind: "assets", staticAsset: true };
  }
  const parsedBook = parseBookSegment(pathname);
  if (parsedBook.segment !== undefined || parsedBook.blocked === true) {
    return {
      kind: "assets",
      bookSegment: parsedBook.segment,
      bookBlocked: parsedBook.blocked,
    };
  }
  return { kind: "assets", bookBlocked: true };
}

const staticRootFiles = new Set([
  "/favicon.ico",
  "/favicon.svg",
  "/robots.txt",
  "/apple-touch-icon.png",
]);

function isStaticAssetPath(pathname: string): boolean {
  if (staticRootFiles.has(pathname)) {
    return true;
  }
  if (pathname.startsWith("/assets/") && !pathname.endsWith("/")) {
    return !pathname.includes("..");
  }
  return false;
}

function requiresOwnerSession(pathname: string, method: string): boolean {
  if (
    pathname === "/api/session" &&
    (method === "GET" ||
      method === "HEAD" ||
      method === "POST" ||
      method === "DELETE")
  ) {
    return false;
  }
  if (method !== "GET" && method !== "HEAD") {
    return true;
  }
  return isExportPath(pathname);
}

function isExportPath(pathname: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  const normalized = decoded.replace(/\/+$/, "");
  return normalized.endsWith("/export");
}

const canonicalUuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseBookSegment(pathname: string): {
  segment?: string;
  blocked?: boolean;
} {
  if (!pathname.startsWith("/books/")) {
    return {};
  }
  const match = /^\/books\/([^/]+)(?:\/(?:graph|compare))?\/?$/.exec(
    pathname,
  );
  if (!match) {
    return { blocked: true };
  }
  const segment = match[1];
  if (segment === undefined || !canonicalUuidPattern.test(segment)) {
    return { blocked: true };
  }
  return { segment };
}

async function checkOwnerSession(
  request: Request,
  config: RuntimeConfig,
  fetchOrigin: OriginFetcher,
): Promise<"authorized" | "required" | "unavailable"> {
  let response: Response;
  try {
    response = await fetchOwnerSession(config, request.headers, fetchOrigin);
  } catch {
    return "unavailable";
  }

  const status = response.status;
  await response.body?.cancel();
  if (status === 204) {
    return "authorized";
  }
  if (status === 401) {
    return "required";
  }
  return "unavailable";
}

function originAllowed(
  request: Request,
  config: RuntimeConfig,
  identity: AccessIdentity,
): boolean {
  const origin = request.headers.get("Origin");
  if (origin === null) {
    return !(
      identity === "owner" &&
      request.method !== "GET" &&
      request.method !== "HEAD"
    );
  }
  return origin === config.canonicalOrigin;
}

const worker = createWorker();

export default worker;
