import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { checksums, targets, version } from "./assets.mjs";

const read = file => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const [tag, ...args] = process.argv.slice(2);
assert.match(tag ?? "", /^v\d+\.\d+\.\d+$/);
assert.equal(tag, "v" + version);
for (const dir of ["web", "deploy/worker"]) {
  const lock = JSON.parse(read(dir + "/package-lock.json"));
  assert.equal(JSON.parse(read(dir + "/package.json")).version, version);
  assert.equal(lock.version, version);
  assert.equal(lock.packages[""].version, version);
}
const mcpVersionPattern = new RegExp(`Version:\\s*"${version.replaceAll(".", "\\.")}"`);
assert.match(read("internal/mcpapi/server.go"), mcpVersionPattern, "MCP version mismatch");
const desktopVersionPattern = new RegExp(`var version = "${version.replaceAll(".", "\\.")}"`);
assert.match(read("desktop/main.go"), desktopVersionPattern, "Desktop version mismatch");
const inlineScriptMatch = read("web/index.html").match(/<script>([\s\S]*?)<\/script>/);
assert.ok(inlineScriptMatch, "Missing inline FOUC script in web/index.html");
const inlineScriptHash = createHash("sha256").update(inlineScriptMatch[1], "utf8").digest("base64");
assert.ok(read("deploy/worker/src/http.ts").includes(`'sha256-${inlineScriptHash}'`), "Worker CSP inline script SHA-256 mismatch");
const files = ["README.md", "README.en.md", "AGENTS.md"];
for (const dir of ["docs/development", ".github", "deploy/selfhost", "deploy/worker"]) {
  for (const file of readdirSync(dir).filter(file => file.endsWith(".md"))) {
    files.push(dir + "/" + file);
    if (dir === "docs/development" && file !== "RELEASE.md") {
      const pair = file.match(/^(.+)\.(en|zh-CN)\.md$/);
      assert.ok(pair, file);
      for (const lang of ["en", "zh-CN"]) assert.ok(existsSync(`${dir}/${pair[1]}.${lang}.md`), file);
    }
  }
}
for (const file of files) {
  for (const [, ref] of read(file).matchAll(/(?:\]\(|(?:src|href)=")([^)"\s]+)/g)) {
    const link = decodeURIComponent(ref.split("#")[0]);
    if (link && !/^[a-z]+:/i.test(link)) assert.ok(existsSync(resolve(dirname(file), link)), file + ": " + link);
  }
}
const log = read("CHANGELOG.md");
assert.doesNotMatch(log, /登[录入]|账[户号]|密码|sign[ -]?in|log[ -]?in|password|owner account/i);
const sections = log.split(/^## /m).filter(s => s.startsWith(`[${version}]`));
assert.equal(sections.length, 1, "Expected a unique version section");
const [title, ...body] = sections[0].split("\n");
const draft = args.includes("--preview");
if (!draft || title !== `[${version}]`) {
  const date = title.split(" - ")[1];
  assert.equal(title, `[${version}] - ${date}`);
  assert.equal(new Date(date).toISOString().slice(0, 10), date);
}
const parts = body.join("\n").split(/^### (.+)$/m);
assert.equal(parts.length, 5);
assert.equal(parts[1], "简体中文");
assert.equal(parts[3], "English");
const count = text => text.match(/^- .+/gm)?.length ?? 0;
assert.ok(count(parts[2]) > 0 && count(parts[2]) === count(parts[4]));
const assets = args.indexOf("--assets");
const names = assets < 0 ? [] : checksums(args[assets + 1], targets);
const links = names.map(name => `- [${name}](https://github.com/xswt442-cmd/regyre/releases/download/${tag}/${name})`).join("\n");
console.log(`# regyre ${tag}`);
for (const i of [1, 3]) {
  console.log(`\n### ${parts[i]}\n\n${parts[i+1].trim()}`);
  if (links) console.log(i === 1
    ? `\n**下载与校验**\n\n${links}\n\n程序未签名。用 \`sha256sum\` 或 PowerShell 的 \`Get-FileHash\` 核对 SHA256SUMS。\n- 无头程序：Linux 下载后先用 \`chmod +x\` 授予执行权限，启动后打开 http://127.0.0.1:8080/。\n- 桌面客户端：Windows 可直接双击运行（无控制台窗口）；Linux 下载 \`.AppImage\` 后用 \`chmod +x\` 授予执行权限，需系统提供 GTK 4.14+ 与 WebKitGTK 6.0。`
    : `\n**Download and verify**\n\n${links}\n\nThe binaries are unsigned. Check SHA256SUMS with \`sha256sum\` or PowerShell \`Get-FileHash\`.\n- Headless binaries: on Linux, grant execute permission with \`chmod +x\`, run the binary, and open http://127.0.0.1:8080/.\n- Desktop clients: launch the Windows \`.exe\` directly (no console window); on Linux, run \`chmod +x\` on the \`.AppImage\` (requires system GTK 4.14+ and WebKitGTK 6.0).`);
}
