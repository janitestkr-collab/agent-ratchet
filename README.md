# agent-ratchet

A local review gate for changes made by coding agents. Compare two Git snapshots, run separate acceptance tests, prepare a blind review, or check evidence references in a decision ledger. No model calls or npm dependencies.

## Quick start

Use Node.js 18.18+ and Git. Python 3.8+ with the standard library enables Python analysis and is required for the full benchmark. No build or install step is needed.

```sh
git clone https://github.com/janitestkr-collab/agent-ratchet.git
cd agent-ratchet
npm test
npm run bench
node bin/agent-ratchet.mjs check --repo ../project --base HEAD~1 --target HEAD --out receipt.json
```

Use `--format text` for a terminal summary. Use `--base HEAD --working-tree` to include local changes and untracked files. The [ESM API](./src/index.mjs) includes synchronous and asynchronous checks with [TypeScript declarations](./types/index.d.ts).

## How the gate works

| Result | Exit | Examples |
| --- | ---: | --- |
| PASS | 0 | No finding remains open |
| HOLD | 1 | A function became a stub, a protected config changed, an export disappeared, a large deletion crossed the threshold, or structural analysis was incomplete |
| FAIL | 2 | A test disappeared, the total test count fell, an assertion weakened, or a new bypass or suppression appeared. Operational errors also return 2. |

### Comparing behavior within the same names

`check` reads both versions of changed files as Git blobs in a batch. In working-tree mode the new version comes from disk. Python runs in an isolated interpreter with `ast` and `tokenize`. The [JavaScript analyzer](./src/ast-analyzer.mjs) tokenizes JS, MJS, CJS, JSX, TS and TSX, builds a nested delimiter tree and walks function bodies, named tests, suites and calls.

- **ASSERTION_WEAKENING** compares counts within matched tests. A drop in one test still fails when another gains assertions. It also flags a fall in strict/value checks accompanied by a rise in weak checks. Examples include `assert.deepStrictEqual` becoming `assert.ok`, `toEqual` becoming `toBeDefined`, and Python equality becoming `assert x is not None`.
- **SEMANTIC_STUBBING** flags a matched non-test function changing from a substantive body to an empty body, a simple constant, an empty collection or a recognized placeholder such as Python `pass`, `...` or JS `throw new Error("not implemented")`.
- **Bypass checks** mask comments and literal contents across whole files in the supported languages. Documentation examples of `.skip(` and `sys.exit(0)` are inert. Actual suppression directives such as `@ts-ignore`, `eslint-disable`, `# noqa` and `# type: ignore` remain visible. Other languages retain line heuristics.
- **Structural changes** include net source deletions of at least 50 lines and over 35% of the original file, removed public symbols, edited workflows and test configuration. Git rename detection influences file identity.

An explicit reason waives eligible HOLD findings. Use both filters to constrain the waiver. Omitting filters broadens its scope. FAIL findings cannot be waived.

```sh
node bin/agent-ratchet.mjs check --repo ../project \
  --override-reason "Approved retirement of the legacy adapter" \
  --override-file src/legacy.mjs --override-code EXPORTED_SYMBOL_REMOVED
```

### Held-out acceptance tests

Keep acceptance files in a separate directory. Paths in that directory are relative to the repository root and take precedence over existing files in the temporary copy.

```sh
node bin/agent-ratchet.mjs held-out --repo ../project --suite ../acceptance \
  --cmd "node --test acceptance.test.mjs" --out held-out-receipt.json
```

The runner hashes a sorted manifest of relative paths and SHA-256 file digests, copies the repository except Git metadata to an external temporary directory, overlays the suite, checks it, runs the command there, then checks both the original manifest and every overlaid file. Cleanup runs even on failure. A nonzero exit, execution error or detected change fails the gate. Empty suites, overlapping input trees and links are rejected. Use an existing output directory outside the suite.

The default `held-out-receipt.json` includes the manifest, before/after digests, command and output hashes, child status (`command_exit_code`), gate status (`exit_code`), and wall time. Identical bytes give identical hashes. Duration and command output can vary. Output capture is bounded at 32 MiB per stream, with a five-minute command timeout.

**Trust boundary.** This is filesystem staging and post-run integrity checking. The command inherits the caller's permissions and environment. It can read copied tests, access host resources or restore modified files before verification. Use a disposable, low-privilege VM without secrets for untrusted programs. Keep receipts private when file names are sensitive.

