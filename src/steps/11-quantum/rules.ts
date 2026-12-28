import type { Finding, Severity } from '../../contracts/finding.js';

// Rule IDs of stage 4.5 (quantum identification). Findings never stop the code; `blocking` means the
// stage cannot offer a partition (or the reviewer cannot confirm one) until the input changes.

export const RULES = {
  /** A problem record names a component that does not exist, repeats an id, or links a component to itself: the record is dropped. */
  PROBLEM_REFERENCE: 'STEP11-PROBLEM-REFERENCE',
  /** No partition satisfies the hard constraints: a KEEP_APART pair is joined by a chain of co-location rules. */
  INFEASIBLE: 'STEP11-INFEASIBLE',
  /** Above 11 must-link blocks the search is bounded: the best partition found is not proved optimal. */
  NOT_PROVED: 'STEP11-NOT-PROVED',
  /** EXHAUSTIVE_BLOCKS listed only some of the partitions tied on a frontier vector. */
  FRONTIER_TIES_CAPPED: 'STEP11-FRONTIER-TIES-CAPPED',
  /** An LLM partition is incomplete, repeats or invents a component, breaks a hard constraint or repeats an earlier proposal: it is not scored. */
  PARTITION_DROPPED: 'STEP11-PARTITION-DROPPED',
  /** A kept LLM partition cuts a SYNC dependency or mixes the characteristic sets of SYNC clusters that no dependency inside the quantum joins: scored, ranked after every acceptable one. */
  PARTITION_UNACCEPTABLE: 'STEP11-PARTITION-UNACCEPTABLE',
  /** An LLM partition cites an id that is not in the input: that id is dropped, the partition is kept. */
  PARTITION_EVIDENCE_DROPPED: 'STEP11-PARTITION-EVIDENCE-DROPPED',
  /** An LLM call of the stage is not made: one component, no feasible partition, or every partition already proposed. */
  LLM_SKIPPED: 'STEP11-LLM-SKIPPED',
  /** A count proposal is out of range, repeats an earlier count, or keeps no criterion: dropped. */
  COUNT_PROPOSAL_DROPPED: 'STEP11-COUNT-PROPOSAL-DROPPED',
  /** A criterion cites no Chapter 4 rule or has no assessment: dropped. */
  COUNT_CRITERION_DROPPED: 'STEP11-COUNT-CRITERION-DROPPED',
  /** A criterion cites an id that is not in the input: that id is dropped. */
  COUNT_EVIDENCE_DROPPED: 'STEP11-COUNT-EVIDENCE-DROPPED',
  /** No count proposal is left; only the code's own counts make options. */
  COUNT_NO_PROPOSAL: 'STEP11-COUNT-NO-PROPOSAL',
  /** The guard changed the LLM's count (SYNC-cluster bound, cautious bound, KEEP_APART minimum). */
  COUNT_GUARDED: 'STEP11-COUNT-GUARDED',
  /** A count or its justification contradicts a fact of the input (Studio `count_checks`). */
  COUNT_CHECK: 'STEP11-COUNT-CHECK',
  /** Characteristics first: the characteristic sets need more quanta than a count gives or SYNC allows, or the LLM's analysis disagrees with the code. */
  COUNT_RAISED: 'STEP11-COUNT-RAISED',
  /** The leading partition has another number of quanta once one characteristic is taken off one component: the reviewer should check that label. */
  COUNT_RESTS_ON_LABEL: 'STEP11-COUNT-RESTS-ON-LABEL',
  /** The guard blocks a partition: wrong shape or a broken hard constraint. */
  GUARD_BLOCKED: 'STEP11-GUARD-BLOCKED',
  /** The guard passes a partition with warnings the reviewer must read. */
  GUARD_WARNING: 'STEP11-GUARD-WARNING',
  /** A user interface or store description has no name/kind, repeats one, or names an unknown store: dropped. */
  SURFACE_DROPPED: 'STEP11-SURFACE-DROPPED',
  /** A surface cites a component, actor or id that is not in the input: that reference is dropped, the record is kept. */
  SURFACE_REFERENCE_DROPPED: 'STEP11-SURFACE-REFERENCE-DROPPED',
  /** An interface marked explicit cites no requirement id: it is kept as inferred. */
  SURFACE_INFERRED: 'STEP11-SURFACE-INFERRED',
  /** An interface's kind, basis or call mode is outside its list: the value becomes unknown, the record is kept. */
  SURFACE_UNKNOWN_VALUE: 'STEP11-SURFACE-UNKNOWN-VALUE',
  /** A store is described with an owner, writer or reader outside its members, or not described at all. */
  SURFACE_STORE_CHECK: 'STEP11-SURFACE-STORE-CHECK',
  /** The problem changed after the selection was confirmed. */
  SELECTION_STALE: 'STEP11-SELECTION-STALE',
} as const;

export const finding = (ruleId: string, severity: Severity, path: string, message: string, recordId?: string): Finding =>
  recordId === undefined ? { ruleId, severity, path, message } : { ruleId, severity, path, message, recordId };
