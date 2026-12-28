import { z } from 'zod';
import type { SystemInput } from '../../contracts/input.js';
import { ConcernKind, ScenarioKind, ScenarioStatus } from '../../contracts/interactions.js';
import { Basis, RelationshipMode } from '../../contracts/model.js';
import type { SourceRef } from '../../contracts/workflows.js';

/** Non-empty and not whitespace-only. */
const Text = z.string().regex(/\S/, { error: 'must not be empty or whitespace-only' });

// Records as the LLM proposes them, checked per record after normalize. Ids are
// plain strings here: an unknown one is dropped or removed by a rule, it does not
// reject the record.

export const LlmRelationship = z.strictObject({
  from: z.string(),
  to: z.string(),
  capability: Text,
  operationIds: z.array(z.string()),
  requirementIds: z.array(z.string()),
  basis: Basis,
  mode: RelationshipMode,
  rationale: Text.nullable(),
});
export type LlmRelationship = z.infer<typeof LlmRelationship>;

export const LlmScenario = z.strictObject({
  name: Text,
  workflowId: z.string().nullable(),
  kind: ScenarioKind,
  sources: z.array(z.string()),
  componentIds: z.array(z.string()),
  walkthrough: Text,
  status: ScenarioStatus,
  uncovered: Text.nullable(),
  assumptions: z.array(Text),
});
export type LlmScenario = z.infer<typeof LlmScenario>;

export const LlmConcern = z.strictObject({
  kind: ConcernKind,
  componentIds: z.array(z.string()),
  responsibilityIds: z.array(z.string()),
  requirementIds: z.array(z.string()),
  description: Text,
});
export type LlmConcern = z.infer<typeof LlmConcern>;

// A recheck after a pass of step 7 (ADR 0018) asks about records that exist, so its answers name them.

/** A scenario walked again: the situation stays as it was, only what the walk shows is asked. */
export const LlmRecheckedScenario = LlmScenario.pick({ componentIds: true, walkthrough: true, status: true, uncovered: true, assumptions: true }).extend({ scenarioId: z.string() });
export type LlmRecheckedScenario = z.infer<typeof LlmRecheckedScenario>;

/** A concern that still holds, or a new one that a change of the pass caused (null). */
export const LlmRecheckedConcern = LlmConcern.extend({ concernId: z.string().nullable() });
export type LlmRecheckedConcern = z.infer<typeof LlmRecheckedConcern>;

/** The mode of one relationship that step 7 added without one. */
export const LlmMode = z.strictObject({
  relationshipId: z.string(),
  mode: RelationshipMode,
});
export type LlmMode = z.infer<typeof LlmMode>;

/** The only place the source key format is written: R1 for a requirement, R1#1 for its first acceptance criterion. */
export function sourceKey(requirementId: string, criterionIndex: number | null): string {
  return criterionIndex === null ? requirementId : `${requirementId}#${criterionIndex + 1}`;
}

export interface SourceTable {
  keys: string[];
  refs: Map<string, SourceRef>;
}

/** Keys a scenario may cite, generated from the input; a key is turned back into a SourceRef only through `refs`. */
export function buildSourceTable(input: SystemInput): SourceTable {
  const refs = new Map<string, SourceRef>();
  const add = (requirementId: string, criterionIndex: number | null) => {
    const key = sourceKey(requirementId, criterionIndex);
    if (!refs.has(key)) refs.set(key, { requirementId, criterionIndex });
  };
  for (const r of [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints]) {
    add(r.id, null);
    r.acceptance_criteria.forEach((_, index) => add(r.id, index));
  }
  return { keys: [...refs.keys()], refs };
}

const enumOf = (values: readonly string[]) => z.enum(values as [string, ...string[]]);

/**
 * Offered in place of null in an id enum: a nullable enum (`type: [string, null]`
 * with null in the enum) is rejected by some providers (Claude, HTTP 400).
 * normalize.ts turns it back into null.
 */
export const NO_ID = 'none';

/** Schema of the relationships call. Both lists must be non-empty; `unknown` is offered for basis (an interaction that needs the Solution Architect) and for mode (the input does not show whether the caller waits). */
export function buildRelationshipsSchema(componentIds: readonly string[], operationIds: readonly string[], requirementIds: readonly string[]) {
  return z.strictObject({
    relationships: z.array(
      z.strictObject({
        from: enumOf(componentIds),
        to: enumOf(componentIds),
        capability: z.string(),
        operationIds: z.array(enumOf(operationIds)),
        requirementIds: z.array(enumOf(requirementIds)),
        basis: Basis,
        mode: RelationshipMode,
        rationale: z.string(),
      }),
    ),
  });
}

/** Schema of the modes call: the given relationships and nothing but their mode. `relationshipIds` must be non-empty. */
export function buildModesSchema(relationshipIds: readonly string[]) {
  return z.strictObject({
    modes: z.array(z.strictObject({ relationshipId: enumOf(relationshipIds), mode: RelationshipMode })),
  });
}

/** Schema of the scenarios call. `unknown` is not offered for kind and status. workflowIds may be empty. */
export function buildScenariosSchema(workflowIds: readonly string[], sourceKeys: readonly string[], componentIds: readonly string[]) {
  return z.strictObject({
    scenarios: z.array(
      z.strictObject({
        name: z.string(),
        // NO_ID stands for null, so the enum is never empty and never nullable.
        workflowId: enumOf([...workflowIds, NO_ID]),
        kind: ScenarioKind.exclude(['unknown']),
        sources: z.array(enumOf(sourceKeys)),
        componentIds: z.array(enumOf(componentIds)),
        walkthrough: z.string(),
        status: ScenarioStatus.exclude(['unknown']),
        uncovered: z.string().nullable(),
        assumptions: z.array(z.string()),
      }),
    ),
  });
}

/** Schema of the scenarios call on a recheck: one record per scenario to walk again. Both lists must be non-empty. */
export function buildRecheckedScenariosSchema(scenarioIds: readonly string[], componentIds: readonly string[]) {
  return z.strictObject({
    scenarios: z.array(
      z.strictObject({
        scenarioId: enumOf(scenarioIds),
        componentIds: z.array(enumOf(componentIds)),
        walkthrough: z.string(),
        status: ScenarioStatus.exclude(['unknown']),
        uncovered: z.string().nullable(),
        assumptions: z.array(z.string()),
      }),
    ),
  });
}

const concernFields = (componentIds: readonly string[], responsibilityIds: readonly string[], requirementIds: readonly string[]) => ({
  kind: ConcernKind.exclude(['unknown']),
  componentIds: z.array(enumOf(componentIds)),
  responsibilityIds: z.array(enumOf(responsibilityIds)),
  requirementIds: z.array(enumOf(requirementIds)),
  description: z.string(),
});

/** Schema of the concerns call. `unknown` is not offered for kind. All three lists must be non-empty. */
export function buildConcernsSchema(componentIds: readonly string[], responsibilityIds: readonly string[], requirementIds: readonly string[]) {
  return z.strictObject({ concerns: z.array(z.strictObject(concernFields(componentIds, responsibilityIds, requirementIds))) });
}

/** Schema of the concerns call on a recheck: `concernIds` are the concerns to check again (may be empty), NO_ID a new one. */
export function buildRecheckedConcernsSchema(concernIds: readonly string[], componentIds: readonly string[], responsibilityIds: readonly string[], requirementIds: readonly string[]) {
  return z.strictObject({
    concerns: z.array(z.strictObject({ concernId: enumOf([...concernIds, NO_ID]), ...concernFields(componentIds, responsibilityIds, requirementIds) })),
  });
}
