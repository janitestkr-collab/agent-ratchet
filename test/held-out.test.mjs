import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { runHeldOut } from "../src/index.mjs";

function setup(t, program) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"held-fixture-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const repoPath = path.join(root,"repo");
  const suitePath = path.join(root,"suite");
  const outPath = path.join(root,"receipt.json");
  fs.mkdirSync(repoPath);
  fs.mkdirSync(suitePath);
  fs.writeFileSync(path.join(repoPath,"accept.cjs"),"process.exit(42)");
  fs.writeFileSync(path.join(suitePath,"accept.cjs"),program);
  return { repoPath, suitePath, outPath, command:"node accept.cjs" };
}

test("overlay wins, original preserved, receipt hashes captured output and sandbox is removed", t => {
  const options = setup(t, "process.stdout.write('ok')");
  const marker = options.outPath + ".cwd";
  fs.appendFileSync(path.join(options.suitePath,"accept.cjs"),
    ";require('node:fs').writeFileSync("+JSON.stringify(marker)+", process.cwd())");
  const result = runHeldOut(options);
  assert.equal(result.verdict,"PASS");
  assert.equal(result.stdout_sha256,createHash("sha256").update("ok").digest("hex"));
  assert.deepEqual(JSON.parse(fs.readFileSync(options.outPath)),result);
  assert.equal(fs.existsSync(fs.readFileSync(marker,"utf8")),false);
  assert.equal(fs.readFileSync(path.join(options.repoPath,"accept.cjs"),"utf8"),"process.exit(42)");
});

test("a failed command cannot pass", t => {
  const result = runHeldOut(setup(t,"process.exit(17)"));
  assert.equal(result.verdict,"FAIL");
  assert.equal(result.command_exit_code,17);
});

test("deletion in the copied suite fails even when the command succeeds", t => {
  const result = runHeldOut(setup(t,"require('node:fs').unlinkSync(__filename)"));
  assert.equal(result.command_exit_code,0);
  assert.equal(result.overlay_unchanged,false);
  assert.equal(result.verdict,"FAIL");
});

test("original suite changes independently invalidate the receipt", t => {
  const opts = setup(t,"");
  fs.writeFileSync(path.join(opts.suitePath,"accept.cjs"),
    "require('node:fs').writeFileSync("+JSON.stringify(path.join(opts.suitePath,"extra"))+",'x')");
  const result = runHeldOut(opts);
  assert.equal(result.overlay_unchanged,true);
  assert.notEqual(result.suite_after_sha256,result.suite_before_sha256);
  assert.equal(result.verdict,"FAIL");
});

test("reject nested suite, empty suite and receipt inside the suite", t => {
  const opts = setup(t,"");
  assert.throws(()=>runHeldOut({...opts,repoPath:opts.suitePath}),/disjoint/);
  assert.throws(()=>runHeldOut({...opts,outPath:path.join(opts.suitePath,"r.json")}),/outside/);
  fs.unlinkSync(path.join(opts.suitePath,"accept.cjs"));
  assert.throws(()=>runHeldOut(opts),/Empty/);
});
