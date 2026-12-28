import type { AtamKind, CheckFamily, IntegrationFinding } from './contract.js';

// Rule IDs of stage 4.7 (integration). Every rule is a design-time fitness function ("an objective
// integrity assessment of some architectural characteristic(s)", Ford, Parsons & Kua, Building Evolutionary
// Architectures, ch. 2). Only STEP13-STALE-QUANTA (and a malformed input) blocks; the rest are for the
// architect to resolve or keep as outstanding (PFR-07).

export const RULES = {
  /** The assembled input does not parse: a pipeline fault. Blocking. */
  SCHEMA: 'STEP13-SCHEMA',
  /** A relationship, store, scenario or mapping names a component that does not exist: that reference is dropped. */
  UNKNOWN_REFERENCE: 'STEP13-UNKNOWN-REFERENCE',

  // Reflexion (Murphy, Notkin & Sullivan, FSE 1995): convergence "expected and found", divergence "found
  // but not expected", absence "expected but not found". Run at model level between two independent sources.
  /** A 4.3 relationship's mode differs from its reviewed 4.5 edge (a mode the model left unknown does not), or a 4.5 edge has no relationship. */
  DIVERGENCE: 'STEP13-DIVERGENCE',
  /** A 4.3 relationship has no reviewed 4.5 edge. */
  ABSENCE: 'STEP13-ABSENCE',

  // Mismatch and coupling.
  /**
   * A sync connector between two quanta with different characteristic profiles: a synchronous call makes the
   * two share operational characteristics for its duration (Richards & Ford 2020, Fundamentals ch. 7,
   * synchronous connascence), so the quanta are coupled at runtime.
   */
  SYNC_CONNASCENCE: 'STEP13-SYNC-CONNASCENCE',
  /** Quanta that call each other synchronously in a cycle (core/graph.ts cycles): none of them can run, deploy or fail alone. */
  SYNC_CYCLE: 'STEP13-SYNC-CYCLE',
  /** A KEEP_SHARED or UNKNOWN store used by several quanta, against the quantum's independent deployability (Hard Parts ch. 2, S73-SHARED-DB). */
  SHARED_STORE_ACROSS_QUANTA: 'STEP13-SHARED-STORE-ACROSS-QUANTA',
  /**
   * A connector whose kind the style at one end does not support, by the conceptual features of Abd-Allah (1996,
   * s.6.3 Table 6; style_features.csv): data transfers and triggering. Architectural mismatch (Garlan, Allen &
   * Ockerbloom 1995) with a suggested bridge: wrapper, mediator, smart connector or negotiated interface.
   */
  STYLE_FEATURE_MISMATCH: 'STEP13-STYLE-FEATURE-MISMATCH',
  /** A note or fail check of compatibility_checks.json for the approved L1|L2 pair, quoted verbatim. */
  STYLE_PAIR_NOTE: 'STEP13-STYLE-PAIR-NOTE',
  /** async + atomic + choreographed: the "Horror Story" saga, an anti-pattern named in Hard Parts ch. 12. */
  HORROR_STORY: 'STEP13-HORROR-STORY',

  // Quality scenarios and obligations, in ATAM vocabulary (Kazman, Klein & Clements, CMU/SEI-2000-TR-004).
  /** A step 5 scenario crosses two or more sync connectors under a response-time NFR: a sensitivity point. */
  SYNC_CHAIN: 'STEP13-SYNC-CHAIN',
  /** A connector under characteristics of two or more different qualities, each on both its ends or from one of its requirements: a trade-off point (one parameter, several quality attributes). */
  TRADEOFF_POINT: 'STEP13-TRADEOFF-POINT',
  /** An NFR or constraint that no quantum carries and that is not a deployment concern (PFR-07 shared constraints). */
  UNASSIGNED_OBLIGATION: 'STEP13-UNASSIGNED-OBLIGATION',
  /** An open Solution Architect question that touches a connector, spans quanta, or has no component on record (system-wide, or needed only later). */
  OPEN_QUESTION: 'STEP13-OPEN-QUESTION',
  /** A connector whose edges are all UNKNOWN: neither sync nor async is known. */
  UNKNOWN_MODE: 'STEP13-UNKNOWN-MODE',
  /** A connector whose relationships and stores have no source requirement. */
  NO_SOURCE_CONNECTOR: 'STEP13-NO-SOURCE-CONNECTOR',

  // Readiness.
  /** No approved 4.6 bundle for these quanta: styles are unknown and the proposal is provisional (PFR-08). */
  NO_APPROVED_STYLE: 'STEP13-NO-APPROVED-STYLE',
  /** The 4.5 selection no longer fits the run (STALE recheck, or groups that do not match the model). Blocking. */
  STALE_QUANTA: 'STEP13-STALE-QUANTA',

  /** PlantUML could not draw system.puml (the pipeline renders it); the result stands without the drawing. */
  RENDER_FAILED: 'STEP13-RENDER-FAILED',

  // The architect's review.
  /** A resolution names a finding that does not exist, or keeps one outstanding without a comment. */
  RESOLUTION_INVALID: 'STEP13-RESOLUTION-INVALID',
  /** A decision that cannot be recorded: blocking findings, unresolved warnings, a missing comment, or a stale result. */
  DECISION_INVALID: 'STEP13-DECISION-INVALID',
} as const;

export interface Draft {
  ruleId: string;
  severity: IntegrationFinding['severity'];
  path: string;
  message: string;
  recordId?: string;
  family: CheckFamily;
  atamKind: AtamKind;
  bridge?: string | null;
  relatedIds?: string[];
}

/** Numbers the drafts F1.. in order; the same input always gives the same ids. */
export function numbered(drafts: readonly Draft[]): IntegrationFinding[] {
  return drafts.map((d, i) => ({
    id: `F${i + 1}`, ruleId: d.ruleId, severity: d.severity, path: d.path, message: d.message,
    ...(d.recordId === undefined ? {} : { recordId: d.recordId }),
    family: d.family, atamKind: d.atamKind, bridge: d.bridge ?? null, relatedIds: d.relatedIds ?? [],
  }));
}
