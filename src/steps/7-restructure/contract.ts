import { z } from 'zod';
import type { SystemInput } from '../../contracts/input.js';
import { MappingStatus } from '../../contracts/mapping.js';
import { Basis, ComponentKind, RelationshipMode } from '../../contracts/model.js';
import type { SourceRef } from '../../contracts/workflows.js';

/** Non-empty and not whitespace-only. */
const Text = z.string().regex(/\S/, { error: 'must not be empty or whitespace-only' });

/** Keys the LLM gives the components it adds, so the other changes of the same answer can name them. */
export const NEW_KEYS = ['N1', 'N2', 'N3'] as const;

// Changes as the LLM proposes them, checked one by one after normalize. Ids are
// plain strings here: an unknown one rejects the change or is removed by a rule.

const issueIds = z.array(z.string());

export const LlmNewComponent = z.strictObject({ key: z.string(), name: Text, kind: ComponentKind, purpose: Text, boundaryRationale: Text, reason: Text, issueIds });
/** An operation or a responsibility that moves; code tells which from the id. */
export const LlmMove = z.strictObject({ id: z.string(), toComponentId: z.string(), reason: Text, issueIds });
/** `text`: what the one that stays says afterwards; empty when the LLM wrote none (rules.ts then keeps the original sentences). */
export const LlmMergeResponsibility = z.strictObject({ responsibilityId: z.string(), intoResponsibilityId: z.string(), text: z.string(), issueIds });
export const LlmAddResponsibility = z.strictObject({ componentId: z.string(), text: Text, requirementIds: z.array(z.string()), basis: Basis, reason: Text, issueIds });
export const LlmUpdateRationale = z.strictObject({ componentId: z.string(), boundaryRationale: Text, reason: Text, issueIds });
export const LlmAddRelationship = z.strictObject({ from: z.string(), to: z.string(), capability: Text, requirementIds: z.array(z.string()), basis: Basis, mode: RelationshipMode, rationale: Text, issueIds });
export const LlmDropRelationship = z.strictObject({ relationshipId: z.string(), reason: Text, issueIds });
/** `question` empty: the issue is declined; non-empty: it needs the Solution Architect, and the question goes to the Solution Architect instead of a change. */
export const LlmDecline = z.strictObject({ issueId: z.string(), reason: Text, question: z.string() });

export type LlmNewComponent = z.infer<typeof LlmNewComponent>;
export type LlmMove = z.infer<typeof LlmMove>;
export type LlmMergeResponsibility = z.infer<typeof LlmMergeResponsibility>;
export type LlmAddResponsibility = z.infer<typeof LlmAddResponsibility>;
export type LlmUpdateRationale = z.infer<typeof LlmUpdateRationale>;
export type LlmAddRelationship = z.infer<typeof LlmAddRelationship>;
export type LlmDropRelationship = z.infer<typeof LlmDropRelationship>;
export type LlmDecline = z.infer<typeof LlmDecline>;

/**
 * The lists of the patch answer, in the order code applies them. Removing a
 * component is not a list: code removes a component the pass emptied. Moving
 * an operation and moving a responsibility share one list (code tells them
 * apart by id), which leaves room for dropRelationships. Claude
 * compiles at most 8 such lists into its grammar (9 returned HTTP 400 "The
 * compiled grammar is too large", probe 19/11/2026; enum length did not
 * matter up to 150 values), so a new list must replace one.
 */
export const PATCH_LISTS = ['newComponents', 'moves', 'mergeResponsibilities', 'addResponsibilities', 'updateRationales', 'addRelationships', 'dropRelationships', 'declined'] as const;
export type PatchList = (typeof PATCH_LISTS)[number];

export const LlmMapping = z.strictObject({
  target: z.string(),
  status: MappingStatus,
  primaryResponsibilityIds: z.array(z.string()),
  supportingResponsibilityIds: z.array(z.string()),
  uncovered: Text.nullable(),
});
export type LlmMapping = z.infer<typeof LlmMapping>;

/** The only place the target key format is written: R1 for a requirement, R1#1 for its first acceptance criterion. */
export function targetKey(requirementId: string, criterionIndex: number | null): string {
  return criterionIndex === null ? requirementId : `${requirementId}#${criterionIndex + 1}`;
}

