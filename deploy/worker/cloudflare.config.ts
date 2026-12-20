import { bindings, defineConfig } from "cf/config";

import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { validateBuildBindings } from "./src/config.ts";

const testValues = {
  ACCESS_TEAM_DOMAIN: "https://test.cloudflareaccess.com",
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

export default defineConfig(({ mode }) => {
  const validated = validateBuildBindings({
    ACCESS_TEAM_DOMAIN: text("ACCESS_TEAM_DOMAIN", mode),
    MACHINE_AUD: text("MACHINE_AUD", mode),
    CANONICAL_ORIGIN: text("CANONICAL_ORIGIN", mode),
    ORIGIN_BASE_URL: text("ORIGIN_BASE_URL", mode),
    VERSION: text("VERSION", mode),
  });
  return {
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
        ACCESS_TEAM_DOMAIN: bindings.text(validated.ACCESS_TEAM_DOMAIN),
        MACHINE_AUD: bindings.text(validated.MACHINE_AUD),
        CANONICAL_ORIGIN: bindings.text(validated.CANONICAL_ORIGIN),
        ORIGIN_BASE_URL: bindings.text(validated.ORIGIN_BASE_URL),
        VERSION: bindings.text(validated.VERSION),
        ORIGIN_ACCESS_CLIENT_ID: bindings.secret(),
        ORIGIN_ACCESS_CLIENT_SECRET: bindings.secret(),
        GATEWAY_SECRET: bindings.secret(),
      },
    },
  };
});
