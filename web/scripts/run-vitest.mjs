import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const cwd = fs.realpathSync.native(".");
const vitestEntry = fs.realpathSync.native(
  path.join(cwd, "node_modules", "vitest", "vitest.mjs"),
);
const args = process.argv.slice(2);
const result = spawnSync(process.execPath, [vitestEntry, "run", ...args], {
  cwd,
  stdio: "inherit",
});
if (result.error) {
  throw result.error;
}
process.exitCode = result.status ?? 1;
