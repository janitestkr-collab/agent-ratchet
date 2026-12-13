#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const sources = {
  "honojs/hono": "f6e5ce1473781ffa1fa245c78c4767a78988515c",
  "expressjs/express": "43fca52d28a422c8be48fd489cbd4f2d6152bab6",
  "pallets/flask": "49943b5a94413a530761350f04e896f76e8d620e",
};
const root = process.argv[2];
if (!root) throw new Error("Supply a directory containing the three clones (see README)");
const cli = fileURLToPath(new URL("../bin/agent-ratchet.mjs", import.meta.url));
function summary(rows) {
  const times = rows.map(r => r.ms).sort((a,b) => a-b);
  const mid = times.length / 2;
  const counts = { PASS: 0, HOLD: 0, FAIL: 0 };
  for (const row of rows) counts[row.verdict]++;
  return { ...counts, median_ms: +(0.5 * (times[mid-1] + times[mid])).toFixed(3),
    mean_ms: +(times.reduce((a,b) => a+b, 0) / times.length).toFixed(3) };
}
const repositories = [];
for (const [repo, tip] of Object.entries(sources)) {
  const dir = path.resolve(root, repo.split("/")[1]);
  const hashes = execFileSync("git", ["-C", dir, "rev-list", "--first-parent", "-51", tip],
    { encoding: "utf8" }).trim().split(/\s+/);
  if (hashes.length !== 51 || hashes[0] !== tip) throw new Error("Incomplete history for " + repo);
  const commits = [];
  for (const [i, head] of hashes.slice(0,50).entries()) {
    const base = hashes[i+1];
    const start = performance.now();
    const proc = spawnSync(process.execPath, [cli, "check", "--repo", dir, "--base", base, "--target", head],
      { encoding: "utf8", windowsHide: true, maxBuffer: 16 << 20 });
    const ms = +(performance.now() - start).toFixed(3);
    if (proc.error || !proc.stdout) throw proc.error ?? new Error(proc.stderr);
    const result = JSON.parse(proc.stdout);
    if (result.error || proc.status !== ["PASS","HOLD","FAIL"].indexOf(result.verdict))
      throw new Error(head + " " + (result.error || proc.stderr));
    const findings = result.findings.map(({code,file,line}) => ({code,file,line}));
    commits.push({ head, base, ms, verdict: result.verdict, findings });
    if (findings.length) console.error(repo, head.slice(0,9), result.verdict,
      result.findings.map(f => f.file + ":" + f.line + " " + f.message).join(" | "));
  }
  repositories.push({ repo, tip, ...summary(commits), commits });
}
const all = repositories.flatMap(r => r.commits);
const report = { method: "50 first-parent comparisons per pinned tip, sequential CLI wall time including startup",
  node: process.version, platform: process.platform, arch: process.arch, git: execFileSync("git", ["--version"], {encoding:"utf8"}).trim(),
  total: all.length, ...summary(all), repositories };
console.log(JSON.stringify(report, null, 2));
