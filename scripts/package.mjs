import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checksums, desktopFilename, filename, targets, version } from "./assets.mjs";
import { packageAppImage } from "./package-appimage.mjs";

const platforms = process.argv.slice(2);
if (!platforms.length) platforms.push(...targets);
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid version");
const options = { stdio: "inherit" };
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
for (const args of [["ci"], ["run", "build"]]) {
  execFileSync(npm, ["--prefix", "web", ...args], {
    ...options, shell: process.platform === "win32",
  });
}
mkdirSync("dist", { recursive: true });
for (const target of platforms) {
  const env = { ...process.env, CGO_ENABLED: "0", GOOS: target, GOARCH: "amd64" };
  execFileSync("go", ["build", "-trimpath", "-o", "dist/" + filename(target), "./cmd/regyre"], {
    ...options,
    env,
  });

  if (target === "windows") {
    execFileSync(
      "go",
      [
        "build",
        "-trimpath",
        `-ldflags=-H=windowsgui -X main.version=${version}`,
        "-o",
        join("..", "dist", desktopFilename("windows")),
        ".",
      ],
      {
        ...options,
        cwd: "desktop",
        env,
      },
    );
  } else if (target === "linux") {
    const tmpDir = mkdtempSync(join(tmpdir(), "regyre-desktop-build-"));
    const bareBin = join(tmpDir, "regyre-desktop");
    try {
      execFileSync(
        "go",
        [
          "build",
          "-trimpath",
          `-ldflags=-X main.version=${version}`,
          "-o",
          bareBin,
          ".",
        ],
        {
          ...options,
          cwd: "desktop",
          env,
        },
      );
      packageAppImage({
        binaryPath: bareBin,
        outputPath: resolve("dist", desktopFilename("linux")),
      });
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}
console.log(checksums("dist", platforms).join("\n"));
