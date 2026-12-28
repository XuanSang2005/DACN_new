import {
  DecisionRequest, type IntegrationDecision, type IntegrationFinding, type Resolution, ResolutionRequest,
} from './contract.js';
import { RULES } from './rules.js';

// The architect's review of an integration result (PFR-07): each finding is resolved by a change upstream (4.3
// step 7, a new 4.5 round or a new 4.6 decision) or kept as outstanding with a comment; then the whole result is
// approved or rejected. Both lists are append-only and every entry carries the digest of the input it was made
// on, so a change upstream leaves them STALE instead of rewriting them. It also names what it is about (the finding's rule
// and record, the hash of the result), so it does not count for another one that newer checks find on the same input.

export type Refusal = { ok: false; ruleId: string; reason: string; kind: 'bad_request' | 'refused' };

const refuse = (ruleId: string, kind: Refusal['kind'], reason: string): Refusal => ({ ok: false, ruleId, kind, reason });

/** Whether a resolution counts: made on this input, for a finding that is still the same one (the checks may number them anew). */
export const applies = (r: Resolution, inputDigest: string, findings: readonly IntegrationFinding[]): boolean =>
  r.inputDigest === inputDigest && findings.some((f) => f.id === r.findingId && f.ruleId === r.ruleId && (f.recordId ?? null) === r.recordId);

/** The latest resolution of each finding that counts. */
export function currentResolutions(resolutions: readonly Resolution[], inputDigest: string, findings: readonly IntegrationFinding[]): Map<string, Resolution> {
  return new Map(resolutions.filter((r) => applies(r, inputDigest, findings)).map((r) => [r.findingId, r]));
}

export function resolve(
  findings: readonly IntegrationFinding[], earlier: readonly Resolution[], raw: unknown, inputDigest: string, now: Date,
): { ok: true; record: Resolution; resolutions: Resolution[] } | Refusal {
  const parsed = ResolutionRequest.safeParse(raw);
  if (!parsed.success) return refuse(RULES.RESOLUTION_INVALID, 'bad_request', `The resolution does not parse: ${parsed.error.issues[0]?.message ?? 'bad body'}.`);
  const request = parsed.data;
  const finding = findings.find((f) => f.id === request.findingId);
  if (!finding) return refuse(RULES.RESOLUTION_INVALID, 'bad_request', `Finding ${request.findingId} does not exist in the current integration result.`);
  const comment = request.comment.trim();
  if (request.resolution === 'accepted_outstanding' && !comment) {
    return refuse(RULES.RESOLUTION_INVALID, 'bad_request', `Keeping ${finding.id} as outstanding needs a comment that says why it is acceptable.`);
  }
  if (finding.severity === 'blocking' && request.resolution === 'accepted_outstanding') {
    return refuse(RULES.RESOLUTION_INVALID, 'refused', `${finding.id} (${finding.ruleId}) is blocking; it can only be resolved by a change upstream.`);
  }
  const record: Resolution = {
    id: `RS${earlier.length + 1}`, findingId: finding.id, ruleId: finding.ruleId, recordId: finding.recordId ?? null,
    resolution: request.resolution, comment: comment || null, inputDigest, resolvedAt: now.toISOString(),
  };
  return { ok: true, record, resolutions: [...earlier, record] };
}

export interface DecisionContext {
  findings: readonly IntegrationFinding[];
  resolutions: readonly Resolution[];
  earlier: readonly IntegrationDecision[];
  inputDigest: string;
  proposalHash: string;
  /** The stored result no longer matches the run (STALE); compute again first. */
  stale: boolean;
  /** No approved 4.6 style: an approval is provisional. */
  provisionalStyle: boolean;
}

export function decide(ctx: DecisionContext, raw: unknown, now: Date): { ok: true; record: IntegrationDecision; decisions: IntegrationDecision[] } | Refusal {
  const parsed = DecisionRequest.safeParse(raw);
  if (!parsed.success) return refuse(RULES.DECISION_INVALID, 'bad_request', `The decision does not parse: ${parsed.error.issues[0]?.message ?? 'bad body'}.`);
  const { decision } = parsed.data;
  const comment = parsed.data.comment.trim();
  if (ctx.stale) return refuse(RULES.DECISION_INVALID, 'refused', 'The integration result is STALE: something upstream changed. Compute it again before deciding.');
  if (decision === 'HUMAN_REJECTED' && !comment) return refuse(RULES.DECISION_INVALID, 'bad_request', 'A rejection needs a comment that says what must change.');

  const resolved = currentResolutions(ctx.resolutions, ctx.inputDigest, ctx.findings);
  const outstanding = ctx.findings.filter((f) => f.severity === 'warning').map((f) => f.id);
  if (decision === 'HUMAN_APPROVED') {
    const blocking = ctx.findings.filter((f) => f.severity === 'blocking');
    if (blocking.length) {
      return refuse(RULES.DECISION_INVALID, 'refused', `Blocking findings remain (${blocking.map((f) => `${f.id} ${f.ruleId}`).join(', ')}); resolve them upstream and compute again.`);
    }
    const open = outstanding.filter((id) => !resolved.has(id));
    if (open.length) {
      return refuse(RULES.DECISION_INVALID, 'refused', `Resolve or keep as outstanding every warning before approving (PFR-07); open: ${open.join(', ')}.`);
    }
  }
  const provisional = decision === 'HUMAN_APPROVED' && (outstanding.length > 0 || ctx.provisionalStyle);
  if (provisional && !comment) return refuse(RULES.DECISION_INVALID, 'bad_request', 'A provisional approval (outstanding findings or no approved style) needs a comment.');
  const record: IntegrationDecision = {
    id: `D${ctx.earlier.length + 1}`, decision, comment: comment || null, provisional, outstandingFindingIds: outstanding,
    inputDigest: ctx.inputDigest, proposalHash: ctx.proposalHash, decidedAt: now.toISOString(),
  };
  return { ok: true, record, decisions: [...ctx.earlier, record] };
}
