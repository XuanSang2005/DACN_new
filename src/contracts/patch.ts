import { z } from 'zod';
import { Basis, ComponentKind, RelationshipMode } from './model.js';

// Patch operations on the component model, as core/patch.ts applies them.
// Never sent to the LLM. Ids of new components, responsibilities and
// relationships are assigned by the applier, not given here.

/** Non-empty and not whitespace-only. */
const Text = z.string().regex(/\S/, { error: 'must not be empty or whitespace-only' });

export const PatchOp = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('add_component'), id: Text, name: Text, kind: ComponentKind, purpose: Text, boundaryRationale: z.string().nullable() }),
  z.strictObject({ op: z.literal('move_operation'), operationId: Text, to: Text }),
  z.strictObject({ op: z.literal('move_responsibility'), responsibilityId: Text, to: Text }),
  /** The two become one: `responsibilityId` goes; `into` stays, says `text` and rests on the requirements of both. */
  z.strictObject({ op: z.literal('merge_responsibility'), responsibilityId: Text, into: Text, text: Text }),
  z.strictObject({ op: z.literal('add_responsibility'), componentId: Text, text: Text, sourceRequirementIds: z.array(z.string()), basis: Basis }),
  z.strictObject({ op: z.literal('update_rationale'), componentId: Text, boundaryRationale: Text }),
  z.strictObject({ op: z.literal('remove_component'), componentId: Text }),
  z.strictObject({ op: z.literal('drop_relationship'), relationshipId: Text }),
  z.strictObject({
    op: z.literal('add_relationship'),
    from: Text,
    to: Text,
    capability: Text,
    sourceRequirementIds: z.array(z.string()),
    basis: Basis,
    mode: RelationshipMode,
    rationale: z.string().nullable(),
  }),
]);
export type PatchOp = z.infer<typeof PatchOp>;

export const RejectReason = z.enum(['unknown_component', 'unknown_operation', 'unknown_responsibility', 'duplicate_id', 'already_there', 'not_empty', 'self_dependency', 'duplicate_pair', 'same_responsibility', 'unknown_relationship']);
export type RejectReason = z.infer<typeof RejectReason>;

export const PatchOutcome = z.discriminatedUnion('status', [
  /** subjectIds: what the op created or touched, the subject first; removing a component also lists the relationships it dropped. */
  z.strictObject({ status: z.literal('applied'), subjectIds: z.array(z.string()), droppedRelationshipIds: z.array(z.string()) }),
  z.strictObject({ status: z.literal('rejected'), reason: RejectReason }),
]);
export type PatchOutcome = z.infer<typeof PatchOutcome>;
