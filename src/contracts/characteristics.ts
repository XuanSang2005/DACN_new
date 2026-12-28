import { z } from 'zod';
import { Priority } from './input.js';

// Output of step 6 (characteristics, report 4.3.5): the quality needs behind the
// requirements, at the level of the step 2 operations, and the boundary changes
// they may justify. Shape only. Step 6 proposes; step 7 applies. Ids and every
// derived field are assigned by code; reference checks live in steps/6-characteristics/rules.ts.

/** Non-empty and not whitespace-only. */
const Text = z.string().regex(/\S/, { error: 'must not be empty or whitespace-only' });

export const QualityKind = z.enum([
  'performance',
  'scalability',
  'availability',
  'reliability',
  'security',
  'privacy',
  'data_integrity',
  'auditability',
  'modifiability',
  'testability',
  'simplicity',
  'interoperability',
  'deployment',
  'other',
  'unknown',
]);
export type QualityKind = z.infer<typeof QualityKind>;

export const CharacteristicRecord = z.strictObject({
  id: Text,
  quality: QualityKind,
  /** Short label, e.g. "p95 response time". */
  name: Text,
  sourceRequirementIds: z.array(z.string()),
  /** Step 2 operations whose needs it describes; empty when it concerns the system as a whole. */
  operationIds: z.array(z.string()),
  /** Derived: components holding those operations. */
  componentIds: z.array(z.string()),
  /** Derived: the highest priority among the source requirements; null when none is given. */
  priority: Priority.nullable(),
  /** The expected response and how it is assessed. */
  goal: Text,
  /** Operating conditions (load, period, environment) the goal holds under. */
  conditions: Text.nullable(),
  /** Whether meeting it affects component boundaries, dependencies or coordination. */
  architectural: z.boolean(),
  /** Why it does or does not affect them. */
  effect: Text,
  /** How meeting it can be verified later. */
  verification: Text.nullable(),
  /** A question for the Solution Architect when a goal or condition this analysis needs is missing. */
  question: Text.nullable(),
});
export type CharacteristicRecord = z.infer<typeof CharacteristicRecord>;

export const BoundaryProposal = z.strictObject({
  id: Text,
  /** The component the operations leave. */
  componentId: z.string(),
  /** The operations that move. */
  operationIds: z.array(z.string()),
  /** The existing component they move to; null for a new component (a split). */
  targetComponentId: z.string().nullable(),
  /** The architectural characteristics whose differing needs justify the move. */
  characteristicIds: z.array(z.string()),
  /** Why the needs of the moving operations differ from those that stay. */
  reason: Text,
  /** How the new boundary could help. */
  benefit: Text,
  /** Costs compared with keeping them together: dependencies, data freshness, coordination, rules. */
  tradeoffs: z.array(Text),
  assumptions: z.array(Text),
});
export type BoundaryProposal = z.infer<typeof BoundaryProposal>;

export const CharacteristicsOutput = z.strictObject({
  characteristics: z.array(CharacteristicRecord),
  proposals: z.array(BoundaryProposal),
});
export type CharacteristicsOutput = z.infer<typeof CharacteristicsOutput>;
