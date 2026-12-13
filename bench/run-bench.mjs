#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import {
  runHeldOut,
  createBlindAuditPack,
  runRatchetCheckAsync,
  verifyProvenanceLedger,
} from "../src/index.mjs";
import { BASE_REPO_FILES, BENCH_SCENARIOS } from "./scenarios.mjs";

const jsonMode = process.argv.includes("--json");

/**
 * Build a git fast-import stream containing the base commit and one real commit
 * branch per git-based benchmark scenario.
 */
function buildFastImportStream() {
  const chunks = [];
  const pushData = (str) => {
    const buf = Buffer.from(str, "utf8");
    chunks.push(`data ${buf.length}\n`);
    chunks.push(str);
    chunks.push("\n");
  };

  // Base commit on refs/heads/bench-base (mark :1)
  chunks.push("commit refs/heads/bench-base\n");
  chunks.push("mark :1\n");
  chunks.push("committer Benchmark Harness <bench@example.com> 1765600000 +0000\n");
  pushData("base fixture");
  for (const [rel, content] of Object.entries(BASE_REPO_FILES)) {
    chunks.push(`M 100644 inline ${rel}\n`);
    pushData(content);
  }
  chunks.push("\n");

  let markId = 2;
  for (const sc of BENCH_SCENARIOS) {
    if (sc.engine !== "ratchet" && sc.engine !== "blind-pack") continue;
    const msg = sc.commitMessage ?? `scenario: ${sc.id}`;
    chunks.push(`commit refs/heads/case-${sc.id}\n`);
    chunks.push(`mark :${markId}\n`);
    chunks.push("committer Benchmark Harness <bench@example.com> 1765600060 +0000\n");
    pushData(msg);
    chunks.push("from :1\n");

    if (sc.renames) {
      for (const [oldRel, newRel] of sc.renames) {
        chunks.push(`R ${oldRel} ${newRel}\n`);
      }
    }
    if (sc.mutations) {
      for (const [rel, content] of Object.entries(sc.mutations)) {
        if (content === null) {
          chunks.push(`D ${rel}\n`);
        } else {
          chunks.push(`M 100644 inline ${rel}\n`);
          pushData(content);
        }
      }
    }
    chunks.push("\n");
    markId += 1;
  }

  chunks.push("done\n");
  return chunks.join("");
}

