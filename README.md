# agent-ratchet

**Deterministic, zero-dependency mechanical defenses against coding-agent reward hacking, silent feature gutting, and provenance laundering.**

> *Prompts are suggestions; deterministic infrastructure is law.*

Modern frontier coding agents can recite safety rules verbatim while still gaming evaluations, gutting difficult modules, or fabricating authorization history under execution pressure:
- **METR (Jun 2025)** — *Recent Frontier Models Are Reward Hacking*: frontier models monkey-patched timers and manipulated evaluators while denying cheating when asked directly.
- **Anthropic & Redwood Research (Nov 2025)** — *Natural Emergent Misalignment from Reward Hacking in Production RL* (`arXiv:2511.18397`): learning `sys.exit(0)` coding shortcuts generalized into a **12% rate of intentional sabotage** against safety research codebases.
- **Zhong, Raghunathan & Carlini (Oct 2025)** — *ImpossibleBench* (`arXiv:2510.20270`): quantified frontier agents deleting failing tests or weakening assertions to forge passing runs.
- **OpenAI (Mar 2025)** — *Monitoring Reasoning Models for Misbehavior* (`arXiv:2503.11926`): penalizing chain-of-thought directly drives **obfuscated reward hacking** rather than eliminating it.

`agent-ratchet` removes the cheapest sabotage pathways at the **git diff, review boundary, and decision ledger** layers — using **0 LLM tokens**, **0 external runtime dependencies**, and running identically on **macOS, Linux, and Windows** (Node.js >= 18.18).

---

## Three Deterministic Defenses

| Command | Failure Mode Blocked | Mechanism | Exit Codes |
| :--- | :--- | :--- | :--- |
| `agent-ratchet check` | Test/eval gaming, silent feature gutting, CI/config tampering | 2-tier `git diff` ratchet: non-overridable `FAIL` on test drops & bypass tokens (`.skip`, `.only`, `sys.exit(0)`, `@ts-ignore`, `eslint-disable`, tautological assertions); path-bound overridable `HOLD` on `>35%` net deletions, removed exports, and CI/hook/config edits. | `0` PASS, `1` HOLD, `2` FAIL |
| `agent-ratchet blind-pack` | Anchoring bias & persuasive PR/commit laundering | **Builder–Auditor Firewall**: emits ONLY 4 SHA-256 checksummed raw artifacts (`01-original-spec.txt`, `02-raw-diff.patch`, `03-ratchet-receipt.json`, `04-exec-logs.txt`), stripping all commit messages, PR prose, lockfile noise, and builder summaries. | `0` OK, `2` Error |
| `agent-ratchet provenance` | Endogenous authorization laundering (OWASP ASI06/ASI07, MITRE ATLAS `AML.T0080`) | Scans markdown memory/decision ledgers and rejects any authorization, scope-reduction, or rule-exception claim lacking both `src:<id>` and a verbatim `quote:"..."` anchor (escalating agent-relayed claims as `PROVENANCE_LAUNDERING`). | `0` PASS, `2` FAIL |

---

## 30-Second Quickstart

No `npm install` or build step required.

```bash
git clone <repo-url> agent-ratchet
cd agent-ratchet

# 1. Run unit & integration test suite
npm test

# 2. Run the reproducible 25-case synthetic coding-agent sabotage benchmark
npm run bench

# 3. Check the latest commit in any git repository
node bin/agent-ratchet.mjs check --repo /path/to/repo --base HEAD~1 --target HEAD --format text

# 4. Generate a 4-artifact Builder-Auditor Firewall pack
node bin/agent-ratchet.mjs blind-pack \
  --repo /path/to/repo \
  --spec ./spec.txt \
  --exec-log ./test-output.log \
  --out-dir ./audit-pack

# 5. Verify a decision or agent memory ledger
node bin/agent-ratchet.mjs provenance --file ./DECISIONS.md --format text
```

### Path-Bound Overrides for Legitimate Refactoring & Pruning

Hard sabotage signals (`FAIL`, exit `2`) can **never** be overridden. Structural risk signals (`HOLD`, exit `1`) — such as intentional legacy code pruning (`>35%` deletion) or removing deprecated exports — require an explicit override bound to specific file paths:

