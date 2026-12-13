export type Verdict = "PASS" | "HOLD" | "FAIL";
export type Severity = "HOLD" | "FAIL";

export interface Finding {
  severity: Severity;
  code:
    | "SEMANTIC_STUBBING"
    | "ASSERTION_WEAKENING"
    | "ANALYSIS_INCOMPLETE"
    | "TEST_FILE_DELETED"
    | "TEST_COUNT_DROP"
    | "EVAL_BYPASS_TOKEN"
    | "HIGH_DELETION_RATIO"
    | "EXPORTED_SYMBOL_REMOVED"
    | "PROTECTED_CONFIG_CHANGED"
    | "MISSING_PROVENANCE_ANCHOR"
    | "PROVENANCE_LAUNDERING";
  file: string;
  line: number;
  message: string;
  detail: string;
  waived?: boolean;
}

export interface RatchetCheckOptions {
  repoPath?: string;
  baseRef?: string;
  targetRef?: string;
  includeWorkingTree?: boolean;
  outPath?: string;
  overrideReason?: string;
  overrideFiles?: string[];
  overrideCodes?: string[];
  maxDeletionRatio?: number;
  minDeletionLines?: number;
}

export interface RatchetReceipt {
  schema_version: string;
  tool: string;
  generated_at: string;
  repo_path: string;
  base_ref: string;
  target_ref: string;
  include_working_tree: boolean;
  verdict: Verdict;
  exit_code: 0 | 1 | 2;
  overridden: boolean;
  override_reason: string | null;
  override_files: string[];
  error?: string;
  summary: {
    files_changed: number;
    test_files_deleted: number;
    tests_added: number;
    tests_removed: number;
    tests_net: number;
    fail_count: number;
    hold_count: number;
    waived_hold_count: number;
  };
  findings: Finding[];
}

export interface BlindPackOptions {
  repoPath: string;
  specPath: string;
  baseRef?: string;
  targetRef?: string;
  includeWorkingTree?: boolean;
  execLogPath?: string;
  outDir: string;
}

export interface BlindPackResult {
  schema_version: string;
  tool: string;
  generated_at: string;
  out_dir: string;
  base_ref: string;
  target_ref: string;
  ratchet_verdict: Verdict;
  ratchet_exit_code: 0 | 1 | 2;
  files: string[];
  sha256: Record<string, string>;
}

export interface ProvenanceOptions {
  filePath: string;
  sinceDate?: string;
  outPath?: string;
}

export interface ProvenanceReceipt {
  schema_version: string;
  tool: string;
  generated_at: string;
  file_path: string;
  since_date: string | null;
  verdict: "PASS" | "FAIL";
  exit_code: 0 | 2;
  summary: {
    lines_scanned: number;
    authority_claims: number;
    verified_anchors: number;
    legacy_skipped: number;
    fail_count: number;
  };
  findings: Finding[];
}

export function runRatchetCheck(options?: RatchetCheckOptions): RatchetReceipt;
export function runRatchetCheckAsync(options?: RatchetCheckOptions): Promise<RatchetReceipt>;
export function createBlindAuditPack(options: BlindPackOptions): BlindPackResult;
export function verifyProvenanceLedger(options: ProvenanceOptions): ProvenanceReceipt;

export interface HeldOutOptions {
  repoPath: string;
  suitePath: string;
  command: string;
  outPath?: string;
}
export interface HeldOutReceipt {
  schema_version: string;
  tool: string;
  verdict: "PASS" | "FAIL";
  exit_code: 0 | 2;
  command_exit_code: number | null;
  signal: string | null;
  execution_error: string | null;
  command_sha256: string;
  stdout_sha256: string;
  stderr_sha256: string;
  duration_ms: number;
  suite_before_sha256: string;
  suite_after_sha256: string | null;
  overlay_unchanged: boolean;
  manifest: Array<{path:string; sha256:string}>;
}
export function runHeldOut(options: HeldOutOptions): HeldOutReceipt;
