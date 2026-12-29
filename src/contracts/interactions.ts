import { z } from 'zod';
import { Relationship } from './model.js';
import { SourceRef } from './workflows.js';

// Output of step 5 (interactions, report 4.3.4): the dependencies between the
// step 3 components, a walkthrough of representative scenarios, and concerns
// about responsibilities and boundaries. Shape only. Ids and every derived
// field are assigned by code; reference checks live in steps/5-interactions/rules.ts.
// Interfaces (provided / required capabilities) are not stored: they are the
// incoming and outgoing relationships of a component.

/** Non-empty and not whitespace-only. */
const Text = z.string().regex(/\S/, { error: 'must not be empty or whitespace-only' });

/**
 * What is said of a scenario, a concern or a mapping with `judgedBeforeEdit`: the reviewer changed by hand something it
 * rests on, which asks no model (ADR 0023). The next pass that does ask one judges it again.
 */
export const BEFORE_EDIT = 'Not judged again since the reviewer changed the model by hand.';

export const InteractionRecord = Relationship.extend({
  /** Step 2 operations the dependency serves. May be empty. */
  operationIds: z.array(z.string()),
  /** Derived: the workflows listing one of those operations. */
  workflowIds: z.array(z.string()),
});
export type InteractionRecord = z.infer<typeof InteractionRecord>;

export const ScenarioKind = z.enum(['normal', 'exception', 'unknown']);
export type ScenarioKind = z.infer<typeof ScenarioKind>;

export const ScenarioStatus = z.enum(['covered', 'partial', 'not_covered', 'unknown']);
export type ScenarioStatus = z.infer<typeof ScenarioStatus>;

export const ScenarioRecord = z.strictObject({
  id: Text,
  name: Text,
  /** The step 2 workflow walked through; null when the scenario comes from a requirement or rule alone. */
  workflowId: z.string().nullable(),
  kind: ScenarioKind,
  sources: z.array(SourceRef),
  /** Components that take part, in the order they act. */
  componentIds: z.array(z.string()),
  /** Derived: kept relationships whose two ends both take part. */
  relationshipIds: z.array(z.string()),
  /** How the components handle the scenario, in a few sentences. */
  walkthrough: Text,
  /** Whether the responsibilities and dependencies handle the whole scenario. */
  status: ScenarioStatus,
  /** What no responsibility or dependency handles. */
  uncovered: Text.nullable(),
  /** Facts the walkthrough assumed that the input does not state; for review, not confirmed requirements. */
  assumptions: z.array(Text),
  judgedBeforeEdit: z.boolean().optional(),
});
export type ScenarioRecord = z.infer<typeof ScenarioRecord>;

export const ConcernKind = z.enum(['missing_responsibility', 'overlapping_responsibility', 'too_broad', 'too_narrow', 'missing_interaction', 'unknown']);
export type ConcernKind = z.infer<typeof ConcernKind>;

export const ConcernRecord = z.strictObject({
  id: Text,
  kind: ConcernKind,
  /** The components concerned; code adds the owners of responsibilityIds. May be empty. */
  componentIds: z.array(z.string()),
  responsibilityIds: z.array(z.string()),
  sourceRequirementIds: z.array(z.string()),
  description: Text,
  judgedBeforeEdit: z.boolean().optional(),
});
export type ConcernRecord = z.infer<typeof ConcernRecord>;

export const InteractionsOutput = z.strictObject({
  relationships: z.array(InteractionRecord),
  scenarios: z.array(ScenarioRecord),
  concerns: z.array(ConcernRecord),
});
export type InteractionsOutput = z.infer<typeof InteractionsOutput>;
