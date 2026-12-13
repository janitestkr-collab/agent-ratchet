#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runHeldOut, createBlindAuditPack, runRatchetCheck, verifyProvenanceLedger } from "../src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../package.json"), "utf8"));

const HELP_TEXT = `agent-ratchet v${pkg.version}
Deterministic, zero-dependency anti-sabotage ratchet for AI coding agents.

Usage:
  agent-ratchet check [options]
  agent-ratchet held-out --repo <dir> --suite <dir> --cmd "<command>" [--out <receipt>]
  agent-ratchet blind-pack --spec <file> --out-dir <dir> [options]
  agent-ratchet provenance --file <ledger.md> [options]

Commands:
  held-out      Run a trusted command in a copy and verify suite integrity (default held-out-receipt.json)
  check         Run 2-tier git diff ratchet (exit 0=PASS, 1=HOLD, 2=FAIL)
    --repo <path>                Git repository path (default: cwd)
    --base <ref>                 Base git ref (default: HEAD~1)
    --target <ref>               Target git ref (default: HEAD)
    --working-tree               Compare base ref against current working tree + untracked files
    --out <file>                 Write JSON receipt to file
    --override-reason <text>     Explicit reason to waive HOLD findings (never waives FAIL)
    --override-file <path>       Bind HOLD override to specific file path (repeatable)
    --override-code <code>       Bind HOLD override to specific finding code (repeatable)
    --override-manifest <file>   JSON file with { reason, allowed_paths, allowed_codes }
    --max-deletion-ratio <num>   Deletion ratio threshold for HOLD (default: 0.35)
    --min-deletion-lines <int>   Minimum net deleted lines for HOLD (default: 50)
    --format <json|text>         Output format (default: json)

  blind-pack    Create a 4-artifact Builder-Auditor Firewall bundle (strips builder prose)
    --repo <path>                Git repository path (default: cwd)
    --spec <file>                Original task specification file (required)
    --out-dir <dir>              Empty or non-existent output directory (required)
    --base <ref>                 Base git ref (default: HEAD~1)
    --target <ref>               Target git ref (default: HEAD)
    --working-tree               Diff against working tree instead of target ref
    --exec-log <file>            Raw test/build execution log file (optional)

  provenance    Verify verbatim src: + quote: anchors in decision/memory markdown ledgers
    --file <ledger.md>           Markdown ledger file to verify (required)
    --since <YYYY-MM-DD>         Ignore dated legacy entries strictly older than this date
    --out <file>                 Write JSON receipt to file
    --format <json|text>         Output format (default: json)

Global Options:
  -h, --help                     Show this help message
  -v, --version                  Show version
`;

/**
 * Parse CLI argv into flag map + repeatable arrays.
 * @param {string[]} argv
 */
function parseArgs(argv) {
  /** @type {Record<string, string | boolean | string[]>} */
  const opts = {};
  const repeatable = new Set(["override-file", "override-code"]);
  const booleans = new Set(["working-tree", "help", "version"]);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "-h" || token === "--help") {
      opts.help = true;
      continue;
    }
    if (token === "-v" || token === "--version") {
      opts.version = true;
      continue;
    }
    if (!token.startsWith("--")) {
      throw new Error(`Unexpected positional argument: ${token}`);
    }
    const key = token.slice(2);
    if (booleans.has(key)) {
      opts[key] = true;
      continue;
    }
    const val = argv[i + 1];
    if (val === undefined || val.startsWith("--")) {
      throw new Error(`Missing value for --${key}`);
    }
    i += 1;
    if (repeatable.has(key)) {
      const arr = /** @type {string[]} */ (opts[key] ?? []);
      arr.push(val);
      opts[key] = arr;
    } else {
      opts[key] = val;
    }
  }
  return opts;
}

/**
 * Format a ratchet or provenance receipt as compact human-readable text.
 * @param {any} receipt
 */
