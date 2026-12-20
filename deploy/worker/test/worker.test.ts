import {
  createLocalJWKSet,
  errors as joseErrors,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWTPayload,
  type JWTVerifyGetKey,
} from "jose";
import {
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";

import { validateBuildBindings } from "../src/config.js";
import { spaContentSecurityPolicy, spaCspScriptHash } from "../src/http.js";
import { createWorker } from "../src/index.js";
import type { Env } from "../src/types.js";
import indexHtml from "../../../web/index.html?raw";

const canonicalOrigin = "https://regyre.example.com";
const originBaseUrl = "https://regyre-origin.example.com";
const teamDomain = "https://test.cloudflareaccess.com";
const machineAudience = "b".repeat(64);
const gatewaySecret = "c".repeat(64);
const ownerCookie = "__Host-regyre=owner-token";

let privateKey: CryptoKey;
let getKey: JWTVerifyGetKey;

beforeAll(async () => {
  const keyPair = await generateKeyPair("RS256", { extractable: true });
  privateKey = keyPair.privateKey;
  const publicJwk = await exportJWK(keyPair.publicKey);
  publicJwk.alg = "RS256";
  publicJwk.kid = "test-key";
  publicJwk.use = "sig";
  getKey = createLocalJWKSet({ keys: [publicJwk] });
});

describe("configuration and request boundaries", () => {
  it("denies default and preview hosts before any origin or asset request", async () => {
    const harness = createHarness();
    const response = await harness.fetch(
      "https://regyre.workers.dev/books/book-1",
    );

    expect(response.status).toBe(404);
    expect(harness.assetRequests).toHaveLength(0);
    expect(harness.originRequests).toHaveLength(0);
  });

  it("fails closed when required configuration is missing or invalid", async () => {
    for (const env of [
      { ...baseEnv(), ORIGIN_ACCESS_CLIENT_SECRET: "" },
      { ...baseEnv(), MACHINE_AUD: "not-an-aud" },
      { ...baseEnv(), CANONICAL_ORIGIN: "http://regyre.example.com" },
      { ...baseEnv(), ORIGIN_BASE_URL: canonicalOrigin },
    ]) {
      const harness = createHarness({ env });
      const response = await harness.fetch(`${canonicalOrigin}/api/books`);

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "worker_misconfigured" });
      expect(harness.originRequests).toHaveLength(0);
    }
  });

  it("requires a matching browser Origin for owner mutations", async () => {
    const missing = createHarness();
    const missingResponse = await missing.fetch(`${canonicalOrigin}/api/books`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: "{}",
    });

    expect(missingResponse.status).toBe(403);
    expect(await missingResponse.json()).toEqual({
      error: "origin_not_allowed",
    });
    expect(missing.originRequests).toHaveLength(0);

    const wrong = createHarness();
    const wrongResponse = await wrong.fetch(`${canonicalOrigin}/api/session`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://attacker.example.net",
      },
      body: "{}",
    });

    expect(wrongResponse.status).toBe(403);
    expect(wrong.originRequests).toHaveLength(0);
  });

  it("rejects an MCP Origin that is not the public origin", async () => {
    const harness = createHarness();
    const token = await signMachineToken();
    const response = await harness.fetch(`${canonicalOrigin}/mcp`, {
      headers: {
        "CF-Access-Jwt-Assertion": token,
        Origin: "https://attacker.example.net",
      },
    });

    expect(response.status).toBe(403);
    expect(harness.originRequests).toHaveLength(0);
  });
});