export interface TargetTable {
  keys: string[];
  refs: Map<string, SourceRef>;
}

export function buildTargetTable(input: SystemInput): TargetTable {
  const refs = new Map<string, SourceRef>();
  for (const r of [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints]) {
    refs.set(targetKey(r.id, null), { requirementId: r.id, criterionIndex: null });
    r.acceptance_criteria.forEach((_, index) => refs.set(targetKey(r.id, index), { requirementId: r.id, criterionIndex: index }));
  }
  return { keys: [...refs.keys()], refs };
}

/** An enum of the values; a placeholder when there is none, so the schema stays valid (rules remove it). */
const enumOf = (values: readonly string[]) => z.enum((values.length > 0 ? values : ['(none)']) as [string, ...string[]]);

export interface PatchIds {
  componentIds: readonly string[];
  operationIds: readonly string[];
  responsibilityIds: readonly string[];
  relationshipIds: readonly string[];
  requirementIds: readonly string[];
  issueIds: readonly string[];
}

/**
 * Schema of the patch call. Components are named by their id or by one of NEW_KEYS. `unknown` is offered for basis.
 * An added relationship has no `mode` here: with that one enum more, Claude refuses the schema ("compiled grammar is
 * too large", live run 2026-12-03), so normalize gives it `unknown` (ADR 0005). For the same reason a merge gives its
 * new sentence instead of a reason: the change log's reason is written by code (rules.ts).
 *
 * `onComment`: the pass carries out a comment of the reviewer. Then `addResponsibilities` may also name a responsibility of the
 * model, which is said anew (rules.ts): one enum gets longer, which the provider takes, and there is no list or field more.
 */
export function buildPatchSchema(ids: PatchIds, onComment = false) {
  const component = enumOf([...ids.componentIds, ...NEW_KEYS]);
  const holder = onComment ? enumOf([...ids.componentIds, ...NEW_KEYS, ...ids.responsibilityIds]) : component;
  const existing = enumOf(ids.componentIds);
  const issues = z.array(enumOf(ids.issueIds));
  const requirements = z.array(enumOf(ids.requirementIds));
  return z.strictObject({
    newComponents: z.array(z.strictObject({ key: z.enum(NEW_KEYS), name: z.string(), kind: ComponentKind, purpose: z.string(), boundaryRationale: z.string(), reason: z.string(), issueIds: issues })),
    moves: z.array(z.strictObject({ id: enumOf([...ids.operationIds, ...ids.responsibilityIds]), toComponentId: component, reason: z.string(), issueIds: issues })),
    mergeResponsibilities: z.array(z.strictObject({ responsibilityId: enumOf(ids.responsibilityIds), intoResponsibilityId: enumOf(ids.responsibilityIds), text: z.string(), issueIds: issues })),
    addResponsibilities: z.array(z.strictObject({ componentId: holder, text: z.string(), requirementIds: requirements, basis: Basis, reason: z.string(), issueIds: issues })),
    updateRationales: z.array(z.strictObject({ componentId: existing, boundaryRationale: z.string(), reason: z.string(), issueIds: issues })),
    addRelationships: z.array(
      z.strictObject({ from: component, to: component, capability: z.string(), requirementIds: requirements, basis: Basis, rationale: z.string(), issueIds: issues }),
    ),
    dropRelationships: z.array(z.strictObject({ relationshipId: enumOf(ids.relationshipIds), reason: z.string(), issueIds: issues })),
    declined: z.array(z.strictObject({ issueId: enumOf(ids.issueIds), reason: z.string(), question: z.string() })),
  });
}

/** Schema of the remap call, as in step 4. `unknown` is not offered for status. Both lists must be non-empty. */
export function buildRemapSchema(targetKeys: readonly string[], responsibilityIds: readonly string[]) {
  const id = enumOf(responsibilityIds);
  return z.strictObject({
    mappings: z.array(
      z.strictObject({
        target: enumOf(targetKeys),
        status: MappingStatus.exclude(['unknown']),
        primaryResponsibilityIds: z.array(id),
        supportingResponsibilityIds: z.array(id),
        uncovered: z.string().nullable(),
      }),
    ),
  });
}
