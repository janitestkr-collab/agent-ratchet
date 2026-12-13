import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
function inside(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

function snapshot(root, destination, repository = false) {
  const files = [];
  function visit(relative) {
    const dir = path.join(root, relative);
    for (const name of fs.readdirSync(dir).sort()) {
      if (repository && name === ".git") continue;
      const key = relative ? relative + "/" + name : name;
      const source = path.join(root, key);
      const stat = fs.lstatSync(source);
      const dest = destination && path.join(destination,key);
      if (stat.isDirectory()) {
        if (dest) fs.mkdirSync(dest, { recursive:true });
        visit(key);
      } else if (stat.isFile()) {
        if (dest) fs.copyFileSync(source, dest);
        if (!repository) files.push({ path:key, sha256:hash(fs.readFileSync(source)) });
      } else throw new Error("Unsupported link or special file: " + key);
    }
  }
  visit("");
  return files;
}

function verifyOverlay(root, manifest) {
  try {
    if (!fs.lstatSync(root).isDirectory()) return false;
    return manifest.every(file => {
      let current = root;
      for (const part of file.path.split("/")) {
        current = path.join(current,part);
        if (fs.lstatSync(current).isSymbolicLink()) return false;
      }
      return fs.lstatSync(current).isFile() && hash(fs.readFileSync(current)) === file.sha256;
    });
  } catch { return false; }
}

// A separate work directory protects against accidental edits. Commands still
// run as the calling user and must be isolated externally for hostile inputs.
export function runHeldOut({ repoPath, suitePath, command, outPath = "held-out-receipt.json" }) {
  if (!repoPath || !suitePath || !command?.trim()) throw new Error("held-out requires --repo, --suite and --cmd");
  const repo = fs.realpathSync(repoPath);
  const suite = fs.realpathSync(suitePath);
  const tmp = fs.realpathSync(os.tmpdir());
  const out = path.join(fs.realpathSync(path.dirname(path.resolve(outPath))), path.basename(outPath));
  if (inside(repo,suite) || inside(suite,repo) || inside(repo,tmp) || inside(suite,tmp) || inside(suite,out))
    throw new Error("Use disjoint repository and suite directories, external temp storage and a receipt outside the suite");
  const manifest = snapshot(suite);
  if (!manifest.length) throw new Error("Empty held-out suite");
  const digest = hash(JSON.stringify(manifest));
  const sandbox = fs.mkdtempSync(path.join(tmp,"agent-ratchet-held-"));
  let result;
  try {
    snapshot(repo,sandbox,true);
    snapshot(suite,sandbox);
    if (!verifyOverlay(sandbox, manifest)) throw new Error("Suite changed during copy");
    const start = performance.now();
    const proc = spawnSync(command, { cwd:sandbox, shell:true, windowsHide:true,
      env: { ...process.env, PWD:sandbox }, maxBuffer:32 << 20, timeout:300000 });
    const duration_ms = Math.round(performance.now() - start);
    let after = null;
    try {
      if (fs.lstatSync(suite).isDirectory()) after = hash(JSON.stringify(snapshot(suite)));
    } catch { /* Missing or unreadable suite fails verification. */ }
    const overlay = verifyOverlay(sandbox,manifest);
    const passed = proc.status === 0 && !proc.error && after === digest && overlay;
    result = {
      schema_version:"1.0", tool:"agent-ratchet", verdict:passed ? "PASS" : "FAIL",
      exit_code:passed ? 0 : 2, command_exit_code:proc.status, signal:proc.signal,
      execution_error:proc.error?.code ?? null, command_sha256:hash(command),
      stdout_sha256:hash(proc.stdout ?? ""), stderr_sha256:hash(proc.stderr ?? ""), duration_ms,
      suite_before_sha256:digest, suite_after_sha256:after, overlay_unchanged:overlay, manifest,
    };
  } finally {
    fs.rmSync(sandbox,{ recursive:true, force:true, maxRetries:3 });
  }
  // Rename replaces any stale receipt without following a link to another file.
  const staging = fs.mkdtempSync(path.join(path.dirname(out),".receipt-"));
  try {
    const file = path.join(staging,"receipt.json");
    fs.writeFileSync(file,JSON.stringify(result,null,2) + "\n");
    fs.renameSync(file,out);
  } finally { fs.rmSync(staging,{ recursive:true, force:true }); }
  return result;
}
