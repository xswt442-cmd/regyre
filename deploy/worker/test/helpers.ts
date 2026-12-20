import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWTPayload,
  type JWTVerifyGetKey,
} from "jose";

import { createWorker } from "../src/index.js";
import type { Env } from "../src/types.js";

export const canonicalOrigin = "https://regyre.example.com";
export const originBaseUrl = "https://regyre-origin.example.com";
export const teamDomain = "https://test.cloudflareaccess.com";
export const machineAudience = "b".repeat(64);
export const gatewaySecret = "c".repeat(64);
export const ownerCookie = "__Host-regyre=owner-token";

let privateKey: CryptoKey | undefined;
let getKey: JWTVerifyGetKey | undefined;

export async function ensureTestKeys(): Promise<JWTVerifyGetKey> {
  if (getKey && privateKey) {
    return getKey;
  }
  const keyPair = await generateKeyPair("RS256", { extractable: true });
  privateKey = keyPair.privateKey;
  const publicJwk = await exportJWK(keyPair.publicKey);
  publicJwk.alg = "RS256";
  publicJwk.kid = "test-key";
  publicJwk.use = "sig";
  getKey = createLocalJWKSet({ keys: [publicJwk] });
  return getKey;
}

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

export function createHarness(options: HarnessOptions = {}) {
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
    getKey: options.getKey ?? (async (header, token) => (await ensureTestKeys())(header, token)),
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

export function baseEnv(): Env {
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

export async function signMachineToken(): Promise<string> {
  return signToken({
    common_name: "agent-client.access",
    sub: "",
  });
}

export async function signToken(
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
    .sign((await ensureTestKeys(), privateKey!));
}

export function streamedResponse(): Response {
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
