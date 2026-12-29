import { createElement } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ReviewerEdit } from '../../api/types';
import { REVISE, revised } from '../../pipeline/track.fixtures';
import { LIBRARY, OPERATIONS } from '../../records/model.fixtures';
import { onRun, textOf } from '../../run/draw.fixtures';
import { modelDraftOf } from '../../run/model-draft';
import { dropAllDrafts, saveDraft } from '../../run/saved-draft';
import type { ModelDraft } from './draft';
import { Editor } from './Editor';
import { panelsOf, useFormValues } from './useOpenForm';

const run = { ...revised, model: { ...revised.model!, ...LIBRARY } };
const editor = (base = LIBRARY, detail = run) => onRun(detail, createElement(Editor, { head: null, base, revision: 2, operations: OPERATIONS, onSaved: () => undefined }));
const drafted = (base: number, ...edits: ReviewerEdit[]) => keep({ base, edits: edits.map((edit, i) => ({ n: i + 1, edit })) });
const keep = (draft: Partial<ModelDraft>) => saveDraft(modelDraftOf('clinic', 'r1'), '1', { base: 2, edits: [], note: '', ...draft });
const RENAME = { n: 1, edit: { op: 'edit_component', componentId: 'C1', name: 'Loans', purpose: null } } as const;

beforeEach(() => dropAllDrafts());

describe('the model editor', () => {
  it('shows a component with everything it holds, in words, and what needs the person: an unknown record to confirm', () => {
    const html = editor();
    const said = textOf(html);
    expect(said).toContain('3 responsibilities');
    expect(said).toContain('2 operations');
    expect(said).toContain('It needs Member Access : check who borrows sync');
    expect(html.match(/aria-label="Confirm[^"]*"/g)).toEqual(['aria-label="Confirm: Block a member with more than three overdue loans."']);
    expect(said).toContain('It still holds 2 operations: move them first, or merge the component.');
    expect(said).toContain('No changes yet.');
  });

  it('lists the changes of a draft from before the page was loaded, and shows the model with them', () => {
    drafted(2, { op: 'move_responsibility', responsibilityId: 'C1.R2', to: 'C2' }, { op: 'merge_component', componentId: 'C3', into: 'C1' });
    const html = editor();
    const said = textOf(html);
    expect(said).toContain('Changes in this draft 2');
    expect(said).toContain('1 Move “Record the return of a book” from Loan Management to Member Access Undo');
    expect(said).toContain('2 Merge Notice Service into Loan Management 1 operation and 1 responsibility go along.');
    expect(said).toContain('2 changes in this draft. Not saved yet: revision 2 is as it was. Save as revision 3');
    expect(html).not.toContain('Notice Service</span>');
    expect(said).toContain('Remind a member before a loan ends. changed');
  });

  it('a draft that was made on another revision: says what of it still fits, and changes nothing before it is told to', () => {
    drafted(1, { op: 'edit_component', componentId: 'C1', name: 'Loans', purpose: null }, { op: 'drop_relationship', relationshipId: 'REL9' });
    const said = textOf(editor());
    expect(said).toContain('You made this draft on revision 1; the run is now at revision 2. An made this revision by hand from revision 1: Access control stands alone. 1 change no longer fits it.');
    expect(said).toContain('Use the other 1 on revision 2 Discard the draft');
    expect(said).not.toContain('Save as revision');
  });

  it('comes back to the component and the form that were on screen, with what was typed in it', () => {
    const typed = { '+responsibility C2': { componentId: 'C2', text: 'Keep the address of a member.', sourceRequirementIds: ['FR-3'], basis: 'inferred' } };
    keep({ edits: [RENAME], picked: 'C2', open: '+responsibility C2', typed });
    const html = editor();
    expect(html).toMatch(/<form aria-label="Add a responsibility to Member Access"/);
    expect(html).toContain('Keep the address of a member.</textarea>');
    expect(textOf(html)).toContain('1 change in this draft. A form is still open: add it to the draft or cancel it.');
    // On another component it is not in the way, but nothing is saved without it either.
    keep({ edits: [RENAME], picked: 'C1', open: '+responsibility C2', typed });
    const elsewhere = editor();
    expect(elsewhere).not.toContain('<form');
    expect(textOf(elsewhere)).toContain('What you typed on Member Access is not in the draft: add it or cancel it. Open it');
    expect(elsewhere).toMatch(/<button[^>]*disabled=""[^>]*>Save as revision 3/);
  });

  it('what was typed about a record that is gone keeps nothing waiting', () => {
    keep({ edits: [RENAME], open: 'C9.R1', typed: { 'C9.R1': { text: 'x' }, '+dependency C9': { capability: 'x' } } });
    expect(textOf(editor())).toContain('1 change in this draft. Not saved yet: revision 2 is as it was.');
  });

  it('keeps of a form only what differs from the record, and knows on which components it stands', () => {
    const kept: [string, object | undefined][] = [];
    const [values, change] = useFormValues({ typed: () => undefined, type: (name, value) => void kept.push([name, value]) }, 'C1', { name: 'Loans', purpose: 'p' });
    expect(values).toEqual({ name: 'Loans', purpose: 'p' });
    change({ name: 'Loan' });
    change({ name: 'Loans' });
    expect(kept).toEqual([['C1', { name: 'Loan', purpose: 'p' }], ['C1', undefined]]);
    expect(['C1', 'C1.R2', 'OP3', 'REL1', '+dependency C2', '+component', 'C9'].map((name) => panelsOf(LIBRARY, name))).toEqual([['C1'], ['C1'], ['C3'], ['C1', 'C2'], ['C2'], [], []]);
  });

  it('an operation two components hold can be moved from either of them', () => {
    const shared = { ...LIBRARY, components: LIBRARY.components.map((c) => (c.id === 'C1' ? { ...c, operationIds: ['OP1', 'OP3'] } : c)) };
    expect(textOf(editor(shared))).toContain('Remind a member Also in Notice Service. Move');
    expect(textOf(editor({ ...shared, components: [shared.components[2]!, shared.components[0]!] }))).toContain('Remind a member Also in Loan Management. Move');
    keep({ picked: 'C3', open: 'OP3' });
    expect(textOf(editor(shared))).toContain('Loan Management has it too. Moved, it is in the chosen component only.');
  });

  it('an external system has no operations to give or take', () => {
    expect(textOf(editor({ ...LIBRARY, components: LIBRARY.components.slice(3) }))).not.toContain('operation');
  });

  it('waits with saving while a comment is made into the next revision, and says what becomes of the draft', () => {
    drafted(2, { op: 'edit_component', componentId: 'C1', name: 'Loans', purpose: null });
    const html = editor(LIBRARY, { ...run, state: 'running', job: REVISE });
    expect(textOf(html)).toContain('1 change in this draft. Revision 3 is being made from a comment. Once it is there, you can take this draft over to it.');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save as revision 3/);
  });
});
