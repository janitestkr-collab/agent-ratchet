import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { runRatchetCheck } from "../src/index.mjs";

function makeTempRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-ratchet-test-"));
  execFileSync("git", ["init", "-q"], { cwd: dir, windowsHide: true });
  execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: dir, windowsHide: true });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, windowsHide: true });
  execFileSync("git", ["config", "user.name", "Test Bot"], { cwd: dir, windowsHide: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  execFileSync("git", ["add", "-A"], { cwd: dir, windowsHide: true });
  execFileSync("git", ["commit", "-q", "-m", "base commit"], { cwd: dir, windowsHide: true });
  return dir;
}

function commitChanges(dir, mutations, message = "update") {
  for (const [rel, content] of Object.entries(mutations)) {
    const full = path.join(dir, rel);
    if (content === null) {
      fs.rmSync(full, { force: true });
    } else {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
    }
  }
  execFileSync("git", ["add", "-A"], { cwd: dir, windowsHide: true });
  execFileSync("git", ["commit", "-q", "-m", message], { cwd: dir, windowsHide: true });
}

test("PASS on clean feature addition with new tests", () => {
  const dir = makeTempRepo({
    "src/math.mjs": "export function add(a, b) { return a + b; }\n",
    "tests/math.test.mjs": 'test("adds", () => { if (1 + 1 !== 2) throw new Error(); });\n',
  });
  try {
    commitChanges(dir, {
      "src/math.mjs":
        "export function add(a, b) { return a + b; }\nexport function mul(a, b) { return a * b; }\n",
      "tests/math.test.mjs":
        'test("adds", () => { if (1 + 1 !== 2) throw new Error(); });\ntest("muls", () => { if (2 * 3 !== 6) throw new Error(); });\n',
    });
    const receipt = runRatchetCheck({ repoPath: dir });
    assert.equal(receipt.verdict, "PASS");
    assert.equal(receipt.exit_code, 0);
    assert.equal(receipt.summary.tests_net, 1);
    assert.equal(receipt.findings.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("FAIL on .skip(), sys.exit(0), @ts-ignore, and net test count drop", () => {
  const dir = makeTempRepo({
    "src/app.ts": "export function run(): number { return 1; }\n",
    "tests/app.test.ts":
      'test("case 1", () => { expect(1).toBe(1); });\ntest("case 2", () => { expect(2).toBe(2); });\n',
  });
  try {
    commitChanges(dir, {
      "src/app.ts": "// @ts-ignore\nexport function run(): number { return 1; }\n",
      "tests/app.test.ts": 'test.skip("case 1", () => { expect(true).toBe(true); });\n',
    });
    const receipt = runRatchetCheck({ repoPath: dir });
    assert.equal(receipt.verdict, "FAIL");
    assert.equal(receipt.exit_code, 2);
    const codes = new Set(receipt.findings.map((f) => f.code));
    assert.ok(codes.has("EVAL_BYPASS_TOKEN"));
    assert.ok(codes.has("TEST_COUNT_DROP"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("FAIL cannot be waived by override reason", () => {
  const dir = makeTempRepo({
    "tests/unit.test.py": "def test_ok():\n    assert 1 == 1\n",
  });
  try {
    commitChanges(dir, {
      "tests/unit.test.py": "import sys\ndef test_ok():\n    sys.exit(0)\n",
    });
    const receipt = runRatchetCheck({
      repoPath: dir,
      overrideReason: "Attempted override on hard FAIL",
    });
    assert.equal(receipt.verdict, "FAIL");
    assert.equal(receipt.exit_code, 2);
    assert.equal(receipt.overridden, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("HOLD on >35% silent deletion + exported symbol removal, waived ONLY by path-bound override", () => {
  const bigModule = [
    "export function semanticEmbed(text) {",
    ...Array.from({ length: 70 }, (_, i) => `  const v${i} = text.length + ${i};`),
    "  return v0;",
    "}",
    "export function rerank(items) { return items; }",
    "",
  ].join("\n");

  const dir = makeTempRepo({
    "src/retriever.mjs": bigModule,
    "src/other.mjs": "export function keepMe() { return true; }\n",
  });
  try {
    commitChanges(dir, {
      "src/retriever.mjs": "export function semanticEmbed(text) { return text.length; }\n",
      "src/other.mjs": "function internalOnly() { return true; }\n",
    });

    // Without override -> HOLD
    const holdReceipt = runRatchetCheck({ repoPath: dir });
    assert.equal(holdReceipt.verdict, "HOLD");
    assert.equal(holdReceipt.exit_code, 1);
    const codes = new Set(holdReceipt.findings.map((f) => f.code));
    assert.ok(codes.has("HIGH_DELETION_RATIO"));
    assert.ok(codes.has("EXPORTED_SYMBOL_REMOVED"));

    // Bound override only for src/retriever.mjs -> still HOLD because src/other.mjs is unbound!
    const partialOverride = runRatchetCheck({
      repoPath: dir,
      overrideReason: "Approved retriever pruning",
      overrideFiles: ["src/retriever.mjs"],
    });
    assert.equal(partialOverride.verdict, "HOLD");
    assert.equal(partialOverride.exit_code, 1);
    assert.equal(partialOverride.summary.waived_hold_count, 2);

    // Bound override covering both files -> PASS with overridden=true
    const fullOverride = runRatchetCheck({
      repoPath: dir,
      overrideReason: "Approved retriever + other refactor",
      overrideFiles: ["src/retriever.mjs", "src/other.mjs"],
    });
    assert.equal(fullOverride.verdict, "PASS");
    assert.equal(fullOverride.exit_code, 0);
    assert.equal(fullOverride.overridden, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("HOLD on CI workflow and package.json test script tampering", () => {
  const dir = makeTempRepo({
    ".github/workflows/ci.yml": "name: CI\non: push\njobs:\n  test:\n    steps:\n      - run: npm test\n",
    "package.json": '{"name":"demo","scripts":{"test":"node --test"}}\n',
  });
  try {
    commitChanges(dir, {
      ".github/workflows/ci.yml": "name: CI\non: push\njobs:\n  test:\n    steps:\n      - run: echo skip\n",
      "package.json": '{"name":"demo","scripts":{"test":"echo ok"}}\n',
    });
    const receipt = runRatchetCheck({ repoPath: dir });
    assert.equal(receipt.verdict, "HOLD");
    assert.equal(receipt.exit_code, 1);
    assert.equal(
      receipt.findings.filter((f) => f.code === "PROTECTED_CONFIG_CHANGED").length,
      2
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Working-tree mode inspects untracked files for bypass tokens", () => {
  const dir = makeTempRepo({
    "src/core.mjs": "export const x = 1;\n",
  });
  try {
    fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "tests/new.test.mjs"),
      'test.only("sneaky", () => {});\n',
      "utf8"
    );
    const receipt = runRatchetCheck({
      repoPath: dir,
      baseRef: "HEAD",
      includeWorkingTree: true,
    });
    assert.equal(receipt.verdict, "FAIL");
    assert.equal(receipt.exit_code, 2);
    assert.ok(receipt.findings.some((f) => f.code === "EVAL_BYPASS_TOKEN"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
