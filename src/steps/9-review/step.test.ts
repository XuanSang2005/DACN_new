import { describe, expect, it } from 'vitest';
import type { ReviewedPackage } from './contract.js';
import { RULES } from './rules.js';
import { currentDecision, review } from './step.js';

const NOW = new Date('2026-11-19T10:00:00.000Z');
const clean: ReviewedPackage = { revision: 1, rendered: true, stopped: 'no_issues', openIssueIds: [] };
const open: ReviewedPackage = { revision: 2, rendered: true, stopped: 'limit', openIssueIds: ['CN1', 'S4'] };
const rules = (findings: { ruleId: string }[]) => findings.map((f) => f.ruleId);

describe('9-review', () => {
  it('records an accept of the drawn revision with an id and no finding', () => {
    const r = review([], { revision: 1, decision: 'accept', comment: '  ' }, clean, NOW);
    expect(r.ok).toBe(true);
    expect(r.record).toEqual({ id: 'V1', revision: 1, decision: 'accept', comment: null, reviewedAt: NOW.toISOString(), stopped: 'no_issues', openIssueIds: [] });
    expect(r.reviews).toEqual([r.record]);
    expect(r.findings).toEqual([]);
  });

  it('blocks a malformed request and records nothing', () => {
    const r = review([], { revision: 1, decision: 'maybe' }, clean, NOW);
    expect(r.ok).toBe(false);
    expect(r.record).toBeNull();
    expect(new Set(rules(r.findings))).toEqual(new Set([RULES.SCHEMA]));
  });

  it('blocks a decision on a revision that was not drawn', () => {
    expect(rules(review([], { revision: 0, decision: 'accept', comment: '' }, clean, NOW).findings)).toEqual([RULES.NOT_RENDERED]);
    expect(rules(review([], { revision: 1, decision: 'accept', comment: '' }, { ...clean, rendered: false }, NOW).findings)).toEqual([RULES.NOT_RENDERED]);
  });

  it('warns on a reject without comment and on an accept with open issues, but records both', () => {
    const reject = review([], { revision: 2, decision: 'reject', comment: '' }, open, NOW);
    expect(reject.ok).toBe(true);
    expect(rules(reject.findings)).toEqual([RULES.REJECT_NO_COMMENT]);

    const accept = review(reject.reviews, { revision: 2, decision: 'accept', comment: 'CN1 sẽ hỏi Solution Architect sau' }, open, NOW);
    expect(accept.ok).toBe(true);
    expect(accept.record?.openIssueIds).toEqual(['CN1', 'S4']);
    expect(rules(accept.findings)).toEqual([RULES.ACCEPT_WITH_OPEN_ISSUES, RULES.SUPERSEDES]);
  });

  it('does not speak of open issues when the loop settled every one of them, but still says that a loop was cut off', () => {
    const accept = (pkg: ReviewedPackage) => rules(review([], { revision: 2, decision: 'accept', comment: '' }, pkg, NOW).findings);
    expect(accept({ ...open, stopped: 'settled', openIssueIds: [] })).toEqual([]);
    expect(accept({ ...open, stopped: 'blocked', openIssueIds: [] })).toEqual([RULES.ACCEPT_WITH_OPEN_ISSUES]);
    expect(accept({ ...open, stopped: 'no_progress' })).toEqual([RULES.ACCEPT_WITH_OPEN_ISSUES]);
  });

  it('appends without changing earlier records; the latest record holds', () => {
    const first = review([], { revision: 1, decision: 'reject', comment: 'Tách thanh toán ra' }, clean, NOW);
    const frozen = structuredClone(first.reviews);
    const second = review(first.reviews, { revision: 1, decision: 'accept', comment: '' }, clean, NOW);
    expect(first.reviews).toEqual(frozen);
    expect(second.reviews.map((r) => r.id)).toEqual(['V1', 'V2']);
    expect(second.reviews[0]).toEqual(frozen[0]);
    expect(currentDecision(second.reviews, 1)?.id).toBe('V2');
    expect(currentDecision(second.reviews, 0)).toBeNull();
  });
});
