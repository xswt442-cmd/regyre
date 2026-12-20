import { describe, expect, it } from "vitest";

import {
  canonicalOrigin,
  createHarness,
  gatewaySecret,
  originBaseUrl,
  ownerCookie,
} from "./helpers.js";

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