describe("owner session gate", () => {
  it("serves the home page without probing the owner session", async () => {
    const harness = createHarness({
      assetResponse: new Response("<html>home</html>", {
        headers: {
          "Content-Type": "text/html",
        },
      }),
    });
    const response = await harness.fetch(`${canonicalOrigin}/`);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<html>home</html>");
    expect(harness.originRequests).toHaveLength(0);
    expect(harness.assetRequests).toHaveLength(1);
  });

  it("serves public and deep-link assets directly without forcing a login wall", async () => {
    const harness = createHarness({
      assetResponse: new Response("<html>reader</html>", {
        headers: {
          "Cache-Control": "public, max-age=3600",
          "Content-Type": "text/html",
          ETag: "\"asset\"",
          "Set-Cookie": "asset-cookie=secret",
        },
      }),
    });
    const bookUuid = "11111111-1111-4111-8111-111111111111";
    const response = await harness.fetch(
      `${canonicalOrigin}/books/${bookUuid}/graph?branch=branch-1&event=event-2`,
      {
        headers: {
          Accept: "text/html",
          Authorization: "Bearer user-secret",
          Cookie: `theme=dark; ${ownerCookie}; CF_Authorization=cloudflare-secret`,
        },
      },
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<html>reader</html>");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(response.headers.get("Content-Security-Policy")).toContain(
      "frame-ancestors 'none'",
    );
    expect(response.headers.get("ETag")).toBeNull();
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect(harness.originRequests).toHaveLength(1);
    expect(harness.originRequests[0]?.url).toBe(
      `${originBaseUrl}/api/books/${bookUuid}`,
    );

    const assetRequest = harness.assetRequests[0];
    expect(assetRequest?.headers.get("Accept")).toBe("text/html");
    expect(assetRequest?.headers.get("Authorization")).toBeNull();
    expect(assetRequest?.headers.get("Cookie")).toBeNull();
  });

  it("returns a private or missing book deep link with a 404 status and frontend asset", async () => {
    const privateUuid = "22222222-2222-4222-8222-222222222222";
    const harness = createHarness({
      assetResponse: new Response("<html>not found shell</html>", {
        headers: {
          "Content-Type": "text/html",
          "Set-Cookie": "asset-cookie=secret",
        },
      }),
      originResponse: new Response(null, { status: 404 }),
    });
    const response = await harness.fetch(
      `${canonicalOrigin}/books/${privateUuid}/graph?branch=branch-1`,
    );

    expect(response.status).toBe(404);
    expect(await response.text()).toBe("<html>not found shell</html>");
    expect(response.headers.get("Content-Type")).toBe("text/html");
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect(harness.originRequests).toHaveLength(1);
    expect(harness.originRequests[0]?.url).toBe(
      `${originBaseUrl}/api/books/${privateUuid}`,
    );
  });

  it("returns malformed book deep links with a 404 without probing the origin", async () => {
    const harness = createHarness({
      assetResponse: new Response("<html>not found shell</html>", {
        headers: {
          "Content-Type": "text/html",
        },
      }),
    });
    const response = await harness.fetch(
      `${canonicalOrigin}/books/not-a-uuid/compare`,
    );

    expect(response.status).toBe(404);
    expect(await response.text()).toBe("<html>not found shell</html>");
    expect(harness.originRequests).toHaveLength(0);
  });

  it("checks book access for frontend routes with trailing slashes", async () => {
    const privateUuid = "22222222-2222-4222-8222-222222222222";
    for (const pathname of [
      `/books/${privateUuid}/`,
      `/books/${privateUuid}/graph/`,
      `/books/${privateUuid}/compare/`,
    ]) {
      const harness = createHarness({
        assetResponse: new Response("<html>not found shell</html>", {
          headers: {
            "Content-Type": "text/html",
          },
        }),
        originResponse: new Response(null, { status: 404 }),
      });
      const response = await harness.fetch(`${canonicalOrigin}${pathname}`);

      expect(response.status).toBe(404);
      expect(harness.originRequests).toHaveLength(1);
      expect(harness.originRequests[0]?.url).toBe(
        `${originBaseUrl}/api/books/${privateUuid}`,
      );
    }
  });

  it("fails closed when a book deep link cannot be checked", async () => {
    const bookUuid = "11111111-1111-4111-8111-111111111111";
    const harness = createHarness({
      originResponse: new Response(null, { status: 503 }),
    });
    const response = await harness.fetch(
      `${canonicalOrigin}/books/${bookUuid}`,
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "upstream_unavailable" });
    expect(harness.assetRequests).toHaveLength(0);
  });

  it("requires an owner session for browser mutations before proxying them", async () => {
    const harness = createHarness({
      originResponse: new Response(null, { status: 401 }),
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/books`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: canonicalOrigin,
      },
      body: "{}",
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "session_required" });
    expect(harness.originRequests).toHaveLength(1);
    expect(harness.originRequests[0]?.url).toBe(
      `${originBaseUrl}/api/session`,
    );
    expect(harness.originRequests[0]?.method).toBe("GET");
  });

  it("requires an owner session for exports", async () => {
    for (const pathname of [
      "/api/books/book-1/export?format=json",
      "/api/books/book-1/export/?format=json",
      "/api/books/book-1/export%2F?format=json",
    ]) {
      const harness = createHarness({
        originResponse: new Response(null, { status: 401 }),
      });
      const response = await harness.fetch(`${canonicalOrigin}${pathname}`);

      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "session_required" });
      expect(harness.originRequests).toHaveLength(1);
      expect(harness.originRequests[0]?.url).toBe(
        `${originBaseUrl}/api/session`,
      );
    }
  });

  it("proxies owner mutations only after validating the session", async () => {
    const harness = createHarness({
      originResponses: [
        new Response(null, { status: 204 }),
        new Response(JSON.stringify({ id: "book-1" }), {
          status: 201,
          headers: {
            "Content-Type": "application/json",
          },
        }),
      ],
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/books`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `theme=dark; ${ownerCookie}`,
        Origin: canonicalOrigin,
      },
      body: "{\"title\":\"Owner book\",\"description\":\"\"}",
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: "book-1" });
    expect(harness.originRequests.map((request) => request.url)).toEqual([
      `${originBaseUrl}/api/session`,
      `${originBaseUrl}/api/books`,
    ]);
    expect(harness.originRequests[0]?.headers.get("Cookie")).toBe(ownerCookie);
    expect(harness.originRequests[1]?.headers.get("Cookie")).toBe(ownerCookie);
    expect(harness.originRequests[1]?.bodyText).toBe(
      "{\"title\":\"Owner book\",\"description\":\"\"}",
    );
  });

  it("fails closed for unexpected readyz session probe statuses", async () => {
    const harness = createHarness({
      originResponse: new Response("origin failure", { status: 503 }),
    });
    const response = await harness.fetch(`${canonicalOrigin}/readyz`);

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "session_check_failed" });
  });

  it("fails closed when the readyz session probe cannot reach the origin", async () => {
    const harness = createHarness({ fetchError: true });
    const response = await harness.fetch(`${canonicalOrigin}/readyz`);

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "session_check_failed" });
  });

  it("does not probe the session for unsupported asset methods", async () => {
    const harness = createHarness();
    const response = await harness.fetch(`${canonicalOrigin}/books/book-1`, {
      method: "POST",
      headers: {
        Origin: canonicalOrigin,
      },
    });

    expect(response.status).toBe(405);
    expect(harness.originRequests).toHaveLength(0);
    expect(harness.assetRequests).toHaveLength(0);
  });

  it("blocks public readyz health data behind the owner session", async () => {
    const anonymous = createHarness({
      originResponse: new Response(null, { status: 401 }),
    });
    const anonymousResponse = await anonymous.fetch(`${canonicalOrigin}/readyz`);

    expect(anonymousResponse.status).toBe(401);
    expect(await anonymousResponse.json()).toEqual({
      error: "session_required",
    });
    expect(anonymous.originRequests).toHaveLength(1);
    expect(anonymous.originRequests[0]?.url).toBe(
      `${originBaseUrl}/api/session`,
    );

    const owner = createHarness({
      originResponses: [
        new Response(null, { status: 204 }),
        new Response(JSON.stringify({ ready: true }), {
          headers: {
            "Content-Type": "application/json",
          },
        }),
      ],
    });
    const ownerResponse = await owner.fetch(`${canonicalOrigin}/readyz`, {
      headers: {
        Cookie: ownerCookie,
      },
    });

    expect(ownerResponse.status).toBe(200);
    expect(await ownerResponse.json()).toEqual({ ready: true });
    expect(owner.originRequests.map((request) => request.url)).toEqual([
      `${originBaseUrl}/api/session`,
      `${originBaseUrl}/readyz`,
    ]);
    expect(owner.originRequests[1]?.headers.get("Cookie")).toBe(ownerCookie);
  });
});

