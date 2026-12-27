import { z } from 'zod';
import { Basis } from './model.js';

// Output of step 2 (workflows): operations, the data they touch, the rules
// they keep, and light workflows. Shape only. Ids are assigned by code and
// every reverse relation (readBy, writtenBy, operationIds, workflowIds) is
// derived from the forward one; reference checks live in steps/2-workflows/rules.ts.

/** Non-empty and not whitespace-only. */
const Text = z.string().regex(/\S/, { error: 'must not be empty or whitespace-only' });

/** Actor of behaviour the system starts by itself; not an external actor. */
export const SYSTEM_ACTOR = 'system';

export const SourceRef = z.strictObject({
  requirementId: z.string(),
  /** 0-based index into that requirement's acceptance_criteria; null = the requirement as a whole. */
  criterionIndex: z.number().int().min(0).nullable(),
});
export type SourceRef = z.infer<typeof SourceRef>;

export const OperationRecord = z.strictObject({
  id: Text,
  name: Text,
  /** Names of input actors and/or SYSTEM_ACTOR. May be empty when the input does not say who performs it. */
  actors: z.array(z.string()),
  sources: z.array(SourceRef),
  /** Data ids. */
  reads: z.array(z.string()),
  /** Data ids. */
  writes: z.array(z.string()),
  ruleIds: z.array(z.string()),
  /** Derived: the workflows that list this operation. */
  workflowIds: z.array(z.string()),
  basis: Basis,
});
export type OperationRecord = z.infer<typeof OperationRecord>;

/**
 * Store policy of a data item (extends report Table 4.3), for the style stage (4.6). Business consistency only:
 * - keep_shared: a business rule requires every operation that reads or changes the data to act on one
 *   consistent, current version at the moment it acts (e.g. "a slot has at most one confirmed booking").
 * - splittable: no rule needs that; its uses may be kept apart or see a slightly older version.
 * - unknown: the input does not show it, or only an assumed answer calls for one current version.
 */
export const DataPolicy = z.enum(['keep_shared', 'splittable', 'unknown']);
export type DataPolicy = z.infer<typeof DataPolicy>;

export const DataRecord = z.strictObject({
  id: Text,
  name: Text,
  /** Derived: operations that read it. */
  readBy: z.array(z.string()),
  /** Derived: operations that write it. */
  writtenBy: z.array(z.string()),
  /** Judged by the LLM in the data-policy call. Default: outputs stored before the field existed read as unknown. */
  policy: DataPolicy.default('unknown'),
  /** One short sentence, also why the policy is unknown (the assumed answer that would keep it shared); null when no reason was given. */
  policyReason: z.string().nullable().default(null),
});
export type DataRecord = z.infer<typeof DataRecord>;

export const RuleRecord = z.strictObject({
  id: Text,
  text: Text,
  /** Derived: operations that state it. */
  operationIds: z.array(z.string()),
});
export type RuleRecord = z.infer<typeof RuleRecord>;

export const WorkflowRecord = z.strictObject({
  id: Text,
  name: Text,
  /** In the order they happen. */
  operationIds: z.array(z.string()),
  steps: z.array(z.string()),
  conditions: z.array(z.string()),
  exceptions: z.array(z.string()),
  sources: z.array(SourceRef),
});
export type WorkflowRecord = z.infer<typeof WorkflowRecord>;

export const WorkflowAnalysis = z.strictObject({
  operations: z.array(OperationRecord),
  data: z.array(DataRecord),
  rules: z.array(RuleRecord),
  workflows: z.array(WorkflowRecord),
});
export type WorkflowAnalysis = z.infer<typeof WorkflowAnalysis>;
