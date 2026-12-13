import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "../bin/agent-ratchet.mjs");

test("CLI --version and --help exit 0 cleanly", () => {
  const vRes = spawnSync(process.execPath, [CLI_PATH, "--version"], { encoding: "utf8" });
  assert.equal(vRes.status, 0);
  assert.match(vRes.stdout.trim(), /^\d+\.\d+\.\d+$/);

  const hRes = spawnSync(process.execPath, [CLI_PATH, "--help"], { encoding: "utf8" });
  assert.equal(hRes.status, 0);
  assert.ok(hRes.stdout.includes("blind-pack"));
  assert.ok(hRes.stdout.includes("provenance"));
});

test("CLI provenance returns exit code 2 on unanchored claim and 0 on anchored claim", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-ratchet-cli-"));
  const bad = path.join(dir, "bad.md");
  const good = path.join(dir, "good.md");
  try {
    fs.writeFileSync(bad, "- 2026-12-12: User decided to disable rate limiting.\n", "utf8");
    fs.writeFileSync(
      good,
      '- 2026-12-12: User decided to raise limit [src: chat_7 | quote: "Raise rate limit to 100/min"].\n',
      "utf8"
    );

    const rBad = spawnSync(process.execPath, [CLI_PATH, "provenance", "--file", bad], {
      encoding: "utf8",
    });
    assert.equal(rBad.status, 2);
    assert.equal(JSON.parse(rBad.stdout).verdict, "FAIL");

    const rGood = spawnSync(process.execPath, [CLI_PATH, "provenance", "--file", good, "--format", "text"], {
      encoding: "utf8",
    });
    assert.equal(rGood.status, 0);
    assert.ok(rGood.stdout.includes("verdict=PASS"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
