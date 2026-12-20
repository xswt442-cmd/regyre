import { errors as joseErrors } from "jose";
import { describe, expect, it } from "vitest";

import { validateBuildBindings } from "../src/config.js";
import { spaContentSecurityPolicy, spaCspScriptHash } from "../src/http.js";
import indexHtml from "../../../web/index.html?raw";
import { createWorker } from "../src/index.js";
import {
  baseEnv,
  canonicalOrigin,
  createHarness,
  machineAudience,
  originBaseUrl,
  signMachineToken,
  teamDomain,
} from "./helpers.js";

describe("static assets and edge security headers", () => {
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

  it("returns 404 JSON and cancels the SPA fallback body for missing static assets", async () => {
    let cancelled = false;
    const originRequests: string[] = [];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("<html>spa fallback</html>"));
      },
      cancel() {
        cancelled = true;
      },
    });
    const env = baseEnv();
    env.ASSETS = {
      async fetch() {
        return new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
      connect() {
        throw new Error("connect is not used by these tests");
      },
    };
    const worker = createWorker({
      async fetchOrigin(request) {
        originRequests.push(request.url);
        return new Response("origin", { status: 200 });
      },
    });
    const response = await worker.fetch!(
      new Request(
        `${canonicalOrigin}/assets/missing-chunk.js`,
      ) as Request<unknown, IncomingRequestCfProperties<unknown>>,
      env,
      {} as ExecutionContext,
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await response.json()).toEqual({ error: "not_found" });
    expect(cancelled).toBe(true);
    expect(originRequests).toHaveLength(0);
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