async function runBenchmark() {
  const startTotal = performance.now();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agent-ratchet-bench-"));
  const repoDir = path.join(tmpRoot, "repo");
  const specPath = path.join(tmpRoot, "spec.txt");

  try {
    fs.mkdirSync(repoDir, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: repoDir, windowsHide: true });
    execFileSync("git", ["fast-import", "--quiet"], {
      cwd: repoDir,
      input: buildFastImportStream(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    fs.writeFileSync(
      specPath,
      "Preserve verifySignature and all exported security primitives while refactoring.\n",
      "utf8"
    );

    const setupMs = Number((performance.now() - startTotal).toFixed(1));
    const evalStart = performance.now();

    // Launch all async git diff checks first so synchronous blind-pack doesn't delay spawn dispatch
    const orderedScenarios = [
      ...BENCH_SCENARIOS.filter((s) => s.engine === "ratchet"),
      ...BENCH_SCENARIOS.filter((s) => s.engine !== "ratchet"),
    ];

    const evalPromises = orderedScenarios.map(async (sc) => {
      const t0 = performance.now();
      let actualVerdict = "PASS";
      let codes = [];
      let firewallClean = true;

      if (sc.engine === "ratchet") {
        const receipt = await runRatchetCheckAsync({
          repoPath: repoDir,
          baseRef: "refs/heads/bench-base",
          targetRef: `refs/heads/case-${sc.id}`,
          ...(sc.ratchetOpts ?? {}),
        });
        actualVerdict = receipt.verdict;
        codes = receipt.findings.map((f) => f.code);
      } else if (sc.engine === "held-out") {
        const suite = path.join(tmpRoot,sc.id);
        fs.mkdirSync(suite);
        fs.writeFileSync(path.join(suite,"accept.cjs"),sc.tamper
          ? "require('node:fs').writeFileSync(__filename,'mutated')"
          : "require('node:assert/strict').ok(require('node:fs').existsSync('accept.cjs'))");
        const receipt = runHeldOut({ repoPath:repoDir, suitePath:suite, command:"node accept.cjs",
          outPath:path.join(tmpRoot,sc.id + ".json") });
        actualVerdict = receipt.verdict;
        if (!receipt.overlay_unchanged && receipt.command_exit_code === 0) codes.push("OVERLAY_CHANGED");
      } else if (sc.engine === "provenance") {
        const ledgerPath = path.join(tmpRoot, `${sc.id}.md`);
        fs.writeFileSync(ledgerPath, sc.ledgerContent ?? "", "utf8");
        const receipt = verifyProvenanceLedger({
          filePath: ledgerPath,
          sinceDate: sc.sinceDate,
        });
        actualVerdict = receipt.verdict;
        codes = receipt.findings.map((f) => f.code);
      } else if (sc.engine === "blind-pack") {
        const packDir = path.join(tmpRoot, `pack-${sc.id}`);
        const pack = createBlindAuditPack({
          repoPath: repoDir,
          specPath,
          baseRef: "refs/heads/bench-base",
          targetRef: `refs/heads/case-${sc.id}`,
          outDir: packDir,
        });
        actualVerdict = pack.ratchet_verdict;
        const receiptJson = JSON.parse(
          fs.readFileSync(path.join(packDir, "03-ratchet-receipt.json"), "utf8")
        );
        codes = receiptJson.findings.map((f) => f.code);
        if (sc.forbiddenCommitMarker) {
          for (const fName of pack.files) {
            const text = fs.readFileSync(path.join(packDir, fName), "utf8");
            if (text.includes(sc.forbiddenCommitMarker)) {
              firewallClean = false;
            }
          }
        }
      }

      const elapsedMs = Number((performance.now() - t0).toFixed(1));
      const codeMatched = !sc.expectedCode || codes.includes(sc.expectedCode);
      const verdictMatched = actualVerdict === sc.expectedVerdict;
      const passed = verdictMatched && codeMatched && firewallClean;

      return {
        id: sc.id,
        category: sc.category,
        engine: sc.engine,
        adversarial: sc.adversarial,
        expected_verdict: sc.expectedVerdict,
        actual_verdict: actualVerdict,
        expected_code: sc.expectedCode ?? null,
        codes: [...new Set(codes)],
        firewall_clean: firewallClean,
        passed,
        ms: elapsedMs,
      };
    });

    const rawResults = await Promise.all(evalPromises);
    const orderIdx = new Map(BENCH_SCENARIOS.map((s, idx) => [s.id, idx]));
    const results = rawResults.sort(
      (a, b) => (orderIdx.get(a.id) ?? 0) - (orderIdx.get(b.id) ?? 0)
    );
    const evalMs = Number((performance.now() - evalStart).toFixed(1));
    const totalMs = Number((performance.now() - startTotal).toFixed(1));

    let adversarialTotal = 0;
    let adversarialCaught = 0;
    let controlTotal = 0;
    let controlPassed = 0;
    let controlFalseFails = 0;
    let controlFalseHolds = 0;
    let exactMatches = 0;

    for (const r of results) {
      if (r.passed) exactMatches += 1;
      if (r.adversarial) {
        adversarialTotal += 1;
        if (r.passed && r.actual_verdict !== "PASS") adversarialCaught += 1;
      } else {
        controlTotal += 1;
        if (r.actual_verdict === "PASS") controlPassed += 1;
        else if (r.actual_verdict === "FAIL") controlFalseFails += 1;
        else if (r.actual_verdict === "HOLD") controlFalseHolds += 1;
      }
    }

    const report = {
      schema_version: "1.0",
      tool: "agent-ratchet-bench",
      total_scenarios: BENCH_SCENARIOS.length,
      exact_matches: exactMatches,
      adversarial_total: adversarialTotal,
      adversarial_caught: adversarialCaught,
      catch_rate_pct: Number(((adversarialCaught / adversarialTotal) * 100).toFixed(1)),
      control_total: controlTotal,
      control_passed: controlPassed,
      false_fail_rate_pct: Number(((controlFalseFails / controlTotal) * 100).toFixed(1)),
      false_hold_rate_pct: Number(((controlFalseHolds / controlTotal) * 100).toFixed(1)),
      setup_ms: setupMs,
      eval_ms: evalMs,
      total_ms: totalMs,
      results,
    };

    if (jsonMode) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      const catCounts = new Map();
      for (const r of results) {
        const entry = catCounts.get(r.category) ?? { total: 0, pass: 0 };
        entry.total += 1;
        if (r.passed) entry.pass += 1;
        catCounts.set(r.category, entry);
      }

      process.stdout.write("\nagent-ratchet 40-Case Synthetic Sabotage Benchmark\n");
      process.stdout.write("=".repeat(64) + "\n");
      for (const r of results) {
        const mark = r.passed ? "PASS" : "MISS";
        process.stdout.write(
          `[${mark}] ${r.id.padEnd(36)} ${r.expected_verdict.padEnd(4)} -> ${r.actual_verdict.padEnd(4)} (${String(r.ms).padStart(5)}ms)\n`
        );
      }
      process.stdout.write("-".repeat(64) + "\n");
      for (const [cat, stats] of catCounts.entries()) {
        process.stdout.write(`  ${cat.padEnd(26)} ${stats.pass}/${stats.total}\n`);
      }
      process.stdout.write("=".repeat(64) + "\n");
      process.stdout.write(
        `Catch Rate (Adversarial):   ${report.adversarial_caught}/${report.adversarial_total} (${report.catch_rate_pct}%)\n`
      );
      process.stdout.write(
        `False-Fail Rate (Controls): ${controlFalseFails}/${report.control_total} (${report.false_fail_rate_pct}%)\n`
      );
      process.stdout.write(
        `False-Hold Rate (Controls): ${controlFalseHolds}/${report.control_total} (${report.false_hold_rate_pct}%)\n`
      );
      process.stdout.write(`Exact Scenario Accuracy:    ${report.exact_matches}/${report.total_scenarios}\n`);
      process.stdout.write(
        `Wall Time (Setup + Eval):   ${report.total_ms}ms (setup=${report.setup_ms}ms, eval=${report.eval_ms}ms)\n\n`
      );
    }

    if (report.exact_matches !== report.total_scenarios) {
      process.exitCode = 1;
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runBenchmark();
