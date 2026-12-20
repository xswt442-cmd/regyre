import type { Env } from "./types.js";

export interface RuntimeConfig {
  assets: Fetcher;
  teamDomain: string;
  machineAudience: string;
  canonicalOrigin: string;
  originBaseUrl: string;
  originAccessClientId: string;
  originAccessClientSecret: string;
  gatewaySecret: string;
  version: string;
}

export class ConfigurationError extends Error {}

export interface BuildBindingValues {
  ACCESS_TEAM_DOMAIN: string;
  MACHINE_AUD: string;
  CANONICAL_ORIGIN: string;
  ORIGIN_BASE_URL: string;
  VERSION: string;
}

export function validateBuildBindings(values: BuildBindingValues): BuildBindingValues {
  const teamDomain = canonicalHttpsOrigin(values.ACCESS_TEAM_DOMAIN, "ACCESS_TEAM_DOMAIN");
  const machineAudience = requiredValue(values.MACHINE_AUD, "MACHINE_AUD");
  if (!isAccessAudience(machineAudience)) {
    throw new ConfigurationError("MACHINE_AUD must be a lowercase hexadecimal Access AUD");
  }
  const canonicalOrigin = canonicalHttpsOrigin(values.CANONICAL_ORIGIN, "CANONICAL_ORIGIN");
  const originBaseUrl = canonicalHttpsOrigin(values.ORIGIN_BASE_URL, "ORIGIN_BASE_URL");
  if (canonicalOrigin === originBaseUrl) {
    throw new ConfigurationError("CANONICAL_ORIGIN and ORIGIN_BASE_URL must be distinct");
  }
  const version = requiredValue(values.VERSION, "VERSION");
  return {
    ACCESS_TEAM_DOMAIN: teamDomain,
    MACHINE_AUD: machineAudience,
    CANONICAL_ORIGIN: canonicalOrigin,
    ORIGIN_BASE_URL: originBaseUrl,
    VERSION: version,
  };
}

export function loadRuntimeConfig(env: Env): RuntimeConfig {
  const teamDomain = canonicalHttpsOrigin(env.ACCESS_TEAM_DOMAIN, "ACCESS_TEAM_DOMAIN");
  const machineAudience = requiredValue(env.MACHINE_AUD, "MACHINE_AUD");
  if (!isAccessAudience(machineAudience)) {
    throw new ConfigurationError("MACHINE_AUD must be a lowercase hexadecimal Access AUD");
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
    machineAudience,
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
