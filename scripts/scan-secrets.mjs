import { spawnSync } from "node:child_process";
import { readFile, lstat } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const PLACEHOLDER_VALUE =
  /^(?:<[^>]+>|\$\{[^}]+\}|(?:example|placeholder|changeme|dummy|sample|redacted|your[_-]))/i;

export const SECRET_RULES = [
  {
    name: "private key header",
    pattern: /-----BEGIN(?: [A-Z0-9]+)? PRIVATE KEY-----/,
  },
  {
    name: "AWS access key ID",
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  },
  {
    name: "GitHub token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{20,255})\b/,
  },
  {
    name: "GitLab token",
    pattern: /\bglpat-[A-Za-z0-9_-]{20,255}\b/,
  },
  {
    name: "Google API key",
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/,
  },
  {
    name: "Slack token",
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,255}\b/,
  },
  {
    name: "Stripe secret key",
    pattern: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,255}\b/,
  },
  {
    name: "OpenAI API key",
    pattern: /\bsk-(?!ant-)(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,255}\b/,
  },
  {
    name: "Anthropic API key",
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,255}\b/,
  },
  {
    name: "npm token",
    pattern: /\bnpm_[A-Za-z0-9]{36}\b/,
  },
  {
    name: "JSON Web Token",
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  },
  {
    name: "credential assignment",
    pattern:
      /(?:\b|_)(?:api[_-]?key|apikey|secret(?:[_-]?key)?|aws[_-]?secret[_-]?access[_-]?key|client[_-]?secret|access[_-]?token|auth[_-]?token|bearer[_-]?token|password|passwd|private[_-]?key|signing[_-]?key)\b["'`]?\s*[:=]\s*(?<value>"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[^\s"'`\\,;]{16,})/i,
    validate: (match) =>
      looksLikeSecret(match.groups.value, { minimumLength: 20, minimumEntropy: 4 }),
  },
  {
    name: "database URL password",
    pattern:
      /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s/@]+:(?<value>[^@\s/]{8,})@/i,
    validate: (match) =>
      looksLikeSecret(match.groups.value, { minimumLength: 12, minimumEntropy: 3.5 }),
  },
];

function shannonEntropy(value) {
  const counts = new Map();
  for (const character of value) {
    counts.set(character, (counts.get(character) ?? 0) + 1);
  }

  return [...counts.values()].reduce((entropy, count) => {
    const probability = count / value.length;
    return entropy - probability * Math.log2(probability);
  }, 0);
}

function looksLikeSecret(rawValue, { minimumLength, minimumEntropy }) {
  const value = rawValue.replace(/^["'`]|["'`]$/g, "").trim();
  if (value.length < minimumLength || PLACEHOLDER_VALUE.test(value)) {
    return false;
  }

  if (/^[0-9a-f]{32,}$/i.test(value)) {
    return shannonEntropy(value) >= 3.2;
  }

  const characterClasses = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((pattern) =>
    pattern.test(value),
  );
  return characterClasses.length >= 3 && shannonEntropy(value) >= minimumEntropy;
}

function ruleMatches(line, rule) {
  const flags = rule.pattern.flags.includes("g")
    ? rule.pattern.flags
    : `${rule.pattern.flags}g`;
  const matcher = new RegExp(rule.pattern.source, flags);
  for (const match of line.matchAll(matcher)) {
    if (!rule.validate || rule.validate(match)) {
      return true;
    }
  }
  return false;
}

export function scanText(text, rules = SECRET_RULES) {
  const findings = [];
  const lines = text.split(/\r?\n/);

  lines.forEach((line, index) => {
    rules.forEach((rule) => {
      if (ruleMatches(line, rule)) {
        findings.push({ line: index + 1, rule: rule.name });
      }
    });
  });

  return findings;
}

export function formatFindings(filePath, findings) {
  return findings.map(
    ({ line, rule }) => `${JSON.stringify(filePath)}:${line} ${rule}`,
  );
}

function decodeUtf8(buffer) {
  if (buffer.subarray(0, 8192).includes(0)) {
    return null;
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return null;
  }
}

function runGit(root, args) {
  const result = spawnSync("git", ["-C", root, ...args], {
    encoding: null,
    maxBuffer: 16 * 1024 * 1024,
  });

  if (result.error) {
    throw new Error(`unable to run git: ${result.error.code ?? "unknown error"}`);
  }
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} exited with status ${result.status}`);
  }

  return result.stdout;
}

async function scanTrackedFiles() {
  const cwd = process.cwd();
  const root = runGit(cwd, ["rev-parse", "--show-toplevel"]).toString("utf8").trim();
  const trackedPaths = runGit(root, ["ls-files", "-z", "--cached"])
    .toString("utf8")
    .split("\0")
    .filter(Boolean);

  const findings = [];
  let scannedFiles = 0;
  let skippedFiles = 0;

  for (const filePath of trackedPaths) {
    const absolutePath = resolve(root, filePath);
    let fileStats;
    try {
      fileStats = await lstat(absolutePath);
    } catch (error) {
      if (error?.code === "ENOENT") {
        skippedFiles += 1;
        continue;
      }
      throw error;
    }
    if (!fileStats.isFile()) {
      skippedFiles += 1;
      continue;
    }

    let contents;
    try {
      contents = await readFile(absolutePath);
    } catch (error) {
      if (error?.code === "ENOENT") {
        skippedFiles += 1;
        continue;
      }
      throw error;
    }
    const text = decodeUtf8(contents);
    if (text === null) {
      skippedFiles += 1;
      continue;
    }

    scannedFiles += 1;
    for (const finding of scanText(text)) {
      findings.push({ filePath, ...finding });
    }
  }

  return { findings, scannedFiles, skippedFiles };
}

async function main() {
  const { findings, scannedFiles, skippedFiles } = await scanTrackedFiles();

  if (findings.length === 0) {
    console.log(
      `Secret scan passed: ${scannedFiles} text files scanned, ${skippedFiles} non-text entries skipped.`,
    );
    return;
  }

  console.error(`Secret scan found ${findings.length} potential secret(s).`);
  for (const { filePath, line, rule } of findings) {
    console.error(formatFindings(filePath, [{ line, rule }])[0]);
  }
  process.exitCode = 1;
}

const entryPoint = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (import.meta.url === entryPoint) {
  main().catch((error) => {
    console.error(`Secret scan failed: ${error.message}`);
    process.exitCode = 2;
  });
}
