import type { Env } from "./types.js";

export interface RuntimeConfig {
  assets: Fetcher;
  teamDomain: string;
  browserAudience: string;
  machineAudience: string;
  ownerEmail: string;
  canonicalOrigin: string;
  originBaseUrl: string;
  originAccessClientId: string;
  originAccessClientSecret: string;
  gatewaySecret: string;
  version: string;
}

export class ConfigurationError extends Error {}

export function loadRuntimeConfig(env: Env): RuntimeConfig {
  const teamDomain = canonicalHttpsOrigin(env.ACCESS_TEAM_DOMAIN, "ACCESS_TEAM_DOMAIN");
  const browserAudience = requiredValue(env.BROWSER_AUD, "BROWSER_AUD");
  const machineAudience = requiredValue(env.MACHINE_AUD, "MACHINE_AUD");
  if (!isAccessAudience(browserAudience)) {
    throw new ConfigurationError("BROWSER_AUD must be a lowercase hexadecimal Access AUD");
  }
  if (!isAccessAudience(machineAudience)) {
    throw new ConfigurationError("MACHINE_AUD must be a lowercase hexadecimal Access AUD");
  }
  if (browserAudience === machineAudience) {
    throw new ConfigurationError("BROWSER_AUD and MACHINE_AUD must be distinct");
  }

  const ownerEmail = requiredValue(env.OWNER_EMAIL, "OWNER_EMAIL");
  if (!/^[^@\s]+@[^@\s]+$/.test(ownerEmail)) {
    throw new ConfigurationError("OWNER_EMAIL must be a single email address");
  }

  const canonicalOrigin = canonicalHttpsOrigin(env.CANONICAL_ORIGIN, "CANONICAL_ORIGIN");
  const originBaseUrl = canonicalHttpsOrigin(env.ORIGIN_BASE_URL, "ORIGIN_BASE_URL");
  if (canonicalOrigin === originBaseUrl) {
    throw new ConfigurationError("CANONICAL_ORIGIN and ORIGIN_BASE_URL must be distinct");
  }

  const gatewaySecret = requiredValue(env.GATEWAY_SECRET, "GATEWAY_SECRET");
  if (!/^[0-9a-f]{64}$/.test(gatewaySecret)) {
    throw new ConfigurationError("GATEWAY_SECRET must be 64 lowercase hexadecimal characters");
  }
  if (typeof env.ASSETS?.fetch !== "function") {
    throw new ConfigurationError("ASSETS binding is required");
  }

  return {
    assets: env.ASSETS,
    teamDomain,
    browserAudience,
    machineAudience,
    ownerEmail,
    canonicalOrigin,
    originBaseUrl,
    originAccessClientId: requiredValue(env.ORIGIN_ACCESS_CLIENT_ID, "ORIGIN_ACCESS_CLIENT_ID"),
    originAccessClientSecret: requiredValue(
      env.ORIGIN_ACCESS_CLIENT_SECRET,
      "ORIGIN_ACCESS_CLIENT_SECRET",
    ),
    gatewaySecret,
    version: requiredValue(env.VERSION, "VERSION"),
  };
}

function requiredValue(value: string, name: string): string {
  if (typeof value !== "string" || value.length === 0 || value !== value.trim()) {
    throw new ConfigurationError(`${name} must be a non-empty value without surrounding whitespace`);
  }
  return value;
}

function canonicalHttpsOrigin(value: string, name: string): string {
  const raw = requiredValue(value, name);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ConfigurationError(`${name} must be an HTTPS origin`);
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new ConfigurationError(`${name} must be an HTTPS origin without credentials or a path`);
  }
  return parsed.origin;
}

function isAccessAudience(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}