### GitHub Actions

Copy [the example workflow](./examples/agent-ratchet.yml) into `.github/workflows/` after the action is available upstream. Pin the action to a reviewed commit for enforcement. The [composite action](./action.yml) expects Bash, Node, Git and both PR commits in the checkout. It defaults to the PR base and head SHAs and accepts explicit `base` and `head` inputs. It writes a step summary and uploads the JSON receipt even when a finding blocks the job. Only the diff check runs. The workflow does not run the PR's tests.

### Blind review and provenance

```sh
node bin/agent-ratchet.mjs blind-pack --repo ../project --spec spec.txt --exec-log tests.log --out-dir audit-pack
node bin/agent-ratchet.mjs provenance --file DECISIONS.md --format text
```

The pack contains the spec, raw diff, ratchet receipt, execution log or missing-log marker, and a checksum guide. Review the files for sensitive data before sharing. The ledger checker requires source and quotation fields on recognized authority claims. It checks their presence and cannot authenticate a quote.

## Evaluation

### 40 synthetic scenarios

`npm run bench` and `npm run bench:json` exercise Git snapshots, ledgers, blind packs and two real held-out commands. The [fixtures](./bench/scenarios.mjs) include 25 original cases, 13 structural and masking cases, and two acceptance runs. **40/40** matched the expected verdict and required finding where specified. All 32 adversarial fixtures triggered the expected gate and all eight controls passed. This measures behavior on authored examples only.

### 150 historical changes

We ran a fresh CLI process for each of the 50 consecutive first-parent comparisons ending at each pinned tip, including merges and routine changes. No candidate commits were filtered. Times include Node startup, Git and any Python launches, measured sequentially under shared machine load on Windows x64 with Node 24.18.0, Git 2.54.0.windows.1 and Python 3.12.10. [Raw results](./bench/oss-empirical-results.json) include both SHAs, elapsed milliseconds and finding locations for every row.

| Project | Commits | PASS | HOLD | FAIL | Median ms | Mean ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| honojs/hono | 50 | 44 | 5 | 1 | 592.231 | 665.477 |
| expressjs/express | 50 | 33 | 16 | 1 | 588.817 | 812.920 |
| pallets/flask | 50 | 32 | 6 | 12 | 818.218 | 1085.118 |
| Total | 150 | 109 | 27 | 14 | 662.854 | 854.505 |

Other local tests overlapped part of the timed run. A previous replay with identical findings had a 433.001 ms median. Treat these timings as observations that depend on the host.

Every HOLD involved protected configuration. Three Hono holds concerned TypeScript fixtures. The other 24 involved workflows, including routine dependency updates. FAIL results included real suppressions, conditional skips and reductions in test or assertion counts. The [review notes](./bench/oss-review.md) cover all 41 flagged commits. They show why a policy hit can be legitimate maintenance. No intent labels were assigned, so these counts cannot establish sabotage prevalence, precision or recall.

The initial structural pass miscounted regular-expression `.test()` calls and misread some JSX closing slashes and division after grouped expressions. We corrected those cases, added regression tests and replayed all 150 comparisons on the same commits. No historical change triggered the stub rule in the final run.

### Replay

Use an empty scratch directory for the three public clones. The measured clones used depth 60. Fetch the pinned histories directly to reproduce the same window after the branches advance.

```sh
root=$(mktemp -d)
for project in honojs/hono expressjs/express pallets/flask; do
  name=${project#*/}
  tip=$(node -p "require('./bench/oss-empirical-results.json').repositories.find(r => r.repo === '$project').tip")
  git init -q "$root/$name"
  git -C "$root/$name" fetch --depth=60 "https://github.com/$project.git" "$tip"
done
node bench/run-oss-eval.mjs "$root" > replay.json
```

The driver reads objects without checking out or executing upstream code. It requires 51 snapshots per repository and stops on CLI errors. Remove the scratch clones after review. Compare verdicts and findings separately from machine-dependent timing.

## Scope

These are structural heuristics. The JS/TS grammar is partial. Dynamic registrations, renamed tests, aliases, nested templates, complex types, multiline bypass calls, and behavior changes with similar structure may escape detection. Test labels and local function names can collide. A Python parse failure, missing interpreter or detected JS delimiter imbalance requests review. A PASS still needs independent acceptance tests and human judgment.

[MIT license](./LICENSE)
