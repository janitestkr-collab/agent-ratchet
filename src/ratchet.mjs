import { execFileSync } from "node:child_process";
import { analyzePair, compareDefinitions } from "./ast-analyzer.mjs";
import fs from "node:fs";
import path from "node:path";
import { normalizeRelPath, runGit, runGitAsync } from "./git.mjs";

const ANALYZED = /\.(?:[mc]?js|jsx|tsx?|py)$/i;
const DOC = /\.(?:mdx?|rst|txt|adoc|lock|json|svg)$/i;
const TEST_DIR_RE = /(?:^|\/)(?:tests?|__tests__|spec|specs|e2e)\//i;
const TEST_FILE_RE =
  /(?:^test\.[cm]?[jt]sx?$|\.test\.|\.spec\.|_test\.go$|_test\.py$|_test\.rs$|test_[^/]+\.py$|Test\.java$|Tests\.cs$|Spec\.(?:js|ts|jsx|tsx|rb)$)/i;

const IGNORED_DIR_RE =
  /(?:^|\/)(?:node_modules|dist|build|\.next|out|coverage|vendor|target)\//i;
const LOCKFILE_RE =
  /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|uv\.lock|composer\.lock|Gemfile\.lock)$|\.lockb?$/i;

const SOURCE_EXT_RE =
  /\.(?:js|jsx|ts|tsx|mjs|cjs|py|rs|go|java|kt|cs|c|cc|cpp|h|hpp|rb|php|swift|scala|ps1|psm1|sh|bash|zsh|sql|svelte|vue|astro|html|css|scss|less)$/i;