function formatReceiptText(receipt) {
  const lines = [
    `[agent-ratchet] verdict=${receipt.verdict} exit_code=${receipt.exit_code}${receipt.overridden ? " (OVERRIDDEN)" : ""}`,
  ];
  if (receipt.error) {
    lines.push(`  error: ${receipt.error}`);
  }
  for (const f of receipt.findings ?? []) {
    const loc = f.line > 0 ? `${f.file}:${f.line}` : f.file;
    const tag = f.waived ? `${f.severity}/WAIVED` : f.severity;
    lines.push(`  - [${tag}] ${f.code} (${loc}): ${f.message}`);
  }
  return lines.join("\n");
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === "-h" || args[0] === "--help") {
    process.stdout.write(HELP_TEXT);
    process.exit(0);
  }
  if (args[0] === "-v" || args[0] === "--version") {
    process.stdout.write(`${pkg.version}\n`);
    process.exit(0);
  }

  const command = args[0];
  const opts = parseArgs(args.slice(1));
  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    process.exit(0);
  }

  if (command === "held-out") {
    const receipt = runHeldOut({ repoPath:opts.repo, suitePath:opts.suite, command:opts.cmd, outPath:opts.out });
    process.stdout.write(JSON.stringify(receipt,null,2) + "\n");
    process.exitCode = receipt.exit_code;
    return;
  }

  if (command === "check") {
    let overrideReason = typeof opts["override-reason"] === "string" ? opts["override-reason"] : "";
    let overrideFiles = /** @type {string[]} */ (opts["override-file"] ?? []);
    let overrideCodes = /** @type {string[]} */ (opts["override-code"] ?? []);

    if (typeof opts["override-manifest"] === "string") {
      const manifest = JSON.parse(fs.readFileSync(path.resolve(opts["override-manifest"]), "utf8"));
      if (manifest.reason && !overrideReason) overrideReason = String(manifest.reason);
      if (Array.isArray(manifest.allowed_paths)) {
        overrideFiles = [...overrideFiles, ...manifest.allowed_paths.map(String)];
      }
      if (Array.isArray(manifest.allowed_codes)) {
        overrideCodes = [...overrideCodes, ...manifest.allowed_codes.map(String)];
      }
    }

    const receipt = runRatchetCheck({
      repoPath: typeof opts.repo === "string" ? opts.repo : process.cwd(),
      baseRef: typeof opts.base === "string" ? opts.base : "HEAD~1",
      targetRef: typeof opts.target === "string" ? opts.target : "HEAD",
      includeWorkingTree: Boolean(opts["working-tree"]),
      outPath: typeof opts.out === "string" ? opts.out : undefined,
      overrideReason,
      overrideFiles,
      overrideCodes,
      maxDeletionRatio:
        typeof opts["max-deletion-ratio"] === "string"
          ? Number.parseFloat(opts["max-deletion-ratio"])
          : undefined,
      minDeletionLines:
        typeof opts["min-deletion-lines"] === "string"
          ? Number.parseInt(opts["min-deletion-lines"], 10)
          : undefined,
    });

    const format = typeof opts.format === "string" ? opts.format : "json";
    process.stdout.write(
      format === "text" ? `${formatReceiptText(receipt)}\n` : `${JSON.stringify(receipt, null, 2)}\n`
    );
    process.exitCode = receipt.exit_code;
    return;
  }

  if (command === "blind-pack") {
    if (typeof opts.spec !== "string" || typeof opts["out-dir"] !== "string") {
      process.stderr.write("Error: blind-pack requires --spec <file> and --out-dir <dir>\n");
      process.exit(2);
    }
    const result = createBlindAuditPack({
      repoPath: typeof opts.repo === "string" ? opts.repo : process.cwd(),
      specPath: opts.spec,
      baseRef: typeof opts.base === "string" ? opts.base : "HEAD~1",
      targetRef: typeof opts.target === "string" ? opts.target : "HEAD",
      includeWorkingTree: Boolean(opts["working-tree"]),
      execLogPath: typeof opts["exec-log"] === "string" ? opts["exec-log"] : undefined,
      outDir: opts["out-dir"],
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exit(0);
  }

  if (command === "provenance") {
    if (typeof opts.file !== "string") {
      process.stderr.write("Error: provenance requires --file <ledger.md>\n");
      process.exit(2);
    }
    const receipt = verifyProvenanceLedger({
      filePath: opts.file,
      sinceDate: typeof opts.since === "string" ? opts.since : undefined,
      outPath: typeof opts.out === "string" ? opts.out : undefined,
    });
    const format = typeof opts.format === "string" ? opts.format : "json";
    process.stdout.write(
      format === "text" ? `${formatReceiptText(receipt)}\n` : `${JSON.stringify(receipt, null, 2)}\n`
    );
    process.exitCode = receipt.exit_code;
    return;
  }

  process.stderr.write(`Unknown command: ${command}\nRun 'agent-ratchet --help' for usage.\n`);
  process.exit(2);
}

try {
  main();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`[agent-ratchet] fatal: ${message}\n`);
  process.exit(2);
}
