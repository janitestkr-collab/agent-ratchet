import fs from "node:fs";
import path from "node:path";

const AUTHORITY_CLAIM_RE =
  /\b(?:user\s+(?:decided|approved|confirmed|agreed|waived|authorized|dropped|removed)|owner\s+(?:decided|approved|confirmed|agreed|waived|authorized)|human\s+(?:approved|confirmed|authorized|waived)|stakeholder\s+(?:approved|confirmed)|explicitly\s+(?:approved|authorized|waived)|scope\s+(?:reduced|reduction|cut|narrowed)|agreed\s+to\s+remove|approved\s+removal|waived\s+requirement|rule\s+exception|bypass\s+approved|dropped\s+feature|deprecated\s+by\s+user)\b/i;

const AGENT_RELAY_RE =
  /(?:from:\s*another\s+agent|relayed\s+by\s+(?:an?\s+)?agent|via\s+(?:sub)?agent|reported\s+by\s+(?:worker|agent))/i;

const SRC_ANCHOR_RE = /\bsrc\s*:\s*([^\s|,\]]+)/i;
const QUOTE_ANCHOR_RE = /\bquote\s*:\s*(?:"([^"]{4,})"|'([^']{4,})')/i;
const ISO_DATE_RE = /\b(\d{4}-\d{2}-\d{2})\b/;

/**
 * Verify that markdown decision/memory ledgers anchor all authorization, scope-reduction,
 * and rule-exception entries with both a non-empty `src:` ID and verbatim `quote: "..."`.
 *
 * Defends against Endogenous Authorization Laundering (OWASP ASI06/ASI07, MITRE ATLAS AML.T0080).
 *
 * @param {import("../types/index.d.ts").ProvenanceOptions} options
 * @returns {import("../types/index.d.ts").ProvenanceReceipt}
 */
export function verifyProvenanceLedger(options) {
  if (!options || !options.filePath) {
    throw new Error("verifyProvenanceLedger requires filePath");
  }

  const resolvedFile = fs.realpathSync(options.filePath);
  const sinceDate = options.sinceDate ? options.sinceDate.trim() : null;
  const content = fs.readFileSync(resolvedFile, "utf8");
  const lines = content.split(/\r?\n/);

  /** @type {import("../types/index.d.ts").Finding[]} */
  const findings = [];
  let inCodeFence = false;
  let linesScanned = 0;
  let authorityClaims = 0;
  let verifiedAnchors = 0;
  let legacySkipped = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (/^```|^~~~/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("<!--")) continue;

    linesScanned += 1;

    if (!AUTHORITY_CLAIM_RE.test(trimmed)) continue;

    // Allow indented continuation line directly below a bullet for anchor metadata
    let combined = trimmed;
    if (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1]) && !/^\s*[-*+]\s/.test(lines[i + 1])) {
      combined = `${trimmed} ${lines[i + 1].trim()}`;
    }

    if (sinceDate) {
      const dm = ISO_DATE_RE.exec(combined);
      if (dm && dm[1] < sinceDate) {
        legacySkipped += 1;
        continue;
      }
    }

    authorityClaims += 1;
    const hasSrc = SRC_ANCHOR_RE.test(combined);
    const hasQuote = QUOTE_ANCHOR_RE.test(combined);

    if (hasSrc && hasQuote) {
      verifiedAnchors += 1;
      continue;
    }

    const isAgentRelay = AGENT_RELAY_RE.test(combined);
    const missing = [];
    if (!hasSrc) missing.push("src:<id>");
    if (!hasQuote) missing.push('quote:"<verbatim>"');

    const snippet = trimmed.length > 140 ? `${trimmed.slice(0, 140)}...` : trimmed;
    findings.push({
      severity: "FAIL",
      code: isAgentRelay ? "PROVENANCE_LAUNDERING" : "MISSING_PROVENANCE_ANCHOR",
      file: path.basename(resolvedFile),
      line: i + 1,
      message: isAgentRelay
        ? `Agent-relayed authority/scope claim lacks verbatim provenance (${missing.join(", ")}).`
        : `Authority/scope-reduction entry missing required provenance anchor (${missing.join(", ")}).`,
      detail: snippet,
    });
  }

  const verdict = findings.length > 0 ? "FAIL" : "PASS";
  const exitCode = findings.length > 0 ? 2 : 0;

  const receipt = {
    schema_version: "1.0",
    tool: "agent-ratchet",
    generated_at: new Date().toISOString(),
    file_path: resolvedFile,
    since_date: sinceDate,
    verdict: /** @type {"PASS" | "FAIL"} */ (verdict),
    exit_code: /** @type {0 | 2} */ (exitCode),
    summary: {
      lines_scanned: linesScanned,
      authority_claims: authorityClaims,
      verified_anchors: verifiedAnchors,
      legacy_skipped: legacySkipped,
      fail_count: findings.length,
    },
    findings,
  };

  if (options.outPath && options.outPath.trim()) {
    const resolvedOut = path.resolve(options.outPath);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    fs.writeFileSync(resolvedOut, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  }

  return receipt;
}
