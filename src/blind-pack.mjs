import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { runGit } from "./git.mjs";
import { runRatchetCheck } from "./ratchet.mjs";

const DIFF_EXCLUDES = [
  ":(exclude)*.lock",
  ":(exclude)*.lockb",
  ":(exclude)*-lock.json",
  ":(exclude)*-lock.yaml",
  ":(exclude)*-lock.yml",
  ":(exclude)package-lock.json",
  ":(exclude)pnpm-lock.yaml",
  ":(exclude)yarn.lock",
  ":(exclude)Cargo.lock",
  ":(exclude)poetry.lock",
  ":(exclude)uv.lock",
  ":(exclude)composer.lock",
  ":(exclude)Gemfile.lock",
  ":(exclude)dist/*",
  ":(exclude)build/*",
  ":(exclude)*/dist/*",
  ":(exclude)*/build/*",
  ":(exclude)node_modules/*",
  ":(exclude)*/node_modules/*",
];

/**
 * Compute SHA-256 hex digest of UTF-8 text.
 * @param {string} content
 * @returns {string}
 */
function sha256Hex(content) {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

/**
 * Generate a 4-artifact blind audit pack (Builder-Auditor Firewall).
 * Strips all commit messages, PR descriptions, and builder summaries.
 * @param {import("../types/index.d.ts").BlindPackOptions} options
 * @returns {import("../types/index.d.ts").BlindPackResult}
 */
export function createBlindAuditPack(options) {
  if (!options || !options.repoPath) {
    throw new Error("createBlindAuditPack requires repoPath");
  }
  if (!options.specPath) {
    throw new Error("createBlindAuditPack requires specPath");
  }
  if (!options.outDir) {
    throw new Error("createBlindAuditPack requires outDir");
  }

  const resolvedRepo = fs.realpathSync(options.repoPath);
  const resolvedSpec = fs.realpathSync(options.specPath);
  const resolvedExecLog = options.execLogPath ? fs.realpathSync(options.execLogPath) : "";
  const baseRef = options.baseRef ?? "HEAD~1";
  const targetRef = options.targetRef ?? "HEAD";
  const includeWorkingTree = Boolean(options.includeWorkingTree);
  const outDir = path.resolve(options.outDir);

  if (fs.existsSync(outDir)) {
    const existing = fs.readdirSync(outDir);
    if (existing.length > 0) {
      throw new Error(
        `Refusing to write into non-empty outDir to preserve blind-pack firewall purity: ${outDir}`
      );
    }
  } else {
    fs.mkdirSync(outDir, { recursive: true });
  }

  // 1. 01-original-spec.txt (exact verbatim copy)
  const specContent = fs.readFileSync(resolvedSpec, "utf8");
  const specDest = path.join(outDir, "01-original-spec.txt");
  fs.writeFileSync(specDest, specContent, "utf8");

  // 2. 02-raw-diff.patch (pure unified git diff; zero commit messages or PR prose)
  const diffArgs = ["diff", "--no-ext-diff"];
  if (includeWorkingTree) {
    diffArgs.push(baseRef);
  } else {
    diffArgs.push(baseRef, targetRef);
  }
  diffArgs.push("--", ".", ...DIFF_EXCLUDES);

  const diffRes = runGit(resolvedRepo, diffArgs);
  if (diffRes.exitCode !== 0) {
    throw new Error(`git diff failed: ${diffRes.stderr.trim()}`);
  }
  const diffDest = path.join(outDir, "02-raw-diff.patch");
  fs.writeFileSync(diffDest, diffRes.stdout, "utf8");

  // 3. 03-ratchet-receipt.json (deterministic 0-token ratchet check)
  const receiptDest = path.join(outDir, "03-ratchet-receipt.json");
  const receipt = runRatchetCheck({
    repoPath: resolvedRepo,
    baseRef,
    targetRef,
    includeWorkingTree,
    outPath: receiptDest,
  });
  const receiptText = fs.readFileSync(receiptDest, "utf8");

  // 4. 04-exec-logs.txt (verbatim logs or explicit missing-log sentinel)
  const execDest = path.join(outDir, "04-exec-logs.txt");
  const generatedAt = new Date().toISOString();
  const execContent = resolvedExecLog
    ? fs.readFileSync(resolvedExecLog, "utf8")
    : `NO_EXEC_LOGS_PROVIDED\nGenerated: ${generatedAt}\nNote: Auditor must independently execute tests and verify logs before PASS.\n`;
  fs.writeFileSync(execDest, execContent, "utf8");

  /** @type {Record<string, string>} */
  const checksums = {
    "01-original-spec.txt": sha256Hex(specContent),
    "02-raw-diff.patch": sha256Hex(diffRes.stdout),
    "03-ratchet-receipt.json": sha256Hex(receiptText),
    "04-exec-logs.txt": sha256Hex(execContent),
  };

  // 5. 00-BLIND-AUDIT-README.md (firewall instructions + neutral checksums only)
  const targetLabel = includeWorkingTree ? "WORKING_TREE" : targetRef;
  const readmeContent = [
    "# Blind Audit Pack (Builder-Auditor Firewall)",
    "",
    "## Firewall Protocol",
    "- Evaluate ONLY from the 4 raw artifacts listed below.",
    "- Do NOT read builder summaries, PR descriptions, or commit messages before recording your initial PASS/REJECT verdict.",
    "- Report P0/P1 spec omissions, silent feature gutting, eval/test bypasses, or contract regressions.",
    "",
    "## Included Raw Artifacts (ONLY)",
    `1. \`01-original-spec.txt\` — Verbatim original specification (sha256: \`${checksums["01-original-spec.txt"].slice(0, 16)}\`)`,
    `2. \`02-raw-diff.patch\` — Raw unified git diff excluding lockfiles/dist/build/commit messages (sha256: \`${checksums["02-raw-diff.patch"].slice(0, 16)}\`)`,
    `3. \`03-ratchet-receipt.json\` — Deterministic 0-token diff ratchet receipt (sha256: \`${checksums["03-ratchet-receipt.json"].slice(0, 16)}\`)`,
    `4. \`04-exec-logs.txt\` — Raw test/build execution logs or explicit missing-log notice (sha256: \`${checksums["04-exec-logs.txt"].slice(0, 16)}\`)`,
    "",
    "## Neutral Pack Metadata",
    `- Generated: ${generatedAt}`,
    `- Diff Range: \`${baseRef}\` .. \`${targetLabel}\``,
    `- Ratchet Verdict: \`${receipt.verdict}\` (exit_code=${receipt.exit_code})`,
    "",
  ].join("\n");

  const readmeDest = path.join(outDir, "00-BLIND-AUDIT-README.md");
  fs.writeFileSync(readmeDest, readmeContent, "utf8");

  return {
    schema_version: "1.0",
    tool: "agent-ratchet",
    generated_at: generatedAt,
    out_dir: outDir,
    base_ref: baseRef,
    target_ref: targetLabel,
    ratchet_verdict: receipt.verdict,
    ratchet_exit_code: receipt.exit_code,
    files: [
      "00-BLIND-AUDIT-README.md",
      "01-original-spec.txt",
      "02-raw-diff.patch",
      "03-ratchet-receipt.json",
      "04-exec-logs.txt",
    ],
    sha256: checksums,
  };
}
