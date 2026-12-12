import {
  createLocalJWKSet,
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

import { createWorker } from "../src/index.js";
import type { Env } from "../src/types.js";

const canonicalOrigin = "https://regyre.example.com";
const originBaseUrl = "https://regyre-origin.example.com";
const teamDomain = "https://test.cloudflareaccess.com";
const browserAudience = "a".repeat(64);
const machineAudience = "b".repeat(64);
const ownerEmail = "owner@example.com";
const gatewaySecret = "c".repeat(64);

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

describe("edge authentication", () => {
  it("denies noncanonical default and preview hosts before Access", async () => {
    const harness = createHarness();
    const response = await harness.fetch(
      "https://regyre.workers.dev/books/book-1",
    );

    expect(response.status).toBe(404);
    expect(harness.assetRequests).toHaveLength(0);
    expect(harness.originRequests).toHaveLength(0);
  });

  it("rejects a request without a signed Access assertion", async () => {
    const harness = createHarness();
    const response = await harness.fetch(`${canonicalOrigin}/books/book-1`);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: "invalid_access_assertion",
    });
    expect(harness.assetRequests).toHaveLength(0);
  });

  it("serves all non-dynamic paths through the sanitized asset binding", async () => {
    const harness = createHarness({
      assetResponse: new Response("<html>reader</html>", {
        headers: {
          "Cache-Control": "public, max-age=3600",
          "Content-Type": "text/html",
          ETag: "\"asset\"",
          "Set-Cookie": "origin=secret",
        },
      }),
    });
    const token = await signToken({
      sub: "human-1",
      email: ownerEmail,
    });
    const response = await harness.fetch(`${canonicalOrigin}/books/book-1`, {
      headers: {
        Accept: "text/html",
        Authorization: "Bearer user-secret",
        "CF-Access-Client-Id": "user-client",
        "CF-Access-Jwt-Assertion": token,
        Cookie: "CF_Authorization=user-secret",
        "X-Regyre-Client": "spoofed",
        "X-Regyre-Gateway-Secret": "spoofed",
      },
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<html>reader</html>");
    expect(response.headers.get("Content-Type")).toBe("text/html");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("ETag")).toBeNull();
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect(response.headers.get("X-Regyre-Worker-Version")).toBe("test-version");

    const assetRequest = harness.assetRequests[0];
    expect(assetRequest).toBeDefined();
    expect(assetRequest?.headers.get("Accept")).toBe("text/html");
    expect(assetRequest?.headers.get("Authorization")).toBeNull();
    expect(assetRequest?.headers.get("CF-Access-Client-Id")).toBeNull();
    expect(assetRequest?.headers.get("CF-Access-Jwt-Assertion")).toBeNull();
    expect(assetRequest?.headers.get("Cookie")).toBeNull();
    expect(assetRequest?.headers.get("X-Regyre-Client")).toBeNull();
    expect(assetRequest?.headers.get("X-Regyre-Gateway-Secret")).toBeNull();
  });

  it("requires the owner email and a nonempty human subject", async () => {
    const wrongEmail = await signToken({
      sub: "human-1",
      email: "someone@example.com",
    });
    const emptySubject = await signToken({
      sub: "",
      email: ownerEmail,
    });

    for (const token of [wrongEmail, emptySubject]) {
      const harness = createHarness();
      const response = await harness.fetch(`${canonicalOrigin}/api/books`, {
        headers: {
          "CF-Access-Jwt-Assertion": token,
        },
      });
      expect(response.status).toBe(403);
      expect(harness.originRequests).toHaveLength(0);
    }
  });

  it("does not accept a machine assertion for browser or API routes", async () => {
    const token = await signToken(
      {
        common_name: "agent-client.access",
        sub: "",
      },
      machineAudience,
    );
    const harness = createHarness();
    const response = await harness.fetch(`${canonicalOrigin}/books/book-1`, {
      headers: {
        "CF-Access-Jwt-Assertion": token,
      },
    });

    expect(response.status).toBe(401);
    expect(harness.assetRequests).toHaveLength(0);
  });

  it("proxies only /mcp with machine identity and streams protocol data", async () => {
    const harness = createHarness({
      originResponse: streamedResponse(),
    });
    const token = await signToken(
      {
        common_name: "agent-client.access",
        sub: "",
      },
      machineAudience,
    );
    const response = await harness.fetch(`${canonicalOrigin}/mcp?session=one`, {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        Authorization: "Bearer user-secret",
        "CF-Access-Client-Id": "user-client",
        "CF-Access-Client-Secret": "user-secret",
        "CF-Access-Jwt-Assertion": token,
        "Content-Type": "application/json",
        Cookie: "CF_Authorization=user-secret",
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
    expect(originRequest).toBeDefined();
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
    expect(originRequest?.headers.get("Cookie")).toBeNull();
    expect(originRequest?.headers.get("X-Regyre-Origin-Secret")).toBeNull();
  });

  it("does not accept a browser assertion for /mcp", async () => {
    const token = await signToken({
      sub: "human-1",
      email: ownerEmail,
    });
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
    const nonemptySubject = await signToken(
      {
        common_name: "agent-client.access",
        sub: "human-1",
      },
      machineAudience,
    );
    const missingCommonName = await signToken(
      {
        common_name: "",
        sub: "",
      },
      machineAudience,
    );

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

  it("rejects global session tokens and assertions for another AUD", async () => {
    const globalToken = await signToken({
      type: "org",
      sub: "human-1",
      email: ownerEmail,
    });
    const wrongAudience = await signToken(
      {
        sub: "human-1",
        email: ownerEmail,
      },
      machineAudience,
    );

    const globalHarness = createHarness();
    const globalResponse = await globalHarness.fetch(
      `${canonicalOrigin}/api/books`,
      {
        headers: {
          "CF-Access-Jwt-Assertion": globalToken,
        },
      },
    );
    expect(globalResponse.status).toBe(403);

    const audienceHarness = createHarness();
    const audienceResponse = await audienceHarness.fetch(
      `${canonicalOrigin}/api/books`,
      {
        headers: {
          "CF-Access-Jwt-Assertion": wrongAudience,
        },
      },
    );
    expect(audienceResponse.status).toBe(401);
  });

  it("fails closed when signing keys cannot be resolved", async () => {
    const token = await signToken({
      sub: "human-1",
      email: ownerEmail,
    });
    const harness = createHarness({
      getKey: async () => {
        throw new Error("keys unavailable");
      },
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/books`, {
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

  it("fails closed when required configuration is missing or invalid", async () => {
    for (const env of [
      { ...baseEnv(), ORIGIN_ACCESS_CLIENT_SECRET: "" },
      { ...baseEnv(), BROWSER_AUD: machineAudience },
      { ...baseEnv(), CANONICAL_ORIGIN: "http://regyre.example.com" },
    ]) {
      const harness = createHarness({ env });
      const response = await harness.fetch(`${canonicalOrigin}/api/books`);
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "worker_misconfigured" });
      expect(harness.originRequests).toHaveLength(0);
    }
  });

  it("does not fall back to assets for unknown API or MCP paths", async () => {
    const ownerToken = await signToken({
      sub: "human-1",
      email: ownerEmail,
    });
    const machineToken = await signToken(
      {
        common_name: "agent-client.access",
        sub: "",
      },
      machineAudience,
    );

    const apiHarness = createHarness({
      originResponse: new Response("missing", { status: 404 }),
    });
    const apiResponse = await apiHarness.fetch(
      `${canonicalOrigin}/api/missing`,
      {
        headers: {
          "CF-Access-Jwt-Assertion": ownerToken,
        },
      },
    );
    expect(apiResponse.status).toBe(404);
    expect(apiHarness.assetRequests).toHaveLength(0);

    const mcpHarness = createHarness();
    const mcpResponse = await mcpHarness.fetch(
      `${canonicalOrigin}/mcp/nested`,
      {
        headers: {
          "CF-Access-Jwt-Assertion": machineToken,
        },
      },
    );
    expect(mcpResponse.status).toBe(404);
    expect(mcpHarness.assetRequests).toHaveLength(0);
    expect(mcpHarness.originRequests).toHaveLength(0);
  });

  it("does not send unsupported asset methods through the binding", async () => {
    const token = await signToken({
      sub: "human-1",
      email: ownerEmail,
    });
    const harness = createHarness();
    const response = await harness.fetch(`${canonicalOrigin}/books/book-1`, {
      method: "POST",
      headers: {
        "CF-Access-Jwt-Assertion": token,
      },
    });

    expect(response.status).toBe(405);
    expect(harness.assetRequests).toHaveLength(0);
  });
});

describe("origin proxy safety", () => {
  it("sets owner identity for API requests", async () => {
    const harness = createHarness();
    const token = await signToken({
      sub: "human-1",
      email: ownerEmail,
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/books`, {
      headers: {
        "CF-Access-Jwt-Assertion": token,
        Origin: canonicalOrigin,
      },
    });

    expect(response.status).toBe(200);
    expect(harness.originRequests[0]?.headers.get("X-Regyre-Client")).toBe(
      "owner",
    );
    expect(harness.originRequests[0]?.headers.get("Origin")).toBe(
      canonicalOrigin,
    );
  });

  it("does not follow redirects to another origin", async () => {
    const harness = createHarness({
      originResponse: new Response(null, {
        status: 302,
        headers: {
          Location: "https://outside.example.net/login",
        },
      }),
    });
    const token = await signToken({
      sub: "human-1",
      email: ownerEmail,
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/login`, {
      headers: {
        "CF-Access-Jwt-Assertion": token,
      },
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(
      "https://outside.example.net/login",
    );
    expect(harness.originRequests).toHaveLength(1);
    expect(response.headers.get("CF-Access-Client-Secret")).toBeNull();
  });

  it("follows same-origin GET redirects with a fresh sanitized request", async () => {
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
    const token = await signToken({
      sub: "human-1",
      email: ownerEmail,
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/start`, {
      headers: {
        "CF-Access-Jwt-Assertion": token,
      },
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("final");
    expect(harness.originRequests).toHaveLength(2);
    expect(harness.originRequests[1]?.url).toBe(`${originBaseUrl}/api/final`);
    expect(harness.originRequests[1]?.headers.get("CF-Access-Client-Id")).toBe(
      "origin-client",
    );
  });

  it("rewrites internal redirects instead of exposing the origin host", async () => {
    const harness = createHarness({
      originResponse: new Response(null, {
        status: 307,
        headers: {
          Location: `${originBaseUrl}/api/next`,
        },
      }),
    });
    const token = await signToken({
      sub: "human-1",
      email: ownerEmail,
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/write`, {
      method: "POST",
      headers: {
        "CF-Access-Jwt-Assertion": token,
        "Content-Type": "application/json",
      },
      body: "{\"write\":true}",
    });

    expect(response.status).toBe(307);
    expect(response.headers.get("Location")).toBe(
      `${canonicalOrigin}/api/next`,
    );
    expect(harness.originRequests).toHaveLength(1);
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
    const token = await signToken({
      sub: "human-1",
      email: ownerEmail,
    });
    const response = await harness.fetch(`${canonicalOrigin}/api/login`, {
      headers: {
        "CF-Access-Jwt-Assertion": token,
      },
    });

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
    BROWSER_AUD: browserAudience,
    MACHINE_AUD: machineAudience,
    OWNER_EMAIL: ownerEmail,
    CANONICAL_ORIGIN: canonicalOrigin,
    ORIGIN_BASE_URL: originBaseUrl,
    ORIGIN_ACCESS_CLIENT_ID: "origin-client",
    ORIGIN_ACCESS_CLIENT_SECRET: "origin-secret",
    GATEWAY_SECRET: gatewaySecret,
    VERSION: "test-version",
  };
}

async function signToken(
  claims: JWTPayload,
  audience = browserAudience,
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
