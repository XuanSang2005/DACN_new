import type { Finding, Severity } from '../../contracts/finding.js';

// Rule IDs of stage 4.6 (style selection). The engine's flags (report "Flags" table) keep their
// names on the records and become findings with the same name under STEP12-.

export const RULES = {
  /** The quantum profile, review answers or decision does not parse. Blocking. */
  SCHEMA: 'STEP12-SCHEMA',
  /** An edge, store or must-link names a quantum that does not exist: the record is dropped. A gap keeps its effect; only the bad reference is dropped. */
  UNKNOWN_QUANTUM: 'STEP12-UNKNOWN-QUANTUM',
  /** Two quanta share an id: the later one is dropped. */
  DUPLICATE_QUANTUM: 'STEP12-DUPLICATE-QUANTUM',
  /** S1.3: a blocking gap; the run is INCOMPATIBLE. */
  BLOCKING_GAP: 'STEP12-BLOCKING-GAP',
  /**
   * A quantum has no characteristic any source rates; it gets no L2 recommendation. Blocking when the
   * system scope has none: every style would score the same, so the result is INCOMPATIBLE.
   */
  INSUFFICIENT_EVIDENCE: 'STEP12-INSUFFICIENT-EVIDENCE',
  /**
   * Sources rate the style ranked first on less than E25 of the system weight (ADR 0021): the result is
   * NOT_ENOUGH_EVIDENCE, a ranking without a recommendation. Decision: a bundle of such a result was approved.
   */
  NOT_ENOUGH_EVIDENCE: 'STEP12-NOT-ENOUGH-EVIDENCE',
  /** No source rates this characteristic for the styles the scope chooses from, so it scores 0.5 for each. The weight stays. */
  UNKNOWN_CHARACTERISTIC: 'STEP12-UNKNOWN-CHARACTERISTIC',
  /** The hand-off weights of a quantum do not sum to 1 (Gate B requires it); they are rescaled to sum 1. */
  WEIGHTS_NOT_NORMALISED: 'STEP12-WEIGHTS-NOT-NORMALISED',
  /** S1.2: a deployment-unit constraint under review only warns. */
  CONSTRAINT_UNDER_REVIEW: 'STEP12-CONSTRAINT-UNDER-REVIEW',
  /** S2: a style was vetoed by 1★ on a must-have characteristic. */
  VETO: 'STEP12-VETO',
  /** S2: weighted coverage by book rows is below E5, so S2 removed nothing but vetoes. */
  S2_ADVISORY: 'STEP12-S2-ADVISORY',
  /** No L1 style is left after S1–S2. Blocking. */
  NO_CANDIDATE: 'STEP12-NO-CANDIDATE',
  /** The first bundle leads the next by less than NO_WINNER (rank.ts): the order of the bundles that close to it is not a recommendation. */
  NO_CLEAR_WINNER: 'STEP12-NO-CLEAR-WINNER',
  /** No admissible L2 style for a quantum under one L1 style. */
  NO_L2: 'STEP12-NO-L2',
  /** ADR 0011: no admissible style combination for one scope at one level of a plan. */
  NO_COMBINATION: 'STEP12-NO-COMBINATION',
  /** ADR 0011: the intra-level pair affinity is derived from the nesting table, not a sourced table. */
  AFFINITY_PLACEHOLDER: 'STEP12-AFFINITY-PLACEHOLDER',
  /** Data that is a placeholder (D2) took part in the scores. */
  PLACEHOLDER_DATA: 'STEP12-PLACEHOLDER-DATA',
  /** A practice guideline precondition fired for a style that is still a candidate. */
  PRECONDITION: 'STEP12-PRECONDITION',
  LOW_EVIDENCE: 'STEP12-LOW-EVIDENCE',
  TOSS_UP: 'STEP12-TOSS-UP',
  L2_TOSS_UP: 'STEP12-L2-TOSS-UP',
  WEAK_COMPAT: 'STEP12-WEAK-COMPAT',
  LOW_FIT: 'STEP12-LOW-FIT',
  SYNC_UNDER_EDA: 'STEP12-SYNC-UNDER-EDA',
  EVENTUAL_ON_ATOMIC: 'STEP12-EVENTUAL-ON-ATOMIC',
  L2_STYLE_UNSUPPORTED_BY_STRUCTURE: 'STEP12-L2-STYLE-UNSUPPORTED-BY-STRUCTURE',
  /** L2-V: an answer names a pair that is not on any card; it is ignored. */
  REVIEW_UNKNOWN_CARD: 'STEP12-REVIEW-UNKNOWN-CARD',
  /** L2-V: the answer differs from the system's view but has no explanation. */
  REVIEW_NO_EXPLANATION: 'STEP12-REVIEW-NO-EXPLANATION',
  /** L2-V: the alternative the architect picked is not admissible; the computed choice stays. */
  REVIEW_BAD_ALTERNATIVE: 'STEP12-REVIEW-BAD-ALTERNATIVE',
  /** L2-V: the answer is about an L2 style the card does not propose; it is ignored. */
  REVIEW_WRONG_STYLE: 'STEP12-REVIEW-WRONG-STYLE',
  /** L2-V: two answers name the same card; the later one counts. */
  REVIEW_DUPLICATE: 'STEP12-REVIEW-DUPLICATE',
  /** L2-V: required cards are still unanswered. */
  REQUIRED_CARDS_OPEN: 'STEP12-REQUIRED-CARDS-OPEN',
  /** Decision: an approval must name one of the bundles of the result; an INCOMPATIBLE one has none. Blocking. */
  DECISION_INVALID: 'STEP12-DECISION-INVALID',
  /** Decision: a rejection without a comment. */
  REJECT_NO_COMMENT: 'STEP12-REJECT-NO-COMMENT',
} as const;

/** Severity of each engine flag when it becomes a finding. */
export const FLAG_SEVERITY: Record<string, Severity> = {
  LOW_EVIDENCE: 'warning',
  TOSS_UP: 'warning',
  L2_TOSS_UP: 'warning',
  WEAK_COMPAT: 'warning',
  LOW_FIT: 'warning',
  SYNC_UNDER_EDA: 'warning',
  EVENTUAL_ON_ATOMIC: 'warning',
  L2_STYLE_UNSUPPORTED_BY_STRUCTURE: 'warning',
};

export function flagFinding(flag: string, path: string, message: string, recordId: string): Finding {
  const ruleId = (RULES as Record<string, string>)[flag] ?? `STEP12-${flag.replaceAll('_', '-')}`;
  return { ruleId, severity: FLAG_SEVERITY[flag] ?? 'info', path, message, recordId };
}

export const finding = (ruleId: string, severity: Severity, path: string, message: string, recordId?: string): Finding =>
  recordId === undefined ? { ruleId, severity, path, message } : { ruleId, severity, path, message, recordId };
