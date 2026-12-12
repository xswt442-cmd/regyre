import {
  AccessError,
  verifyAccessRequest,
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
  | { kind: "assets" }
  | { kind: "proxy"; identity: AccessIdentity }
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

      const route = classifyRoute(url.pathname);

      let identity: AccessIdentity | undefined;
      try {
        identity = route.kind === "assets" ? "owner" : route.identity;
        await verifyAccessRequest(
          request,
          config,
          identity,
          dependencies.getKey,
        );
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

      if (route.kind === "reject") {
        logEvent(
          requestLog("missing_route", 404, identity, config.version, "no_route"),
        );
        return jsonError(404, "not_found", config.version);
      }

      if (route.kind === "assets") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          logEvent(
            requestLog(route.kind, 405, identity, config.version, "method_not_allowed"),
          );
          return jsonError(405, "method_not_allowed", config.version);
        }
        try {
          const asset = await config.assets.fetch(sanitizeAssetRequest(request));
          const response = sanitizeResponse(
            asset,
            url,
            config.canonicalOrigin,
            config.originBaseUrl,
            config.version,
          );
          logEvent(
            requestLog(route.kind, response.status, identity, config.version),
          );
          return response;
        } catch {
          logEvent(
            requestLog(route.kind, 500, identity, config.version, "asset_error"),
          );
          return jsonError(500, "asset_unavailable", config.version);
        }
      }

      const response = await proxyRequest(
        request,
        config,
        route.identity,
        fetchOrigin,
      );
      logEvent(
        requestLog(route.kind, response.status, identity, config.version),
      );
      return response;
    },
  };
}

function classifyRoute(pathname: string): Route {
  if (pathname === "/mcp") {
    return { kind: "proxy", identity: "agent" };
  }
  if (pathname.startsWith("/mcp/")) {
    return { kind: "reject", identity: "agent" };
  }
  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return { kind: "proxy", identity: "owner" };
  }
  if (pathname === "/readyz") {
    return { kind: "proxy", identity: "owner" };
  }
  return { kind: "assets" };
}

const worker = createWorker();

export default worker;
