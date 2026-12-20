import { beforeAll, describe, expect, it } from "vitest";

import {
  canonicalOrigin,
  createHarness,
  ensureTestKeys,
  gatewaySecret,
  originBaseUrl,
  ownerCookie,
  signMachineToken,
  signToken,
  streamedResponse,
  baseEnv,
} from "./helpers.js";

beforeAll(async () => {
  await ensureTestKeys();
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
