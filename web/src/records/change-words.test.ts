import { describe, expect, it } from 'vitest';
import type { Component, ModelRecords, Relationship, Responsibility } from '../api/types';
import { changeInWords, changesModel, quote } from './change-words';
import { LIBRARY, OPERATIONS } from './model.fixtures';

const componentAs = (id: string, over: Partial<Component>): ModelRecords => ({ ...LIBRARY, components: LIBRARY.components.map((c) => (c.id === id ? { ...c, ...over } : c)) });
const responsibilityAs = (id: string, over: Partial<Responsibility>): ModelRecords =>
  ({ ...LIBRARY, components: LIBRARY.components.map((c) => ({ ...c, responsibilities: c.responsibilities.map((r) => (r.id === id ? { ...r, ...over } : r)) })) });
const dependencyAs = (id: string, over: Partial<Relationship>): ModelRecords => ({ ...LIBRARY, relationships: LIBRARY.relationships.map((r) => (r.id === id ? { ...r, ...over } : r)) });
const words = (kind: string, subjectIds: string[], after: ModelRecords = LIBRARY, before: ModelRecords = LIBRARY) => changeInWords({ kind, subjectIds }, { before, after, operations: OPERATIONS });

describe('changeInWords', () => {
  it('names the record and both components of a move', () => {
    expect(words('move_responsibility', ['C1.R2', 'C3', 'C1'])).toBe('Move “Record the return of a book” from Loan Management to Notice Service');
    expect(words('move_operation', ['OP2', 'C3', 'C1'])).toBe('Move the operation “Return a book” from Loan Management to Notice Service');
    expect(words('move_operation', ['OP4', 'C3'])).toBe('Give the operation “Pay a fine” to Notice Service');
    // Several components held it.
    expect(words('move_operation', ['OP2', 'C2', 'C1', 'C3'])).toBe('Move the operation “Return a book” from Loan Management and Notice Service to Member Access');
  });

  it('components: added, renamed, merged, removed', () => {
    const fines = { ...LIBRARY.components[0]!, id: 'C5', name: 'Fines' };
    const post = { ...fines, id: 'C6', name: 'Post Office', kind: 'external_system' };
    const more = { ...LIBRARY, components: [...LIBRARY.components, fines, post] };
    expect([words('add_component', ['C5'], more), words('add_component', ['C6'], more)]).toEqual(['Add the component Fines', 'Add the external system Post Office']);
    expect(words('edit_component', ['C1'], componentAs('C1', { name: 'Loans' }))).toBe('Rename Loan Management to Loans');
    expect(words('edit_component', ['C1'], componentAs('C1', { purpose: 'Other.' }))).toBe('Reword the purpose of Loan Management');
    expect(words('edit_component', ['C1'], componentAs('C1', { name: 'Loans', purpose: 'Other.' }))).toBe('Rename Loan Management to Loans and reword its purpose');
    const without = { ...LIBRARY, components: LIBRARY.components.filter((c) => c.id !== 'C3') };
    expect([words('merge_component', ['C3', 'C1'], without), words('remove_component', ['C3'], without)]).toEqual(['Merge Notice Service into Loan Management', 'Remove Notice Service']);
    expect(words('update_rationale', ['C1'])).toBe('Give Loan Management another boundary rationale');
  });

  it('a responsibility: added, removed, merged, and each thing that changed in it', () => {
    const more = componentAs('C2', { responsibilities: [{ id: 'C2.R2', text: 'Keep the address of a member.', sourceRequirementIds: [], basis: 'inferred' }] });
    expect(words('add_responsibility', ['C2.R2', 'C2'], more)).toBe('Add to Member Access: “Keep the address of a member”');
    expect(words('remove_responsibility', ['C2.R1', 'C2'], more)).toBe('Remove “Check who a member is” from Member Access');
    expect(words('merge_responsibility', ['C1.R2', 'C1.R1', 'C1'])).toBe('Merge “Record the return of a book” into “Lend a book to a member who has no overdue loan”');
    expect(words('edit_responsibility', ['C1.R3', 'C1'], responsibilityAs('C1.R3', { basis: 'inferred' }))).toBe('Confirm “Block a member with more than three overdue loans” as inferred');
    expect(words('edit_responsibility', ['C2.R1', 'C2'], responsibilityAs('C2.R1', { basis: 'explicit' }))).toBe('Label “Check who a member is” explicit');
    expect(words('edit_responsibility', ['C2.R1', 'C2'], responsibilityAs('C2.R1', { sourceRequirementIds: ['FR-3', 'FR-1'] }))).toBe('Cite FR-3 and FR-1 for “Check who a member is”');
    expect(words('edit_responsibility', ['C1.R2', 'C1'], responsibilityAs('C1.R2', { text: 'Take a book back.', sourceRequirementIds: [], basis: 'inferred' })))
      .toBe('Reword “Record the return of a book” to “Take a book back”, cite no requirement and label it inferred');
  });

  it('a dependency: who needs whom, for what', () => {
    const more = { ...LIBRARY, relationships: [...LIBRARY.relationships, { ...LIBRARY.relationships[0]!, id: 'REL5', from: 'C2', to: 'C3', capability: 'tell a member' }] };
    expect(words('add_relationship', ['REL5', 'C2', 'C3'], more)).toBe('Add a dependency: Member Access needs Notice Service for “tell a member”');
    expect(words('drop_relationship', ['REL1', 'C1', 'C2'], { ...LIBRARY, relationships: [] })).toBe('Drop the dependency of Loan Management on Member Access for “check who borrows”');
    expect(words('edit_relationship', ['REL1', 'C1', 'C2'], dependencyAs('REL1', { capability: 'know the borrower' }))).toBe('Reword the dependency of Loan Management on Member Access to “know the borrower”');
    expect(words('edit_relationship', ['REL3', 'C3', 'C2'], dependencyAs('REL3', { mode: 'sync', basis: 'inferred' })))
      .toBe('Set the mode of the dependency of Notice Service on Member Access to sync and confirm it as inferred');
  });

  it('still says something of a kind it does not know, or of a record that is not there', () => {
    expect(words('split_component', ['C1', 'C9'])).toBe('Split component: Loan Management, C9');
    expect(words('relabel', ['C1.R3', 'REL1', 'OP1'])).toBe('Relabel: “Block a member with more than three overdue loans”, the dependency of Loan Management on Member Access, “Lend a book”');
    // A record that another change of the same revision took out again.
    expect(words('edit_responsibility', ['C9.R9', 'C1'])).toBe('Change C9.R9');
  });
});

describe('changesModel', () => {
  it('leaves out an issue that was declined or became a question', () => {
    expect(['decline', 'ask_ba', 'merge_component'].map((kind) => changesModel({ kind }))).toEqual([false, false, true]);
  });
});

describe('quote', () => {
  it('cuts a long text between two words', () => {
    expect(quote('Limits each administrator to the campaigns of the mandators that they are responsible for.', 40)).toBe('“Limits each administrator to the…”');
    expect(quote('Short.', 40)).toBe('“Short”');
    // One long word has no place to cut at.
    expect(quote('x'.repeat(50), 10)).toBe(`“${'x'.repeat(9)}…”`);
  });
});
