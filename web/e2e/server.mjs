import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const executable = fileURLToPath(new URL(
  process.platform === "win32" ? "../../bin/regyre-e2e.exe" : "../../bin/regyre-e2e",
  import.meta.url,
));
let built = false;

export async function startRegyre() {
  const databaseURL = process.env.REGYRE_E2E_DATABASE_URL;
  if (!databaseURL) {
    throw new Error("Set REGYRE_E2E_DATABASE_URL to a dedicated empty PostgreSQL database.");
  }
  const address = process.env.REGYRE_E2E_ADDR ?? "127.0.0.1:8083";
  const origin = new URL("http://" + address).origin;
  const binary = process.env.REGYRE_E2E_BINARY ?? executable;
  if (!process.env.REGYRE_E2E_BINARY && !built) {
    await mkdir(new URL("../../bin/", import.meta.url), { recursive: true });
    execFileSync("go", ["build", "-o", binary, "./cmd/regyre"], { cwd: root, stdio: "inherit" });
    built = true;
  }

  const child = spawn(binary, [], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: databaseURL, REGYRE_ADDR: address },
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  let logs = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { logs = (logs + chunk).slice(-8000); });
  const exited = once(child, "close").then(([code, signal]) => ({ code, signal }));
  async function stop() {
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      child.kill();
    }
    await exited;
  }

  try {
    await once(child, "spawn");
    const deadline = Date.now() + 15000;
    let lastError;
    while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
      if (!logs.includes("regyre listening at " + origin)) {
        await delay(100);
        continue;
      }
      try {
        const response = await fetch(origin + "/readyz", { signal: AbortSignal.timeout(1000) });
        if (response.ok && (await response.json()).ready) {
          return { origin, endpoint: origin + "/mcp", stop };
        }
        lastError = new Error("readiness returned " + response.status);
      } catch (error) {
        lastError = error;
      }
      await delay(100);
    }
    throw new Error("regyre did not become ready.\n" + logs, { cause: lastError });
  } catch (error) {
    await stop();
    throw error;
  }
}
