import { execFile as execFileCallback } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

type SecretRule = {
  name: string;
  pattern: RegExp;
};

type Finding = {
  file: string;
  rule: string;
};

// These signatures intentionally favor confidence over broad matching. The check complements
// provider-side secret scanning without printing a suspected value into CI logs.
const secretRules: readonly SecretRule[] = [
  { name: "private key", pattern: /-----BEGIN (?:RSA|EC|OPENSSH|PGP) PRIVATE KEY-----/ },
  { name: "AWS access key", pattern: /AKIA[0-9A-Z]{16}/ },
  { name: "GitHub token", pattern: /(?:gh[pousr]_[A-Za-z0-9_]{30,}|github_pat_[A-Za-z0-9_]{40,})/ },
  { name: "Stripe secret key", pattern: /sk_(?:live|test)_[A-Za-z0-9]{20,}/ },
  { name: "Slack token", pattern: /xox[baprs]-[A-Za-z0-9-]{20,}/ },
];

async function runGit(args: string[]) {
  const execFile = promisify(execFileCallback);
  const { stdout } = await execFile("git", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  return stdout;
}

const trackedFiles = (await runGit(["ls-files", "-z"]))
  .split("\0")
  .filter(Boolean);
const findings: Finding[] = [];

for (const file of trackedFiles) {
  if (/(?:^|\/)\.env(?:\.|$)/.test(file) && !file.endsWith(".env.example")) {
    findings.push({ file, rule: "tracked environment file" });
    continue;
  }

  let source: string;
  try {
    source = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
    throw error;
  }
  for (const rule of secretRules) {
    if (rule.pattern.test(source)) {
      findings.push({ file, rule: rule.name });
    }
  }
}

if (findings.length > 0) {
  console.error("Secret scan failed. Remove the value and rotate it if it was real:");
  for (const finding of findings) {
    console.error(`- ${finding.file}: ${finding.rule}`);
  }
  process.exit(1);
}

console.log(`Secret scan passed (${trackedFiles.length} tracked files; no high-confidence credentials found).`);
