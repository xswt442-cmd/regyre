import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTVerifyGetKey,
  type JWTPayload,
} from "jose";

import type { RuntimeConfig } from "./config.js";
import type { AccessIdentity } from "./types.js";

const assertionHeader = "cf-access-jwt-assertion";
const remoteKeySets = new Map<string, JWTVerifyGetKey>();

export class AccessError extends Error {
  constructor(
    readonly status: 401 | 403 | 503,
    readonly code:
      | "invalid_access_assertion"
      | "access_verification_unavailable"
      | "access_identity_rejected",
  ) {
    super(code);
  }
}

export async function verifyAccessRequest(
  request: Request,
  config: RuntimeConfig,
  identity: AccessIdentity,
  getKey: JWTVerifyGetKey = remoteAccessKeys(config.teamDomain),
): Promise<void> {
  const token = request.headers.get(assertionHeader);
  if (token === null || token.length === 0) {
    throw new AccessError(401, "invalid_access_assertion");
  }

  const audience =
    identity === "agent" ? config.machineAudience : config.browserAudience;
  let keyFailure = false;
  const trackedGetKey: JWTVerifyGetKey = async (...args) => {
    try {
      return await getKey(...args);
    } catch (error) {
      keyFailure = true;
      throw error;
    }
  };

  let payload: JWTPayload;
  try {
    const result = await jwtVerify(token, trackedGetKey, {
      algorithms: ["RS256"],
      issuer: config.teamDomain,
      audience,
      requiredClaims: ["aud", "exp", "iat", "iss", "sub", "type"],
    });
    payload = result.payload;
  } catch {
    if (keyFailure) {
      throw new AccessError(503, "access_verification_unavailable");
    }
    throw new AccessError(401, "invalid_access_assertion");
  }

  if (payload.type !== "app" || typeof payload.exp !== "number") {
    throw new AccessError(403, "access_identity_rejected");
  }

  if (identity === "owner") {
    if (
      typeof payload.sub !== "string" ||
      payload.sub.length === 0 ||
      payload.email !== config.ownerEmail
    ) {
      throw new AccessError(403, "access_identity_rejected");
    }
    return;
  }

  if (
    payload.sub !== "" ||
    typeof payload.common_name !== "string" ||
    payload.common_name.length === 0
  ) {
    throw new AccessError(403, "access_identity_rejected");
  }
}

function remoteAccessKeys(teamDomain: string): JWTVerifyGetKey {
  const cached = remoteKeySets.get(teamDomain);
  if (cached !== undefined) {
    return cached;
  }
  const keys = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`));
  remoteKeySets.set(teamDomain, keys);
  return keys;
}
