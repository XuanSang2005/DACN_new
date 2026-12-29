import { z } from 'zod';
import { SourceRef } from './workflows.js';

// Output of step 4 (mapping): which step 3 responsibilities carry each requirement
// and each acceptance criterion. Shape only. Ids, componentIds, unmapped and
// coverage are assigned by code; reference checks live in steps/4-mapping/rules.ts.

/** Non-empty and not whitespace-only. */
const Text = z.string().regex(/\S/, { error: 'must not be empty or whitespace-only' });
const Count = z.number().int().min(0);

export const MappingStatus = z.enum(['covered', 'partial', 'not_covered', 'system_wide', 'unknown']);
export type MappingStatus = z.infer<typeof MappingStatus>;

export const MappingRecord = z.strictObject({
  id: Text,
  /** A requirement as a whole, or one of its acceptance criteria. */
  target: SourceRef,
  status: MappingStatus,
  /** Responsibility ids that carry the obligation. */
  primaryResponsibilityIds: z.array(z.string()),
  /** Other responsibility ids the obligation also needs. */
  supportingResponsibilityIds: z.array(z.string()),
  /** Ids of the components owning those responsibilities; derived by code. */
  componentIds: z.array(z.string()),
  /** The part of the obligation no responsibility represents. */
  uncovered: Text.nullable(),
  /** The reviewer changed by hand something this rests on, and it was not judged again since (interactions.ts BEFORE_EDIT). */
  judgedBeforeEdit: z.boolean().optional(),
});
export type MappingRecord = z.infer<typeof MappingRecord>;

export const CoverageSummary = z.strictObject({
  targets: Count,
  mapped: Count,
  unmapped: Count,
  covered: Count,
  partial: Count,
  notCovered: Count,
  systemWide: Count,
  unknown: Count,
  criterionTargets: Count,
  criterionCovered: Count,
});
export type CoverageSummary = z.infer<typeof CoverageSummary>;

export const MappingOutput = z.strictObject({
  mappings: z.array(MappingRecord),
  unmapped: z.array(SourceRef),
  coverage: CoverageSummary,
});
export type MappingOutput = z.infer<typeof MappingOutput>;
