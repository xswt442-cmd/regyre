import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(import.meta.url), "../..");

export function packageAppImage({ binaryPath, outputPath }) {
  const tool = process.env.APPIMAGETOOL || "appimagetool";
  const workDir = mkdtempSync(join(tmpdir(), "regyre-appdir-"));
  const appDir = join(workDir, "regyre.AppDir");
  const binDir = join(appDir, "usr", "bin");
  try {
    mkdirSync(binDir, { recursive: true });
    const targetBin = join(binDir, "regyre-desktop");
    copyFileSync(binaryPath, targetBin);
    chmodSync(targetBin, 0o755);

    const appRun = join(appDir, "AppRun");
    writeFileSync(
      appRun,
      `#!/bin/sh
set -e
HERE="$(dirname "$(readlink -f "$0")")"
exec "$HERE/usr/bin/regyre-desktop" "$@"
`,
      "utf8",
    );
    chmodSync(appRun, 0o755);

    writeFileSync(
      join(appDir, "regyre.desktop"),
      `[Desktop Entry]
Type=Application
Name=regyre
Comment=Local chronicle reader and branch history workspace
Exec=regyre-desktop
Icon=regyre
Categories=Utility;Office;
Terminal=false
`,
      "utf8",
    );

    const iconSrc = join(root, "logo", "transparent-bg", "regyre-icon-256.png");
    copyFileSync(iconSrc, join(appDir, "regyre.png"));
    copyFileSync(iconSrc, join(appDir, ".DirIcon"));

    execFileSync(tool, [appDir, outputPath], {
      stdio: "inherit",
      env: {
        ...process.env,
        ARCH: "x86_64",
        APPIMAGE_EXTRACT_AND_RUN: process.env.APPIMAGE_EXTRACT_AND_RUN ?? "1",
      },
    });
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [binaryPath, outputPath] = process.argv.slice(2);
  if (!binaryPath || !outputPath) {
    console.error("usage: node scripts/package-appimage.mjs <binaryPath> <outputPath>");
    process.exit(2);
  }
  packageAppImage({ binaryPath: resolve(binaryPath), outputPath: resolve(outputPath) });
}
