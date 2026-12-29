import type { Basis, Component, ModelRecords, Relationship, RelationshipMode } from '../api/types';

// A small hand-written model of a library that lends books, for the tests of what changes a model.

const responsibility = (id: string, text: string, sourceRequirementIds: string[], basis: Basis) => ({ id, text, sourceRequirementIds, basis });
const component = (id: string, name: string, operationIds: string[], responsibilities: Component['responsibilities'], kind = 'component'): Component =>
  ({ id, name, kind, purpose: `What ${name} is for.`, responsibilities, boundaryRationale: null, operationIds });
const dependency = (id: string, from: string, to: string, capability: string, basis: Basis, mode: RelationshipMode, sourceRequirementIds: string[]): Relationship =>
  ({ id, from, to, capability, sourceRequirementIds, basis, mode, rationale: null, operationIds: [], workflowIds: [] });

export const LIBRARY: ModelRecords = {
  components: [
    component('C1', 'Loan Management', ['OP1', 'OP2'], [
      responsibility('C1.R1', 'Lend a book to a member who has no overdue loan.', ['FR-1'], 'explicit'),
      responsibility('C1.R2', 'Record the return of a book.', ['FR-2'], 'explicit'),
      responsibility('C1.R3', 'Block a member with more than three overdue loans.', ['FR-1'], 'unknown'),
    ]),
    component('C2', 'Member Access', [], [responsibility('C2.R1', 'Check who a member is.', ['FR-3'], 'inferred')]),
    component('C3', 'Notice Service', ['OP3'], [responsibility('C3.R1', 'Remind a member before a loan ends.', ['FR-4'], 'explicit')]),
    component('C4', 'Payment Provider', [], [responsibility('C4.R1', 'Takes the payment of a fine.', ['FR-5'], 'inferred')], 'external_system'),
  ],
  relationships: [
    dependency('REL1', 'C1', 'C2', 'check who borrows', 'inferred', 'sync', ['FR-3']),
    dependency('REL2', 'C1', 'C3', 'send a reminder', 'explicit', 'async', ['FR-4']),
    dependency('REL3', 'C3', 'C2', 'address of a member', 'unknown', 'unknown', []),
    dependency('REL4', 'C1', 'C4', 'payment of a fine', 'explicit', 'unknown', ['FR-5']),
  ],
};

export const OPERATIONS: ReadonlyMap<string, string> = new Map([['OP1', 'Lend a book'], ['OP2', 'Return a book'], ['OP3', 'Remind a member'], ['OP4', 'Pay a fine']]);
