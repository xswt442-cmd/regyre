import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { checksums, filename, targets, version } from "./assets.mjs";

const platforms = process.argv.slice(2);
if (!platforms.length) platforms.push(...targets);
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid version");
const names = platforms.map(filename);
const options = { stdio: "inherit" };
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
for (const args of [["ci"], ["run", "build"]]) {
  execFileSync(npm, ["--prefix", "web", ...args], {
    ...options, shell: process.platform === "win32",
  });
}
mkdirSync("dist", { recursive: true });
for (const [i, target] of platforms.entries()) {
  execFileSync("go", ["build", "-trimpath", "-o", "dist/" + names[i], "./cmd/regyre"], {
    ...options,
    env: { ...process.env, CGO_ENABLED: "0", GOOS: target, GOARCH: "amd64" },
  });
}
console.log(checksums("dist", platforms).join("\n"));
