import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const version = JSON.parse(readFileSync("web/package.json", "utf8")).version;
export const targets = ["linux", "windows"];

export function filename(target) {
  if (!targets.includes(target)) throw new Error("Expected linux or windows");
  return `regyre-v${version}-${target}-amd64${target === "windows" ? ".exe" : ""}`;
}

export function checksums(dir, platforms) {
  const names = platforms.map(filename);
  const lines = names.map(name => {
    const digest = createHash("sha256").update(readFileSync(join(dir, name))).digest("hex");
    return `${digest}  ${name}\n`;
  });
  writeFileSync(join(dir, "SHA256SUMS"), lines.join(""));
  return [...names, "SHA256SUMS"];
}
