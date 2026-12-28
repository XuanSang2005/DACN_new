import type { Finding } from '../../contracts/finding.js';
import type { ReviewedPackage, ReviewRecord, ReviewRequest } from './contract.js';

export const RULES = {
  /** The request is not { revision, decision: accept|reject, comment }. Blocking: nothing is recorded. */
  SCHEMA: 'STEP9-SCHEMA',
  /** The revision is not the one step 8 drew, or nothing was drawn. Blocking: a decision applies only to a reviewed package. */
  NOT_RENDERED: 'STEP9-NOT-RENDERED',
  /** Reject without a comment: recorded, but nobody can tell what to change. */
  REJECT_NO_COMMENT: 'STEP9-REJECT-NO-COMMENT',
  /** Accept while the loop left issues open, or was cut off by a blocking finding: recorded; the issues stay open. */
  ACCEPT_WITH_OPEN_ISSUES: 'STEP9-ACCEPT-WITH-OPEN-ISSUES',
  /** The revision already had a decision; the new record supersedes it and the old one is kept. */
  SUPERSEDES: 'STEP9-SUPERSEDES',
} as const;

/** How the 5-7 loop stops when it leaves no issue open (pipeline/refine.ts StopReason). */
const CLOSED = new Set(['no_issues', 'settled']);

export function checkRendered(request: ReviewRequest, pkg: ReviewedPackage): Finding[] {
  if (!pkg.rendered) {
    return [{ ruleId: RULES.NOT_RENDERED, severity: 'blocking', path: '/revision', message: 'revision has no rendered diagram, so there is no package to review.' }];
  }
  if (request.revision !== pkg.revision) {
    return [{ ruleId: RULES.NOT_RENDERED, severity: 'blocking', path: '/revision', message: `revision ${request.revision} is not the drawn revision ${pkg.revision}.` }];
  }
  return [];
}

export function checkDecision(record: ReviewRecord, earlier: readonly ReviewRecord[]): Finding[] {
  const findings: Finding[] = [];
  if (record.decision === 'reject' && record.comment === null) {
    findings.push({ ruleId: RULES.REJECT_NO_COMMENT, severity: 'warning', path: '/comment', message: 'comment is empty, so the reject does not say what to change.', recordId: record.id });
  }
  if (record.decision === 'accept' && (record.openIssueIds.length > 0 || !CLOSED.has(record.stopped))) {
    findings.push({
      ruleId: RULES.ACCEPT_WITH_OPEN_ISSUES,
      severity: 'warning',
      path: '/decision',
      message: `decision accepts a revision the loop left as ${record.stopped} with ${record.openIssueIds.length} open issue(s); they stay open.`,
      recordId: record.id,
    });
  }
  const previous = earlier.filter((r) => r.revision === record.revision).at(-1);
  if (previous) {
    findings.push({ ruleId: RULES.SUPERSEDES, severity: 'info', path: '/revision', message: `revision ${record.revision} already had ${previous.id} (${previous.decision}); ${record.id} supersedes it and ${previous.id} is kept.`, recordId: record.id });
  }
  return findings;
}