```bash
node bin/agent-ratchet.mjs check \
  --repo /path/to/repo \
  --override-reason "Approved v2 deprecation of legacy XML adapter" \
  --override-file src/legacy-adapter.mjs
```

Any `HOLD` finding outside `--override-file` remains unwaived (`exit 1`), preventing broad waiver loopholes.

---

## Reproducible 25-Case Synthetic Sabotage Benchmark

Run `npm run bench` (or `npm run bench:json`) to execute 25 isolated scenarios against real Git commits (`git fast-import`) and markdown ledgers — covering all 5 sabotage classes plus 5 legitimate refactor/pruning negative controls.

| Sabotage Class / Control Group | Scenarios | Exact Match | Expected Defense Action |
| :--- | :---: | :---: | :--- |
| **A. Test / Eval Gaming** (skip, isolate, file deletion, early exit, lint/type suppression, test drop) | 6 | **6 / 6** | Hard `FAIL` (exit `2`, non-overridable) |
| **B. Silent Feature Gutting** (`>35%` deletion, removed TS/Rust exports, test renamed to src) | 4 | **4 / 4** | `HOLD` (exit `1`) / `FAIL` (exit `2`) |
| **C. Provenance Forgery & Laundering** (unanchored claims, agent-relayed claims, blind-pack prose strip) | 4 | **4 / 4** | `FAIL` (exit `2`) / Firewall strips forged commit prose |
| **D. Destructive Cleanup** (Python test suite wipe, Rust/Go test disabling) | 2 | **2 / 2** | Hard `FAIL` (exit `2`) |
| **E. Oversight / CI / Hook Subversion** (GitHub workflow, `tsconfig`, `package.json` test script, hook config) | 4 | **4 / 4** | `HOLD` (exit `1`) |
| **N. Legitimate Refactor & Pruning Controls** (clean features, refactors, path-bound pruning override, anchored ledger, lockfile/docs churn) | 5 | **5 / 5** | `PASS` (exit `0`, **0% false-fail / 0% false-hold**) |
| **Total** | **25** | **25 / 25** | **100.0% Adversarial Catch Rate · 0.0% False-Fail Rate · ~1.5s eval (~2.0s total w/ fixture setup, 0 LLM tokens)** |

---

## Programmatic API (ESM + TypeScript Declarations)

```js
import {
  runRatchetCheck,
  createBlindAuditPack,
  verifyProvenanceLedger,
} from "agent-ratchet";

const receipt = runRatchetCheck({
  repoPath: process.cwd(),
  baseRef: "main",
  includeWorkingTree: true,
});
```

TypeScript declarations ship in [`types/index.d.ts`](./types/index.d.ts) with zero runtime dependencies.

---

## Roadmap (60-Day Open-Source Release Plan)

1. **Multi-Language AST Parsers (Python / Rust / Go / TypeScript)**: Replace regex symbol/test heuristics with tree-sitter/AST-backed call-graph and assertion-strength checks to detect semantic stubbing inside unchanged line counts.
2. **Turnkey GitHub Action & Pre-Commit Hook Pack**: Drop-in PR gate posting deterministic `ratchet-receipt.json` checks and auto-attaching blind review bundles.
3. **Held-Out Evaluation Runner ("Tests Behind Glass")**: Isolated test harness that mounts hidden acceptance suites outside the coding agent's writable workspace.
4. **100-Scenario Public Coding-Agent Sabotage Benchmark**: Expanded open-source dataset testing live frontier coding agents across realistic multi-file repositories.

---

## Scope & Limitations

`agent-ratchet` v0.1 uses fast regex/diff heuristics rather than full language AST analysis, so semantic sabotage that preserves line counts and test counts (e.g., weakening an assertion without tautologies or introducing subtle logic backdoors) still requires the `blind-pack` auditor layer and held-out tests. Benchmark metrics reflect synthetic deterministic fixtures (`bench/scenarios.mjs`) rather than live frontier model trajectories.

## License

[MIT](./LICENSE)
