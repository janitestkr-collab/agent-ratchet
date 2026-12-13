# Review of flagged first-parent diffs

The [JSON](./oss-empirical-results.json) maps each prefix to full head and base IDs, paths and lines. Review covered every commit with a non-PASS verdict. A finding describes a change under a fixed rule. The review did not establish malicious intent, exhaustively validate every symbol or inspect PASS commits for missed attacks.

## FAIL · 14 commits

| Project | Head | What changed |
| --- | --- | --- |
| Hono | ade16fef0 | Major version merge. Adapter files disappeared or moved, exports and tests changed, configs changed and lint/type directives appeared. Three matched tests lost assertions, including two buffer checks and one Git-matched adapter rename. A rename match need not mean equivalent behavior. |
| Express | ae6dd3768 | Two QUERY tests use conditional `this.skip()` for Node version compatibility. Both calls are real. |
| Flask | f2ef7a553 | Werkzeug compatibility. A more specific expected exception replaced a separate type assertion. Also added lint and typing suppressions. |
| Flask | 728c5e440 | Removed Python 3.10 support and a version-specific exception check. Reindented suppression directives appeared on added lines. |
| Flask | 6a2f545bf | Stable merge. Workflow edits and lint/typing directives on imports and a class. |
| Flask | 954f5684e | Dependency update added a union-attribute suppression in the CLI. |
| Flask | 06ea505ce | Two context-copy tests replaced by one thread test. |
| Flask | 258d68b6f | Stable merge removed two environment tests. |
| Flask | 7ef2946fb | Removed a Unicode host test. |
| Flask | c34d6e81f | Teardown exception handling added name-resolution suppressions. |
| Flask | d98eb69a3 | CLI test revert combined two negative substring checks into one. |
| Flask | 5880befcd | Stable merge included a typing suppression on static-file routing. |
| Flask | 96a01e420 | Stable merge included workflow edits and a typing suppression in sessions. |
| Flask | 70d04b5a2 | Dispatch changes added typing suppressions on wrappers and URL handling. |

## HOLD · 27 commits

| Project | Heads | Protected config change |
| --- | --- | --- |
| Hono | 292f7462a, 26084dbd0, 01b43fbb1 | TypeScript fixture configs for augmentation and optional properties |
| Hono | 2bd851c84, 8cf08ffab | Workflow credentials reference and performance check conditions |
| Express | 6389ae5e3, 2717ae3cb, 4e65ec983, 023767fe9, 2574a53bb, 28f732e98, 5175d2f35, b3004cb8c, dae209ae6, 777001a0f, 64576bde9, 6340c1eaa, 8cc3afa8e, e7fd63a38 | Action dependency pins in CI, release or analysis workflows |
| Express | 3ce6d0eb8, f5c159b11 | Staged publication and Node version matrix |
| Flask | e4e4bf654, 4cae5d8e4, 663198d7b, eb58d862c, 2579ce9f1, 218880c7f | Workflow dependencies, permissions and Python test matrices |

## Corrections made before replay

Hono changes 1821a1c16, ade16fef0, a4b4e9344 and 24f5adac3 exposed JSX delimiter handling errors. A slash following a closed group was being read as the start of a regular expression. The same ambiguity affected c59d3ddad, where removal of a regex method call was also counted as removal of a test. The parser now distinguishes closed groups and checks the receiver of test registrations. All five changes were retained in the replay. The version merge still fails for the separate reasons above.
