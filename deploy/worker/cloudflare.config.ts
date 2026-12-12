import { bindings, defineConfig } from "cf/config";

import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const testValues = {
  ACCESS_TEAM_DOMAIN: "https://test.cloudflareaccess.com",
  BROWSER_AUD: "a".repeat(64),
  MACHINE_AUD: "b".repeat(64),
  CANONICAL_ORIGIN: "https://regyre.example.com",
  ORIGIN_BASE_URL: "https://regyre-origin.example.com",
  VERSION: "test",
};

function text(name: keyof typeof testValues, mode: string | undefined): string {
  if (mode === "test") {
    return testValues[name];
  }
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is required to build the Worker`);
  }
  return value;
}

export default defineConfig(({ mode }) => ({
  worker: {
    name: "regyre",
    compatibilityDate: "2026-12-12",
    entrypoint,
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: true,
    },
    cache: {
      enabled: false,
    },
    observability: {
      enabled: true,
      headSamplingRate: 0.01,
      redactQueryString: true,
      logs: {
        enabled: true,
        headSamplingRate: 0.01,
        invocationLogs: false,
        persist: true,
      },
      traces: {
        enabled: true,
        headSamplingRate: 0.01,
        persist: true,
      },
    },
    workersDev: false,
    previewUrls: false,
    env: {
      ACCESS_TEAM_DOMAIN: bindings.text(text("ACCESS_TEAM_DOMAIN", mode)),
      BROWSER_AUD: bindings.text(text("BROWSER_AUD", mode)),
      MACHINE_AUD: bindings.text(text("MACHINE_AUD", mode)),
      CANONICAL_ORIGIN: bindings.text(text("CANONICAL_ORIGIN", mode)),
      ORIGIN_BASE_URL: bindings.text(text("ORIGIN_BASE_URL", mode)),
      VERSION: bindings.text(text("VERSION", mode)),
      OWNER_EMAIL: bindings.secret(),
      ORIGIN_ACCESS_CLIENT_ID: bindings.secret(),
      ORIGIN_ACCESS_CLIENT_SECRET: bindings.secret(),
      GATEWAY_SECRET: bindings.secret(),
    },
  },
}));