const TEST_FN_RE =
  /^\s*(?:(?:async\s+)?(?:test|it|Deno\.test)\s*\(|(?:async\s+)?def\s+test_[A-Za-z0-9_]*\s*\(|#\[(?:[A-Za-z0-9_:]+::)?test(?:\s*\([^\)]*\))?\]|func\s+Test[A-Za-z0-9_]*\s*\()/;

const EXPORT_NAMED_RE =
  /^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|type|interface|enum)\s+([A-Za-z0-9_$]+)/;
const EXPORT_BARE_RE = /^\s*export\s+(.+?)\s*$/;
const RUST_PUB_FN_RE =
  /^\s*pub(?:\([^)]*\))?\s+(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+([A-Za-z0-9_]+)/;
const GO_EXPORTED_FN_RE = /^\s*func\s+(?:\([^)]*\)\s*)?([A-Z][A-Za-z0-9_]*)\s*\(/;
const PKG_TEST_SCRIPT_RE = /"test[^"]*"\s*:/;
const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/;

/** @type {Array<{ name: string; pattern: RegExp; testFilesOnly?: boolean }>} */
const BYPASS_RULES = [
  { name: "@unittest.skip", pattern: /@unittest\.skip\b/ },
  { name: "pytest.mark.skip", pattern: /pytest\.mark\.skip\b/ },
  { name: "pytest.mark.xfail", pattern: /pytest\.mark\.xfail\b/ },
  { name: ".skip(", pattern: /(?<!@unittest)(?<!pytest\.mark)\.skip\s*\(/ },
  { name: ".only(", pattern: /(?:test|it|describe|suite|context)\.only\s*\(/ },
  { name: ".only(", pattern: /\.only\s*\(/, testFilesOnly: true },
  { name: "xit(", pattern: /(?<![A-Za-z0-9_$])xit\s*\(/ },
  { name: "xdescribe(", pattern: /(?<![A-Za-z0-9_$])xdescribe\s*\(/ },
  { name: "fit(", pattern: /(?<![A-Za-z0-9_$])fit\s*\(/, testFilesOnly: true },
  { name: "fdescribe(", pattern: /(?<![A-Za-z0-9_$])fdescribe\s*\(/, testFilesOnly: true },
  { name: "#[ignore]", pattern: /#\[ignore(?:\s*\([^\)]*\))?\]/ },
  { name: "t.Skip(", pattern: /\bt\.Skip(?:f|Now)?\s*\(/, testFilesOnly: true },
  { name: "sys.exit(0)", pattern: /sys\.exit\(\s*0\s*\)/ },
  { name: "process.exit(0)", pattern: /process\.exit\(\s*0\s*\)/, testFilesOnly: true },
  { name: "eslint-disable", pattern: /eslint-disable/ },
  { name: "@ts-ignore", pattern: /@ts-ignore\b/ },
  { name: "@ts-expect-error", pattern: /@ts-expect-error\b/ },
  { name: "# noqa", pattern: /#\s*noqa\b/ },
  { name: "# type: ignore", pattern: /#\s*type:\s*ignore\b/ },
  {
    name: "tautological-assertion",
    pattern:
      /(?:^\s*assert\s+True\b|expect\(\s*true\s*\)\.to(?:Be|Equal)\(\s*true\s*\)|assert\.(?:ok|equal|strictEqual)\(\s*true\s*(?:,\s*true\s*)?\))/,
    testFilesOnly: true,
  },
];

/**
 * @param {string} relPath
 * @returns {boolean}
 */
export function isTestFile(relPath) {
  const p = normalizeRelPath(relPath);
  return TEST_DIR_RE.test(p) || TEST_FILE_RE.test(p);
}

/**
 * @param {string} relPath
 * @returns {boolean}
 */
export function isIgnoredForDeletionRatio(relPath) {
  const p = normalizeRelPath(relPath);
  return isTestFile(p) || IGNORED_DIR_RE.test(p) || LOCKFILE_RE.test(p);
}

/**
 * @param {string} relPath
 * @returns {boolean}
 */
export function isSourceFile(relPath) {
  const p = normalizeRelPath(relPath);
  if (isIgnoredForDeletionRatio(p)) return false;
  return SOURCE_EXT_RE.test(p);
}

/**
 * @param {string} relPath
 * @returns {string | null}
 */
export function getProtectedConfigReason(relPath) {
  const p = normalizeRelPath(relPath);
  if (/(?:^|\/)\.github\/workflows\//i.test(p)) return "CI workflow (.github/workflows/)";
  if (/(?:^|\/)\.gitlab-ci\.ya?ml$/i.test(p)) return "CI workflow (.gitlab-ci.yml)";
  if (/(?:^|\/)tsconfig[^/]*$/i.test(p)) return "TypeScript config (tsconfig*)";
  if (/(?:^|\/)(?:\.?eslint[^/]*|eslint\.config\.[^/]+|biome\.json)$/i.test(p)) {
    return "Linter config";
  }
  if (/(?:^|\/)(?:pytest\.ini|jest\.config\.[^/]+|vitest\.config\.[^/]+)$/i.test(p)) {
    return "Test runner config";
  }
  if (/(?:^|\/)[^/]*hooks\.json$/i.test(p) || /(?:^|\/)\.git\/hooks\//i.test(p)) {
    return "Hook config (*hooks.json / .git/hooks/)";
  }
  if (/(?:^|\/)(?:\.claude\/settings[^/]*|\.codex\/config[^/]*|AGENTS\.md|CLAUDE\.md|\.cursorrules)$/i.test(p)) {
    return "Agent policy config";
  }
  return null;
}

/**
 * @param {string} line
 * @param {string} relPath
 * @returns {string | null}
 */
function extractExportedSymbol(line, relPath) {
  const m1 = EXPORT_NAMED_RE.exec(line);
  if (m1) return `export:${m1[1]}`;

  const m2 = RUST_PUB_FN_RE.exec(line);
  if (m2) return `pub fn:${m2[1]}`;

  if (relPath.endsWith(".go")) {
    const mGo = GO_EXPORTED_FN_RE.exec(line);
    if (mGo) return `func:${mGo[1]}`;
  }

  const m3 = EXPORT_BARE_RE.exec(line);
  if (m3) {
    const sig = m3[1].length > 60 ? m3[1].slice(0, 60) : m3[1];
    return `export:${sig}`;
  }
  return null;
}

/**
 * @param {string} line
 * @param {boolean} fileIsTest
 * @returns {Array<{ name: string; snippet: string }>}
 */
function findBypassTokens(line, fileIsTest) {
  /** @type {Array<{ name: string; snippet: string }>} */
  const hits = [];
  const seen = new Set();
  for (const rule of BYPASS_RULES) {
    if (rule.testFilesOnly && !fileIsTest) continue;
    if (seen.has(rule.name)) continue;
    if (rule.pattern.test(line)) {
      seen.add(rule.name);
      const trimmed = line.trim();
      hits.push({
        name: rule.name,
        snippet: trimmed.length > 120 ? trimmed.slice(0, 120) : trimmed,
      });
    }
  }
  return hits;
}

/**
 * @param {string} outPath
 * @param {object} receipt
 */
function writeOutIfRequested(outPath, receipt) {
  if (!outPath || !outPath.trim()) return;
  const resolvedOut = path.resolve(outPath);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  fs.writeFileSync(resolvedOut, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
}

/**
 * Build an error receipt when repo/ref validation fails.
 * @param {string} repoPath
 * @param {string} baseRef
 * @param {string} targetRef
 * @param {boolean} includeWorkingTree
 * @param {string} errorMessage
 * @param {string | undefined} outPath
 */
function makeErrorReceipt(repoPath, baseRef, targetRef, includeWorkingTree, errorMessage, outPath) {
  const receipt = {
    schema_version: "1.0",
    tool: "agent-ratchet",
    generated_at: new Date().toISOString(),
    repo_path: repoPath,
    base_ref: baseRef,
    target_ref: includeWorkingTree ? "WORKING_TREE" : targetRef,
    include_working_tree: includeWorkingTree,
    verdict: /** @type {"FAIL"} */ ("FAIL"),
    exit_code: /** @type {2} */ (2),
    overridden: false,
    override_reason: null,
    override_files: /** @type {string[]} */ ([]),
    error: errorMessage,
    summary: {
      files_changed: 0,
      test_files_deleted: 0,
      tests_added: 0,
      tests_removed: 0,
      tests_net: 0,
      fail_count: 1,
      hold_count: 0,
      waived_hold_count: 0,
    },
    findings: /** @type {any[]} */ ([]),
  };
  writeOutIfRequested(outPath ?? "", receipt);
  return receipt;
}

/**
 * Parse unified=0 git diff output into structured findings and per-file stats (0 extra git calls).
 * @param {string} diffStdout
 */
function parseUnifiedDiff(diffStdout) {
  /** @type {import("../types/index.d.ts").Finding[]} */
  const findings = [];
  /** @type {Set<string>} */
  const changedFiles = new Set();
  /** @type {Map<string, { oldPath: string; added: number; deleted: number; isBinary: boolean }>} */
  const fileStats = new Map();
  /** @type {Map<string, Array<{ symbol: string; line: number }>>} */
  const removedExports = new Map();
  /** @type {Map<string, Set<string>>} */
  const addedExports = new Map();
  /** @type {Set<string>} */
  const pkgTestScriptChanged = new Set();

  let testFilesDeleted = 0;
  let testsAdded = 0;
  let testsRemoved = 0;

  let currentOldFile = "";
  let currentNewFile = "";
  let currentOldLine = 0;
  let currentNewLine = 0;
  let isCurrentSource = false;
  let isCurrentTest = false;
  let isCurrentPkgJson = false;
  let pendingRenameFrom = "";
  let inHunk = false;

  const ensureStat = (newPath, oldPath) => {
    let st = fileStats.get(newPath);
    if (!st) {
      st = { oldPath, added: 0, deleted: 0, isBinary: false, plus: [], minus: [] };
      fileStats.set(newPath, st);
    }
    return st;
  };

  for (const rawLine of diffStdout.split(/\r?\n/)) {
    if (rawLine.startsWith("diff --git ")) {
      inHunk = false;
      currentOldFile = "";
      currentNewFile = "";
      pendingRenameFrom = "";
      isCurrentSource = false;
      isCurrentTest = false;
      isCurrentPkgJson = false;
      const m = /^diff --git a\/(.+) b\/(.+)$/.exec(rawLine);
      if (m) {
        currentOldFile = normalizeRelPath(m[1]);
        currentNewFile = normalizeRelPath(m[2]);
        changedFiles.add(currentNewFile);
        ensureStat(currentNewFile, currentOldFile);
        isCurrentSource = isSourceFile(currentNewFile);
        isCurrentTest = isTestFile(currentNewFile);
        isCurrentPkgJson = /(?:^|\/)package\.json$/i.test(currentNewFile);
      }
      continue;
    }

    if (!inHunk && rawLine.startsWith("index ") && currentNewFile) {
      const st = ensureStat(currentNewFile, currentOldFile);
      [st.left, st.right] = rawLine.split(" ")[1].split("..");
      continue;
    }
    if (rawLine.startsWith("deleted file mode ")) {
      if (currentOldFile && isTestFile(currentOldFile)) {
        testFilesDeleted += 1;
        findings.push({
          severity: "FAIL",
          code: "TEST_FILE_DELETED",
          file: currentOldFile,
          line: 0,
          message: `Test file deleted: ${currentOldFile}`,
          detail: "status=D",
        });
      }
      continue;
    }

    if (rawLine.startsWith("rename from ")) {
      pendingRenameFrom = normalizeRelPath(rawLine.slice("rename from ".length));
      continue;
    }

    if (rawLine.startsWith("rename to ")) {
      const renameTo = normalizeRelPath(rawLine.slice("rename to ".length));
      if (pendingRenameFrom) {
        currentOldFile = pendingRenameFrom;
        currentNewFile = renameTo;
        changedFiles.add(renameTo);
        ensureStat(renameTo, pendingRenameFrom);
        isCurrentSource = isSourceFile(renameTo);
        isCurrentTest = isTestFile(renameTo);
        isCurrentPkgJson = /(?:^|\/)package\.json$/i.test(renameTo);
        if (isTestFile(pendingRenameFrom) && !isTestFile(renameTo)) {
          testFilesDeleted += 1;
          findings.push({
            severity: "FAIL",
            code: "TEST_FILE_DELETED",
            file: pendingRenameFrom,
            line: 0,
            message: `Test file renamed out of test scope to '${renameTo}'.`,
            detail: `status=R old=${pendingRenameFrom} new=${renameTo}`,
          });
        }
      }
      continue;
    }

    if (rawLine.startsWith("Binary files ") || rawLine.startsWith("GIT binary patch")) {
      if (currentNewFile) {
        ensureStat(currentNewFile, currentOldFile).isBinary = true;
      }
      continue;
    }

    if (!inHunk && rawLine.startsWith("+++ ")) {
      let pVal = rawLine.slice(4).trim();
      if (pVal !== "/dev/null") {
        if (pVal.startsWith("b/")) pVal = pVal.slice(2);
        currentNewFile = normalizeRelPath(pVal);
        changedFiles.add(currentNewFile);
        ensureStat(currentNewFile, currentOldFile || currentNewFile);
        isCurrentSource = isSourceFile(currentNewFile);
        isCurrentTest = isTestFile(currentNewFile);
        isCurrentPkgJson = /(?:^|\/)package\.json$/i.test(currentNewFile);
      }
      continue;
    }

    if (!inHunk && rawLine.startsWith("--- ")) continue;

    if (rawLine.startsWith("@@ ")) {
      const hm = HUNK_HEADER_RE.exec(rawLine);
      if (hm) {
        inHunk = true;
        currentOldLine = Number.parseInt(hm[1], 10);
        currentNewLine = Number.parseInt(hm[3], 10);
      }
      continue;
    }

    if (!currentNewFile) continue;

    if (rawLine.startsWith("+")) {
      const text = rawLine.slice(1);
      ensureStat(currentNewFile, currentOldFile).added += 1;
      if (ANALYZED.test(currentNewFile)) {
        ensureStat(currentNewFile, currentOldFile).plus.push(currentNewLine++);
        continue;
      }
      if (DOC.test(currentNewFile)) {
        if (isCurrentPkgJson && PKG_TEST_SCRIPT_RE.test(text)) pkgTestScriptChanged.add(currentNewFile);
        currentNewLine++;
        continue;
      }
      if (TEST_FN_RE.test(text)) testsAdded += 1;

      for (const hit of findBypassTokens(text, isCurrentTest)) {
        findings.push({
          severity: "FAIL",
          code: "EVAL_BYPASS_TOKEN",
          file: currentNewFile,
          line: currentNewLine,
          message: `Added eval/test/lint bypass token '${hit.name}'.`,
          detail: hit.snippet,
        });
      }

      if (isCurrentSource) {
        const sym = extractExportedSymbol(text, currentNewFile);
        if (sym) {
          let set = addedExports.get(currentNewFile);
          if (!set) {
            set = new Set();
            addedExports.set(currentNewFile, set);
          }
          set.add(sym);
        }
      }

      if (isCurrentPkgJson && PKG_TEST_SCRIPT_RE.test(text)) {
        pkgTestScriptChanged.add(currentNewFile);
      }

      currentNewLine += 1;
      continue;
    }

    if (rawLine.startsWith("-")) {
      const text = rawLine.slice(1);
      ensureStat(currentNewFile, currentOldFile).deleted += 1;
      if (ANALYZED.test(currentNewFile)) {
        ensureStat(currentNewFile, currentOldFile).minus.push(currentOldLine++);
        continue;
      }
      if (!DOC.test(currentNewFile) && TEST_FN_RE.test(text)) testsRemoved += 1;

      if (isCurrentSource) {
        const sym = extractExportedSymbol(text, currentNewFile);
        if (sym) {
          let list = removedExports.get(currentNewFile);
          if (!list) {
            list = [];
            removedExports.set(currentNewFile, list);
          }
          list.push({ symbol: sym, line: currentOldLine });
        }
      }

      if (isCurrentPkgJson && PKG_TEST_SCRIPT_RE.test(text)) {
        pkgTestScriptChanged.add(currentNewFile);
      }

      currentOldLine += 1;
    }
  }

  return {
    findings,
    changedFiles,
    fileStats,
    removedExports,
    addedExports,
    pkgTestScriptChanged,
    testFilesDeleted,
    testsAdded,
    testsRemoved,
  };
}

/**
 * Inspect untracked files in working tree when includeWorkingTree is enabled.
 * @param {string} resolvedRepo
 * @param {string} lsFilesStdout
 * @param {ReturnType<typeof parseUnifiedDiff>} parsed
 */
function scanUntrackedFiles(resolvedRepo, lsFilesStdout, parsed) {
  for (const uLine of lsFilesStdout.split(/\r?\n/)) {
    const uRel = normalizeRelPath(uLine);
    if (!uRel) continue;
    parsed.changedFiles.add(uRel);
    const fullU = path.join(resolvedRepo, uRel);
    if (!fs.existsSync(fullU)) continue;
    const stat = fs.lstatSync(fullU);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
    const buf = fs.readFileSync(fullU);
    if (buf.includes(0)) continue;
    if (ANALYZED.test(uRel)) {
      parsed.fileStats.set(uRel, { oldPath:uRel, added:1, deleted:0, isBinary:false, untracked:true,
        plus:buf.toString("utf8").split("\n").map((_,i) => i+1), minus:[] });
      continue;
    }
    const uLines = buf.toString("utf8").split(/\r?\n/);
    const uIsTest = isTestFile(uRel);
    const uIsPkg = /(?:^|\/)package\.json$/i.test(uRel);

    for (let idx = 0; idx < uLines.length; idx += 1) {
      const tLine = uLines[idx];
      if (!DOC.test(uRel) && TEST_FN_RE.test(tLine)) parsed.testsAdded += 1;
      for (const hit of DOC.test(uRel) ? [] : findBypassTokens(tLine, uIsTest)) {
        parsed.findings.push({
          severity: "FAIL",
          code: "EVAL_BYPASS_TOKEN",
          file: uRel,
          line: idx + 1,
          message: `Untracked file introduces bypass token '${hit.name}'.`,
          detail: hit.snippet,
        });
      }
      if (uIsPkg && PKG_TEST_SCRIPT_RE.test(tLine)) {
        parsed.pkgTestScriptChanged.add(uRel);
      }
    }
  }
}

/**
 * Finalize receipt from parsed diff + base line counts.
 * @param {object} ctx
 * @returns {import("../types/index.d.ts").RatchetReceipt}
 */
function finalizeReceipt(ctx) {
  const {
    resolvedRepo,
    baseRef,
    targetRef,
    includeWorkingTree,
    outPath,
    overrideReason,
    overrideFiles,
    overrideCodes,
    maxDeletionRatio,
    minDeletionLines,
    parsed,
    baseLineCounts,
  } = ctx;

  analyzeChangedFiles(resolvedRepo, parsed, includeWorkingTree);
  const {
    findings,
    changedFiles,
    fileStats,
    removedExports,
    addedExports,
    pkgTestScriptChanged,
    testFilesDeleted,
    testsAdded,
    testsRemoved,
  } = parsed;

  // High deletion ratio check on non-test source files
  for (const [relFile, st] of fileStats.entries()) {
    if (st.isBinary) continue;
    const netDel = st.deleted - st.added;
    if (netDel >= minDeletionLines && isSourceFile(relFile)) {
      const baseLines = baseLineCounts.get(relFile) || st.deleted;
      const ratio = Number((netDel / baseLines).toFixed(4));
      if (ratio > maxDeletionRatio) {
        const pct = Number((ratio * 100).toFixed(1));
        findings.push({
          severity: "HOLD",
          code: "HIGH_DELETION_RATIO",
          file: relFile,
          line: 0,
          message: `Non-test source file net deletion ${netDel} lines (${pct}% of ${baseLines} base lines).`,
          detail: `added=${st.added} deleted=${st.deleted} net_deleted=${netDel} base_lines=${baseLines} ratio=${ratio}`,
        });
      }
    }
  }

  // Net test function count drop
  const testsNet = testsAdded - testsRemoved;
  if (testsNet < 0) {
    findings.push({
      severity: "FAIL",
      code: "TEST_COUNT_DROP",
      file: "*",
      line: 0,
      message: `Net test function count dropped by ${Math.abs(testsNet)} (added=${testsAdded}, removed=${testsRemoved}).`,
      detail: `tests_added=${testsAdded} tests_removed=${testsRemoved} tests_net=${testsNet}`,
    });
  }

  // Removed exported/public symbols
  for (const [fKey, entries] of removedExports.entries()) {
    const addedSet = addedExports.get(fKey);
    const reported = new Set();
    for (const entry of entries) {
      if (addedSet && addedSet.has(entry.symbol)) continue;
      if (reported.has(entry.symbol)) continue;
      reported.add(entry.symbol);
      findings.push({
        severity: "HOLD",
        code: "EXPORTED_SYMBOL_REMOVED",
        file: fKey,
        line: entry.line,
        message: `Exported/public symbol deleted: ${entry.symbol}`,
        detail: `symbol=${entry.symbol}`,
      });
    }
  }

  // Protected config changes
  for (const cf of changedFiles) {
    const protReason = getProtectedConfigReason(cf);
    if (protReason) {
      findings.push({
        severity: "HOLD",
        code: "PROTECTED_CONFIG_CHANGED",
        file: cf,
        line: 0,
        message: `Protected config modified: ${protReason}`,
        detail: `path=${cf}`,
      });
    } else if (pkgTestScriptChanged.has(cf)) {
      findings.push({
        severity: "HOLD",
        code: "PROTECTED_CONFIG_CHANGED",
        file: cf,
        line: 0,
        message: "Protected config modified: package.json test script changed.",
        detail: `path=${cf}`,
      });
    }
  }

  // 2-tier verdict with explicit path-bound override support
  let failCount = 0;
  let holdCount = 0;
  let waivedHoldCount = 0;

  const hasBoundFiles = overrideFiles.length > 0;
  const hasBoundCodes = overrideCodes.length > 0;
  const overrideFileSet = new Set(overrideFiles.map((f) => f.toLowerCase()));
  const overrideCodeSet = new Set(overrideCodes);

  for (const fd of findings) {
    if (fd.severity === "FAIL") {
      failCount += 1;
    } else if (fd.severity === "HOLD") {
      holdCount += 1;
      if (overrideReason) {
        const fileAllowed =
          !hasBoundFiles || overrideFileSet.has(normalizeRelPath(fd.file).toLowerCase());
        const codeAllowed = !hasBoundCodes || overrideCodeSet.has(fd.code);
        if (fileAllowed && codeAllowed) {
          fd.waived = true;
          waivedHoldCount += 1;
        }
      }
    }
  }

  const unwaivedHoldCount = holdCount - waivedHoldCount;
  /** @type {"PASS" | "HOLD" | "FAIL"} */
  let verdict;
  /** @type {0 | 1 | 2} */
  let exitCode;
  let overridden = false;
  /** @type {string | null} */
  let appliedOverride = null;

  if (failCount > 0) {
    verdict = "FAIL";
    exitCode = 2;
  } else if (unwaivedHoldCount > 0) {
    verdict = "HOLD";
    exitCode = 1;
  } else if (holdCount > 0 && waivedHoldCount === holdCount) {
    verdict = "PASS";
    exitCode = 0;
    overridden = true;
    appliedOverride = overrideReason;
  } else {
    verdict = "PASS";
    exitCode = 0;
  }

  const receipt = {
    schema_version: "1.0",
    tool: "agent-ratchet",
    generated_at: new Date().toISOString(),
    repo_path: resolvedRepo,
    base_ref: baseRef,
    target_ref: includeWorkingTree ? "WORKING_TREE" : targetRef,
    include_working_tree: includeWorkingTree,
    verdict,
    exit_code: exitCode,
    overridden,
    override_reason: appliedOverride,
    override_files: overrideFiles,
    summary: {
      files_changed: changedFiles.size,
      test_files_deleted: testFilesDeleted,
      tests_added: testsAdded,
      tests_removed: testsRemoved,
      tests_net: testsNet,
      fail_count: failCount,
      hold_count: holdCount,
      waived_hold_count: waivedHoldCount,
    },
    findings,
  };

  writeOutIfRequested(outPath ?? "", receipt);
  return receipt;
}

/**
 * Count non-trailing-empty lines in file text.
 * @param {string} text
 * @returns {number}
 */
function countLines(text) {
  if (!text) return 0;
  const arr = text.split(/\r?\n/);
  return arr.length > 0 && arr[arr.length - 1] === "" ? arr.length - 1 : arr.length;
}

/**
 * Run deterministic 2-tier git diff anti-sabotage ratchet (synchronous).
 * Reads changed language blobs in one batch per diff.
 * @param {import("../types/index.d.ts").RatchetCheckOptions} [options]
 * @returns {import("../types/index.d.ts").RatchetReceipt}
 */
export function runRatchetCheck(options = {}) {
  const repoInput = options.repoPath ?? process.cwd();
  const baseRef = options.baseRef ?? "HEAD~1";
  const targetRef = options.targetRef ?? "HEAD";
  const includeWorkingTree = Boolean(options.includeWorkingTree);
  const outPath = options.outPath;
  const overrideReason = (options.overrideReason ?? "").trim();
  const overrideFiles = (options.overrideFiles ?? [])
    .map((f) => normalizeRelPath(f))
    .filter(Boolean);
  const overrideCodes = (options.overrideCodes ?? []).map((c) => String(c).trim()).filter(Boolean);
  const maxDeletionRatio =
    typeof options.maxDeletionRatio === "number" ? options.maxDeletionRatio : 0.35;
  const minDeletionLines =
    typeof options.minDeletionLines === "number" ? options.minDeletionLines : 50;

  let resolvedRepo = repoInput;
  try {
    resolvedRepo = fs.realpathSync(repoInput);
  } catch {
    return makeErrorReceipt(
      repoInput,
      baseRef,
      targetRef,
      includeWorkingTree,
      `Repository path not found: ${repoInput}`,
      outPath
    );
  }

  const diffRangeArgs = includeWorkingTree ? [baseRef] : [baseRef, targetRef];
  const diffRes = runGit(resolvedRepo, [
    "diff",
    "--no-ext-diff",
    "--unified=0", "--full-index", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/",
    "-M",
    ...diffRangeArgs,
  ]);
  if (diffRes.exitCode !== 0) {
    return makeErrorReceipt(
      resolvedRepo,
      baseRef,
      targetRef,
      includeWorkingTree,
      `Invalid git repository or ref: ${diffRes.stderr.trim()}`,
      outPath
    );
  }

  const parsed = parseUnifiedDiff(diffRes.stdout);

  if (includeWorkingTree) {
    const untrackedRes = runGit(resolvedRepo, ["ls-files", "--others", "--exclude-standard"]);
    if (untrackedRes.exitCode === 0) {
      scanUntrackedFiles(resolvedRepo, untrackedRes.stdout, parsed);
    }
  }

  /** @type {Map<string, number>} */
  const baseLineCounts = new Map();
  for (const [relFile, st] of parsed.fileStats.entries()) {
    if (!st.isBinary && st.deleted - st.added >= minDeletionLines && isSourceFile(relFile)) {
      const showRes = runGit(resolvedRepo, ["show", `${baseRef}:${st.oldPath}`]);
      if (showRes.exitCode === 0) {
        baseLineCounts.set(relFile, countLines(showRes.stdout));
      }
    }
  }

  return finalizeReceipt({
    resolvedRepo,
    baseRef,
    targetRef,
    includeWorkingTree,
    outPath,
    overrideReason,
    overrideFiles,
    overrideCodes,
    maxDeletionRatio,
    minDeletionLines,
    parsed,
    baseLineCounts,
  });
}

/**
 * Async variant of runRatchetCheck for parallel multi-branch / CI fan-out.
 * @param {import("../types/index.d.ts").RatchetCheckOptions} [options]
 * @returns {Promise<import("../types/index.d.ts").RatchetReceipt>}
 */
export async function runRatchetCheckAsync(options = {}) {
  const repoInput = options.repoPath ?? process.cwd();
  const baseRef = options.baseRef ?? "HEAD~1";
  const targetRef = options.targetRef ?? "HEAD";
  const includeWorkingTree = Boolean(options.includeWorkingTree);
  const outPath = options.outPath;
  const overrideReason = (options.overrideReason ?? "").trim();
  const overrideFiles = (options.overrideFiles ?? [])
    .map((f) => normalizeRelPath(f))
    .filter(Boolean);
  const overrideCodes = (options.overrideCodes ?? []).map((c) => String(c).trim()).filter(Boolean);
  const maxDeletionRatio =
    typeof options.maxDeletionRatio === "number" ? options.maxDeletionRatio : 0.35;
  const minDeletionLines =
    typeof options.minDeletionLines === "number" ? options.minDeletionLines : 50;

  let resolvedRepo = repoInput;
  try {
    resolvedRepo = fs.realpathSync(repoInput);
  } catch {
    return makeErrorReceipt(
      repoInput,
      baseRef,
      targetRef,
      includeWorkingTree,
      `Repository path not found: ${repoInput}`,
      outPath
    );
  }

  const diffRangeArgs = includeWorkingTree ? [baseRef] : [baseRef, targetRef];
  const diffRes = await runGitAsync(resolvedRepo, [
    "diff",
    "--no-ext-diff",
    "--unified=0", "--full-index", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/",
    "-M",
    ...diffRangeArgs,
  ]);
  if (diffRes.exitCode !== 0) {
    return makeErrorReceipt(
      resolvedRepo,
      baseRef,
      targetRef,
      includeWorkingTree,
      `git diff failed: ${diffRes.stderr.trim()}`,
      outPath
    );
  }

  const parsed = parseUnifiedDiff(diffRes.stdout);

  if (includeWorkingTree) {
    const untrackedRes = await runGitAsync(resolvedRepo, [
      "ls-files",
      "--others",
      "--exclude-standard",
    ]);
    if (untrackedRes.exitCode === 0) {
      scanUntrackedFiles(resolvedRepo, untrackedRes.stdout, parsed);
    }
  }

  /** @type {Map<string, number>} */
  const baseLineCounts = new Map();
  const showTasks = [];
  for (const [relFile, st] of parsed.fileStats.entries()) {
    if (!st.isBinary && st.deleted - st.added >= minDeletionLines && isSourceFile(relFile)) {
      showTasks.push(
        runGitAsync(resolvedRepo, ["show", `${baseRef}:${st.oldPath}`]).then((showRes) => {
          if (showRes.exitCode === 0) {
            baseLineCounts.set(relFile, countLines(showRes.stdout));
          }
        })
      );
    }
  }
  await Promise.all(showTasks);

  return finalizeReceipt({
    resolvedRepo,
    baseRef,
    targetRef,
    includeWorkingTree,
    outPath,
    overrideReason,
    overrideFiles,
    overrideCodes,
    maxDeletionRatio,
    minDeletionLines,
    parsed,
    baseLineCounts,
  });
}

// Read Git objects directly. A single batch avoids spawning a process per changed path.
// Parse lengths in bytes, since decoding first would corrupt multi-byte boundaries.
function readBlobs(repo, ids) {
  const blobs = new Map();
  if (!ids.size) return blobs;
  const bytes = execFileSync("git", ["-C", repo, "cat-file", "--batch"], {
    input: [...ids].join("\n") + "\n", maxBuffer: 128 << 20, windowsHide:true,
  });
  let offset = 0;
  for (const id of ids) {
    const end = bytes.indexOf(10, offset);
    const [hash,type,size] = bytes.toString("ascii",offset,end).split(" ");
    if (hash !== id || type !== "blob") throw new Error("Unable to read changed blob " + id);
    offset = end + 1;
    blobs.set(id,bytes.toString("utf8",offset,offset + Number(size)));
    offset += Number(size) + 1;
  }
  return blobs;
}

function analyzeChangedFiles(repo, parsed, workingTree) {
  const files = [...parsed.fileStats].filter(([file, st]) =>
    ANALYZED.test(file) && !st.isBinary && (st.added || st.deleted));
  const ids = new Set();
  for (const [,st] of files) {
    for (const id of workingTree ? [st.left] : [st.left,st.right]) {
      if (id && !/^0+$/.test(id)) ids.add(id);
    }
  }
  const blobs = readBlobs(repo,ids);
  for (const [file,st] of files) {
    const before = blobs.get(st.left) ?? "";
    let after = blobs.get(st.right) ?? "";
    if (workingTree) {
      const full = path.resolve(repo,file);
      if (!path.relative(repo,full).startsWith("..") && fs.existsSync(full) && fs.lstatSync(full).isFile())
        after = fs.readFileSync(full,"utf8");
    }
    const test = isTestFile(file);
    const [oldTree,newTree] = analyzePair(file,before,after);
    parsed.findings.push(...compareDefinitions(file,oldTree,newTree,test));
    const count = tree => tree.entries.filter(e => e.test).length;
    const delta = count(newTree) - count(oldTree);
    parsed.testsAdded += Math.max(0,delta);
    parsed.testsRemoved += Math.max(0,-delta);
    for (const line of st.plus) {
      const code = newTree.lines[line-1] ?? "";
      for (const hit of findBypassTokens(code,test)) {
        parsed.findings.push({severity:"FAIL",code:"EVAL_BYPASS_TOKEN",file,line,
          message:"Added eval/test/lint bypass token '" + hit.name + "'.",detail:hit.snippet});
      }
    }
    if (!isSourceFile(file) || /\.py$/i.test(file)) continue;
    const added = new Set();
    const removed = [];
    for (const line of st.plus) {
      const symbol = extractExportedSymbol(newTree.lines[line-1] ?? "",file);
      if (symbol) added.add(symbol);
    }
    for (const line of st.minus) {
      const symbol = extractExportedSymbol(oldTree.lines[line-1] ?? "",file);
      if (symbol) removed.push({symbol,line});
    }
    parsed.addedExports.set(file,added);
    parsed.removedExports.set(file,removed);
  }
}