describe("owner API proxy", () => {
  it("lets Go authenticate login and preserves only the owner session cookie", async () => {
    const upstreamHeaders = new Headers({
      "Cache-Control": "private, max-age=60",
      "CF-Access-Client-Secret": "must-not-leak",
      "Content-Type": "application/json",
      "X-Regyre-Origin-Secret": "must-not-leak",
    });
    upstreamHeaders.append(
      "Set-Cookie",
      "__Host-regyre=session-token; Path=/; Secure; HttpOnly; SameSite=Strict",
    );
    upstreamHeaders.append("Set-Cookie", "__Host-other=must-not-leak; Path=/; Secure");

    const harness = createHarness({
      originResponse: new Response(null, {
        status: 204,
        headers: upstreamHeaders,
      }),
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/session`, {
      method: "POST",
      headers: {
        Authorization: "Bearer user-secret",
        "CF-Access-Client-Id": "user-client",
        "CF-Access-Client-Secret": "user-secret",
        "CF-Access-Jwt-Assertion": "browser-jwt",
        "Content-Type": "application/json",
        Cookie: `CF_Authorization=cloudflare-secret; ${ownerCookie}; theme=dark`,
        Origin: canonicalOrigin,
        "X-Regyre-Client": "spoofed-owner",
        "X-Regyre-Gateway-Secret": "spoofed-secret",
      },
      body: JSON.stringify({
        email: "owner@example.com",
        password: "not-a-real-secret",
      }),
    });

    expect(response.status).toBe(204);
    expect(response.headers.getSetCookie()).toEqual([
      "__Host-regyre=session-token; Path=/; Secure; HttpOnly; SameSite=Strict",
    ]);
    expect(response.headers.get("CF-Access-Client-Secret")).toBeNull();
    expect(response.headers.get("X-Regyre-Origin-Secret")).toBeNull();

    const originRequest = harness.originRequests[0];
    expect(originRequest?.url).toBe(`${originBaseUrl}/api/session`);
    expect(originRequest?.method).toBe("POST");
    expect(originRequest?.bodyText).toBe(
      "{\"email\":\"owner@example.com\",\"password\":\"not-a-real-secret\"}",
    );
    expect(originRequest?.headers.get("Origin")).toBe(canonicalOrigin);
    expect(originRequest?.headers.get("Cookie")).toBe(ownerCookie);
    expect(originRequest?.headers.get("Authorization")).toBeNull();
    expect(originRequest?.headers.get("CF-Access-Jwt-Assertion")).toBeNull();
    expect(originRequest?.headers.get("CF-Access-Client-Id")).toBe(
      "origin-client",
    );
    expect(originRequest?.headers.get("CF-Access-Client-Secret")).toBe(
      "origin-secret",
    );
    expect(originRequest?.headers.get("X-Regyre-Client")).toBe("owner");
    expect(originRequest?.headers.get("X-Regyre-Gateway-Secret")).toBe(
      gatewaySecret,
    );
  });

  it("preserves the owner session clearing cookie on logout", async () => {
    const headers = new Headers();
    headers.append(
      "Set-Cookie",
      "__Host-regyre=; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT; Max-Age=0; Secure; HttpOnly; SameSite=Lax",
    );
    headers.append("Set-Cookie", "tracking=secret; Path=/");
    const harness = createHarness({
      originResponse: new Response(null, { status: 204, headers }),
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/session`, {
      method: "DELETE",
      headers: {
        Cookie: `theme=dark; ${ownerCookie}`,
        Origin: canonicalOrigin,
      },
    });

    expect(response.status).toBe(204);
    expect(response.headers.getSetCookie()).toEqual([
      "__Host-regyre=; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT; Max-Age=0; Secure; HttpOnly; SameSite=Lax",
    ]);
    expect(harness.originRequests[0]?.method).toBe("DELETE");
    expect(harness.originRequests[0]?.headers.get("Cookie")).toBe(ownerCookie);
  });

  it("sends owner API requests to Go without browser JWT validation", async () => {
    const harness = createHarness({
      originResponse: new Response(JSON.stringify({ books: [] }), {
        headers: {
          "Content-Type": "application/json",
        },
      }),
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/books`, {
      headers: {
        Cookie: `CF_Authorization=cloudflare-secret; ${ownerCookie}`,
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ books: [] });
    expect(harness.originRequests[0]?.headers.get("Cookie")).toBe(ownerCookie);
    expect(harness.originRequests[0]?.headers.get("X-Regyre-Client")).toBe(
      "owner",
    );
    expect(harness.originRequests).toHaveLength(1);
  });

  it("preserves an upstream private-book 404 without exposing cookies or cache", async () => {
    const headers = new Headers({
      "Cache-Control": "public, max-age=3600",
      "Content-Type": "application/json",
    });
    headers.append("Set-Cookie", "upstream=secret; Path=/");
    const harness = createHarness({
      originResponse: new Response(
        JSON.stringify({ code: "not_found", error: "record not found" }),
        {
          status: 404,
          headers,
        },
      ),
    });
    const response = await harness.fetch(
      `${canonicalOrigin}/api/books/private-book`,
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      code: "not_found",
      error: "record not found",
    });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect(harness.originRequests).toHaveLength(1);
  });

  it("strips every Set-Cookie header outside /api/session", async () => {
    const headers = new Headers({
      "Content-Type": "application/json",
    });
    headers.append("Set-Cookie", `${ownerCookie}; Path=/; Secure; HttpOnly`);
    headers.append("Set-Cookie", "tracking=secret; Path=/");
    const harness = createHarness({
      originResponse: new Response("{}", { status: 200, headers }),
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/books`);

    expect(response.headers.getSetCookie()).toEqual([]);
  });
});

describe("MCP authentication and proxy", () => {
  it("requires a machine JWT before proxying MCP", async () => {
    const harness = createHarness();
    const response = await harness.fetch(`${canonicalOrigin}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: canonicalOrigin,
      },
      body: "{}",
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: "invalid_access_assertion",
    });
    expect(harness.originRequests).toHaveLength(0);
  });

  it("proxies only MCP with machine identity and streams protocol data", async () => {
    const harness = createHarness({
      originResponse: streamedResponse(),
    });
    const token = await signMachineToken();
    const response = await harness.fetch(`${canonicalOrigin}/mcp?session=one`, {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        Authorization: "Bearer user-secret",
        "CF-Access-Client-Id": "user-client",
        "CF-Access-Client-Secret": "user-secret",
        "CF-Access-Jwt-Assertion": token,
        "Content-Type": "application/json",
        Cookie: ownerCookie,
        "Last-Event-ID": "event-7",
        "Mcp-Protocol-Version": "2025-11-25",
        "Mcp-Session-Id": "session-1",
        Origin: canonicalOrigin,
        "X-Regyre-Client": "spoofed-owner",
        "X-Regyre-Gateway-Secret": "spoofed-secret",
      },
      body: "{\"jsonrpc\":\"2.0\"}",
    });

    expect(response.status).toBe(202);
    expect(await response.text()).toBe("streamed");
    expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    expect(response.headers.get("Mcp-Session-Id")).toBe("session-1");
    expect(response.headers.get("Mcp-Protocol-Version")).toBe("2025-11-25");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect(response.headers.get("X-Regyre-Origin-Secret")).toBeNull();

    const originRequest = harness.originRequests[0];
    expect(originRequest?.url).toBe(`${originBaseUrl}/mcp?session=one`);
    expect(originRequest?.method).toBe("POST");
    expect(originRequest?.bodyText).toBe("{\"jsonrpc\":\"2.0\"}");
    expect(originRequest?.headers.get("Origin")).toBe(canonicalOrigin);
    expect(originRequest?.headers.get("Mcp-Session-Id")).toBe("session-1");
    expect(originRequest?.headers.get("Mcp-Protocol-Version")).toBe("2025-11-25");
    expect(originRequest?.headers.get("Last-Event-ID")).toBe("event-7");
    expect(originRequest?.headers.get("CF-Access-Client-Id")).toBe("origin-client");
    expect(originRequest?.headers.get("CF-Access-Client-Secret")).toBe(
      "origin-secret",
    );
    expect(originRequest?.headers.get("X-Regyre-Client")).toBe("agent");
    expect(originRequest?.headers.get("X-Regyre-Gateway-Secret")).toBe(
      gatewaySecret,
    );
    expect(originRequest?.headers.get("Authorization")).toBeNull();
    expect(originRequest?.headers.get("CF-Access-Jwt-Assertion")).toBeNull();
    expect(originRequest?.headers.get("Cookie")).toBeNull();
    expect(originRequest?.headers.get("X-Regyre-Origin-Secret")).toBeNull();
  });

  it("rejects assertions for another audience", async () => {
    const token = await signToken(
      {
        common_name: "agent-client.access",
        sub: "",
      },
      "a".repeat(64),
    );
    const harness = createHarness();
    const response = await harness.fetch(`${canonicalOrigin}/mcp`, {
      headers: {
        "CF-Access-Jwt-Assertion": token,
      },
    });

    expect(response.status).toBe(401);
    expect(harness.originRequests).toHaveLength(0);
  });

  it("rejects service-token claims with a subject or missing common name", async () => {
    const nonemptySubject = await signToken({
      common_name: "agent-client.access",
      sub: "human-1",
    });
    const missingCommonName = await signToken({
      common_name: "",
      sub: "",
    });

    for (const token of [nonemptySubject, missingCommonName]) {
      const harness = createHarness();
      const response = await harness.fetch(`${canonicalOrigin}/mcp`, {
        headers: {
          "CF-Access-Jwt-Assertion": token,
        },
      });
      expect(response.status).toBe(403);
      expect(harness.originRequests).toHaveLength(0);
    }
  });

  it("rejects global session tokens", async () => {
    const token = await signToken({
      type: "org",
      common_name: "agent-client.access",
      sub: "",
    });
    const harness = createHarness();
    const response = await harness.fetch(`${canonicalOrigin}/mcp`, {
      headers: {
        "CF-Access-Jwt-Assertion": token,
      },
    });

    expect(response.status).toBe(403);
  });

  it("fails closed when signing keys cannot be resolved", async () => {
    const token = await signMachineToken();
    const harness = createHarness({
      getKey: async () => {
        throw new Error("keys unavailable");
      },
    });
    const response = await harness.fetch(`${canonicalOrigin}/mcp`, {
      headers: {
        "CF-Access-Jwt-Assertion": token,
      },
    });

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "access_verification_unavailable",
    });
    expect(harness.originRequests).toHaveLength(0);
  });

  it("does not fall back to assets for unknown MCP paths", async () => {
    const token = await signMachineToken();
    const harness = createHarness();
    const response = await harness.fetch(`${canonicalOrigin}/mcp/nested`, {
      headers: {
        "CF-Access-Jwt-Assertion": token,
      },
    });

    expect(response.status).toBe(404);
    expect(harness.assetRequests).toHaveLength(0);
    expect(harness.originRequests).toHaveLength(0);
  });
});

describe("origin proxy safety", () => {
  it("does not follow redirects to another origin", async () => {
    const harness = createHarness({
      originResponse: new Response(null, {
        status: 302,
        headers: {
          Location: "https://outside.example.net/login",
        },
      }),
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/start`);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(
      "https://outside.example.net/login",
    );
    expect(harness.originRequests).toHaveLength(1);
    expect(response.headers.get("CF-Access-Client-Secret")).toBeNull();
  });

  it("follows same-origin GET redirects with fresh sanitized headers", async () => {
    const harness = createHarness({
      originResponses: [
        new Response(null, {
          status: 308,
          headers: {
            Location: "/api/final",
          },
        }),
        new Response("final", { status: 200 }),
      ],
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/start`, {
      headers: {
        Cookie: `theme=dark; ${ownerCookie}`,
      },
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("final");
    expect(harness.originRequests).toHaveLength(2);
    expect(harness.originRequests[1]?.url).toBe(`${originBaseUrl}/api/final`);
    expect(harness.originRequests[1]?.headers.get("CF-Access-Client-Id")).toBe(
      "origin-client",
    );
    expect(harness.originRequests[1]?.headers.get("Cookie")).toBe(ownerCookie);
  });

  it("rewrites internal redirects instead of exposing the origin host", async () => {
    const harness = createHarness({
      originResponses: [
        new Response(null, { status: 204 }),
        new Response(null, {
          status: 307,
          headers: {
            Location: `${originBaseUrl}/api/next`,
          },
        }),
      ],
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/write`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: ownerCookie,
        Origin: canonicalOrigin,
      },
      body: "{\"write\":true}",
    });

    expect(response.status).toBe(307);
    expect(response.headers.get("Location")).toBe(
      `${canonicalOrigin}/api/next`,
    );
    expect(harness.originRequests).toHaveLength(2);
    expect(harness.originRequests[0]?.url).toBe(
      `${originBaseUrl}/api/session`,
    );
    expect(harness.originRequests[1]?.url).toBe(
      `${originBaseUrl}/api/write`,
    );
  });

  it("rejects redirect locations containing credentials", async () => {
    const harness = createHarness({
      originResponse: new Response(null, {
        status: 302,
        headers: {
          Location: "https://user:password@outside.example.net/",
        },
      }),
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/start`);

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "upstream_unavailable" });
  });
});

interface HarnessOptions {
  env?: Env;
  getKey?: JWTVerifyGetKey;
  assetResponse?: Response;
  originResponse?: Response;
  originResponses?: Response[];
  fetchError?: boolean;
}

interface CapturedRequest {
  url: string;
  method: string;
  headers: Headers;
  bodyText: string;
}

function createHarness(options: HarnessOptions = {}) {
  const assetRequests: Array<Request<unknown, CfProperties<unknown>>> = [];
  const originRequests: CapturedRequest[] = [];
  const originResponses = [...(options.originResponses ?? [])];
  const env = options.env ?? baseEnv();
  const assets: Fetcher = {
    async fetch(request) {
      assetRequests.push(new Request(request));
      return options.assetResponse?.clone() ?? new Response("asset");
    },
    connect() {
      throw new Error("connect is not used by these tests");
    },
  };
  env.ASSETS = assets;

  const worker = createWorker({
    getKey: options.getKey ?? getKey,
    async fetchOrigin(request) {
      if (options.fetchError === true) {
        throw new Error("origin unavailable");
      }
      const bodyText = request.body === null
        ? ""
        : await request.clone().text();
      originRequests.push({
        url: request.url,
        method: request.method,
        headers: new Headers(request.headers),
        bodyText,
      });
      return (
        originResponses.shift() ??
        options.originResponse?.clone() ??
        new Response("origin", { status: 200 })
      );
    },
  });

  return {
    env,
    assetRequests,
    originRequests,
    async fetch(input: string, init?: RequestInit): Promise<Response> {
      return worker.fetch!(
        new Request(input, init) as Request<
          unknown,
          IncomingRequestCfProperties<unknown>
        >,
        env,
        {} as ExecutionContext,
      );
    },
  };
}

function baseEnv(): Env {
  return {
    ASSETS: {} as Fetcher,
    ACCESS_TEAM_DOMAIN: teamDomain,
    MACHINE_AUD: machineAudience,
    CANONICAL_ORIGIN: canonicalOrigin,
    ORIGIN_BASE_URL: originBaseUrl,
    ORIGIN_ACCESS_CLIENT_ID: "origin-client",
    ORIGIN_ACCESS_CLIENT_SECRET: "origin-secret",
    GATEWAY_SECRET: gatewaySecret,
    VERSION: "test-version",
  };
}

async function signMachineToken(): Promise<string> {
  return signToken({
    common_name: "agent-client.access",
    sub: "",
  });
}

async function signToken(
  claims: JWTPayload,
  audience = machineAudience,
): Promise<string> {
  return new SignJWT({
    type: "app",
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(teamDomain)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
}

function streamedResponse(): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("streamed"));
      controller.close();
    },
  });
  return new Response(body, {
    status: 202,
    headers: {
      "Cache-Control": "private, max-age=60",
      "Content-Type": "text/event-stream",
      "Mcp-Protocol-Version": "2025-11-25",
      "Mcp-Session-Id": "session-1",
      "Set-Cookie": "origin=secret",
      "X-Regyre-Origin-Secret": "must-not-leak",
    },
  });
}

describe("P7.5 security hardening", () => {
  it("returns 404 locally without probing origin for encoded slashes in book paths", async () => {
    const harness = createHarness({
      assetResponse: new Response("<html>not found shell</html>", {
        headers: { "Content-Type": "text/html" },
      }),
    });
    const response = await harness.fetch(
      `${canonicalOrigin}/books/anything%2fexport`,
    );
    expect(response.status).toBe(404);
    expect(harness.originRequests).toHaveLength(0);
  });

  it("enforces strict CSP matching web/index.html inline script SHA-256 without unsafe-inline scripts", async () => {
    const scriptMatch = indexHtml.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch).not.toBeNull();
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(scriptMatch![1]),
    );
    const bytes = new Uint8Array(digest);
    let binary = "";
    for (const byte of bytes) {
      binary += String.fromCharCode(byte);
    }
    const expectedHash = `'sha256-${btoa(binary)}'`;
    expect(spaCspScriptHash).toBe(expectedHash);

    const harness = createHarness({
      assetResponse: new Response(indexHtml, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      }),
    });
    const response = await harness.fetch(`${canonicalOrigin}/`);
    const csp = response.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toBe(spaContentSecurityPolicy);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain(`script-src 'self' ${expectedHash}`);
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  });

  it("does not overwrite 500 asset errors with 404 on blocked or missing books", async () => {
    const harness = createHarness({
      assetResponse: new Response("asset failure", { status: 500 }),
    });
    const response = await harness.fetch(
      `${canonicalOrigin}/books/anything%2fexport`,
    );
    expect(response.status).toBe(500);
  });

  it("re-validates session gate when origin redirects to an export endpoint", async () => {
    const harness = createHarness({
      originResponses: [
        new Response(null, {
          status: 302,
          headers: {
            Location: `${originBaseUrl}/api/books/book-1/export?format=json`,
          },
        }),
        new Response(null, { status: 401 }),
      ],
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/books`);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "session_required" });
  });

  it("forwards trusted X-Regyre-Client-IP from CF-Connecting-IP and strips spoofed client IP headers", async () => {
    const harness = createHarness({
      originResponse: new Response(null, { status: 204 }),
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/session`, {
      method: "POST",
      headers: {
        "CF-Connecting-IP": "198.51.100.77",
        "X-Forwarded-For": "203.0.113.99",
        "X-Regyre-Client-IP": "203.0.113.99",
        "Content-Type": "application/json",
        Origin: canonicalOrigin,
      },
      body: JSON.stringify({ email: "owner@example.test", password: "pw" }),
    });
    expect(response.status).toBe(204);
    expect(harness.originRequests[0]?.headers.get("X-Regyre-Client-IP")).toBe(
      "198.51.100.77",
    );
    expect(harness.originRequests[0]?.headers.get("X-Forwarded-For")).toBeNull();
  });

  it("rejects non-UUID segments with encoded hex-like suffix locally without origin probe", async () => {
    const harness = createHarness({
      assetResponse: new Response("<html>not found shell</html>", {
        headers: { "Content-Type": "text/html" },
      }),
    });
    const response = await harness.fetch(
      `${canonicalOrigin}/books/slug-not-uuid`,
    );
    expect(response.status).toBe(404);
    expect(harness.originRequests).toHaveLength(0);
  });

  it("returns 401 (not 503) when JWKS has no matching kid and 503 on key fetch failure", async () => {
    const token = await signMachineToken();
    const noMatchHarness = createHarness({
      getKey: async () => {
        throw new joseErrors.JWKSNoMatchingKey();
      },
    });
    const noMatchResponse = await noMatchHarness.fetch(`${canonicalOrigin}/mcp`, {
      method: "POST",
      headers: {
        "CF-Access-Jwt-Assertion": token,
        Origin: canonicalOrigin,
      },
      body: "{}",
    });
    expect(noMatchResponse.status).toBe(401);
    expect(await noMatchResponse.json()).toEqual({
      error: "invalid_access_assertion",
    });

    const failureHarness = createHarness({
      getKey: async () => {
        throw new Error("jwks network error");
      },
    });
    const failureResponse = await failureHarness.fetch(`${canonicalOrigin}/mcp`, {
      method: "POST",
      headers: {
        "CF-Access-Jwt-Assertion": token,
        Origin: canonicalOrigin,
      },
      body: "{}",
    });
    expect(failureResponse.status).toBe(503);
    expect(await failureResponse.json()).toEqual({
      error: "access_verification_unavailable",
    });
  });

  it("returns 404 for unknown non-static paths and invalid /books/ subpaths without probing origin", async () => {
    const bookUuid = "11111111-1111-4111-8111-111111111111";
    for (const pathname of [
      "/books/",
      `/books/${bookUuid}/extra`,
      "/unknown-route",
      "/assets/",
    ]) {
      const harness = createHarness({
        assetResponse: new Response("<html>not found shell</html>", {
          headers: { "Content-Type": "text/html" },
        }),
      });
      const response = await harness.fetch(`${canonicalOrigin}${pathname}`);
      expect(response.status, pathname).toBe(404);
      expect(harness.originRequests, pathname).toHaveLength(0);
    }
  });

  it("caches content-hashed /assets/* responses immutably while keeping HTML and API no-store with HSTS", async () => {
    const jsHarness = createHarness({
      assetResponse: new Response("export {};", {
        status: 200,
        headers: { "Content-Type": "application/javascript; charset=utf-8" },
      }),
    });
    const jsResponse = await jsHarness.fetch(
      `${canonicalOrigin}/assets/index-Ab12Cd34.js`,
    );
    expect(jsResponse.status).toBe(200);
    expect(jsResponse.headers.get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(jsResponse.headers.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains",
    );

    const htmlHarness = createHarness({
      assetResponse: new Response("<html>home</html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      }),
    });
    const htmlResponse = await htmlHarness.fetch(`${canonicalOrigin}/`);
    expect(htmlResponse.headers.get("Cache-Control")).toBe("no-store");
    expect(htmlResponse.headers.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
  });

  it("returns 404 JSON instead of SPA HTML for missing static assets", async () => {
    const harness = createHarness({
      assetResponse: new Response("<html>spa fallback</html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      }),
    });
    const response = await harness.fetch(
      `${canonicalOrigin}/assets/missing-chunk.js`,
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await response.json()).toEqual({ error: "not_found" });
    expect(harness.originRequests).toHaveLength(0);
  });

  it("validates Worker build bindings before deploy", () => {
    const base = {
      ACCESS_TEAM_DOMAIN: teamDomain,
      MACHINE_AUD: machineAudience,
      CANONICAL_ORIGIN: canonicalOrigin,
      ORIGIN_BASE_URL: originBaseUrl,
      VERSION: "0.0.3",
    };
    expect(validateBuildBindings(base).CANONICAL_ORIGIN).toBe(canonicalOrigin);
    expect(() =>
      validateBuildBindings({ ...base, MACHINE_AUD: "not-hex" }),
    ).toThrow();
    expect(() =>
      validateBuildBindings({ ...base, CANONICAL_ORIGIN: "http://insecure.example.com" }),
    ).toThrow();
    expect(() =>
      validateBuildBindings({ ...base, ORIGIN_BASE_URL: canonicalOrigin }),
    ).toThrow();
  });
});
