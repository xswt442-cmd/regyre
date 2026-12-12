import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const webDirectory = path.dirname(fileURLToPath(import.meta.url));
const browserChannel = process.env.REGYRE_BROWSER_CHANNEL;

export default defineConfig({
  testDir: path.join(webDirectory, "e2e"),
  testMatch: ["regyre.spec.mjs", "hosted.spec.mjs"],
  outputDir: path.resolve(webDirectory, "../testplace/e2e-results"),
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  timeout: 240_000,
  expect: {
    timeout: 15_000,
  },
  reporter: [["line"]],
  use: {
    browserName: "chromium",
    ...(browserChannel ? { channel: browserChannel } : {}),
    headless: true,
    viewport: { width: 1440, height: 900 },
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    permissions: ["clipboard-read", "clipboard-write"],
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
});
