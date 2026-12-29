import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { validateInput } from '../../../../src/steps/0-input/step';
import { dropAllDrafts, saveDraft } from '../../run/saved-draft';
import { addRow, changeRow } from './form';
import { blankDraft, type FormDraft, madeInto } from './form-draft';
import { InputCheck } from './InputCheck';
import { NewRunScreen } from './NewRunScreen';
import { TEMPLATE } from './template';

// What the screen says, drawn once without a browser: nothing is loaded and nothing is clicked.

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const nothing = async () => undefined;
const screen = () => renderToStaticMarkup(createElement(NewRunScreen, {
  cases: [{ name: 'clinic', title: 'Clinic', requirements: 5, runs: 0 }], caseName: 'clinic', busy: null, onStarted: () => undefined, onTotal: () => undefined, refresh: nothing,
}));
const saveForm = (draft: FormDraft) => saveDraft('new-run-form', '1', draft);
/** The attributes of every tag of `names`. */
const tags = (html: string, names: string) => [...html.matchAll(new RegExp(`<(?:${names})\\b([^>]*)>`, 'g'))].map((m) => Object.fromEntries([...m[1]!.matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1]!, a[2]!])));

const typed = (): FormDraft => {
  const draft = blankDraft();
  const form = changeRow(addRow(addRow(draft.form, 'constraints'), 'non_functional_requirements'), 'constraints', 2, { id: 'FR-001', criteria: ['One site.'], group: 'Site' });
  return { ...draft, form: { ...form, title: 'Library', actors: ['Member', 'Member'] } };
};

beforeEach(() => dropAllDrafts());

describe('the ways to give an input', () => {
  it('offers the form, a file, pasted JSON, a template and the cases', () => {
    const shown = text(screen());
    for (const way of ['Fill in a form', 'Choose file', 'Paste JSON', 'Download a template', 'OR USE AN EXISTING CASE']) expect(shown).toContain(way);
  });

  it('goes on in a form that was closed, and opens a pasted input in it', () => {
    saveForm({ ...typed(), open: false });
    expect(text(screen())).toContain('Go on in the form What you typed there is still in it.');
    saveDraft('new-run', '1', { given: { text: '{"title":"Shop"}', origin: 'Pasted JSON' }, paste: null, name: 'shop' });
    expect(text(screen())).toContain('New input: Pasted JSON discard Open in the form It takes the place of what you typed there.');
  });

  it('has one way back into a form whose input was checked', () => {
    const json = JSON.stringify(TEMPLATE);
    saveForm(madeInto(typed(), json));
    saveDraft('new-run', '1', { given: { text: json, origin: 'Form' }, paste: null, name: 'library' });
    const shown = text(screen());
    expect(shown).toContain('New input: Form discard Open in the form To change or complete it field by field.');
    expect(shown).not.toContain('Go on in the form');
  });

  it('starts no run without what was typed in the form since its input was checked', () => {
    const json = JSON.stringify(TEMPLATE);
    saveForm({ ...madeInto(typed(), json), changed: true });
    saveDraft('new-run', '1', { given: { text: json, origin: 'Form' }, paste: null, name: 'library' });
    const html = screen();
    expect(text(html)).toContain('Go on in the form It has changes that are not in this input yet.');
    expect(text(html)).toContain('The form has changes that are not in this input: open it and check them first.');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Run analysis/);
  });
});

describe('the form', () => {
  it('is back after a reload with everything that was typed, and starts no run by itself', () => {
    saveForm(typed());
    const html = screen();
    expect(html).toContain('value="Library"');
    for (const kept of ['One site.', 'Site', 'FR-001', 'NFR-001']) expect(html).toContain(kept);
    expect(text(html)).toContain('Check and preview → Download as JSON');
    expect(text(html)).not.toContain('Run analysis');
  });

  it('gives every field a label of its own', () => {
    saveForm(typed());
    const html = screen();
    const fields = tags(html, 'input|textarea|select');
    const labelled = new Set(tags(html, 'label').map((l) => l.for));
    expect(fields.length).toBeGreaterThan(30);
    expect(fields.filter((f) => !f.id || !labelled.has(f.id))).toEqual([]);
    expect(new Set(fields.map((f) => f.id)).size).toBe(fields.length);
  });

  it('says what is wrong at the field at once, and what is only blank after the check was asked for', () => {
    const wrong = () => tags(screen(), 'input|textarea|select').filter((f) => f['aria-invalid'] === 'true').map((f) => f.id);
    saveForm(typed());
    expect(wrong()).toEqual(['actors-1', 'row1-id', 'row2-id']);
    expect(text(screen())).toContain('Another record has this id too. Give each its own.');
    saveForm({ ...typed(), marked: true });
    expect(wrong()).toEqual(['input-context', 'actors-1', 'row1-id', 'row1-text', 'row3-text', 'row2-id', 'row2-text', 'metric-0']);
    expect(text(screen())).toContain('7 things to complete or correct.');
  });

  it('lists what is still needed, the records that share an id as one thing', () => {
    saveForm(typed());
    expect(text(screen())).toMatch(/Still needed 7 Context\. Say what the system is for and what is in scope\. Actors\. “Member” is listed more than once\. Keep one\. FR-001\. Another record has this id too\./);
  });

  it('names what an opened input holds that has no field', () => {
    saveForm({ ...typed(), origin: 'library.json, edited in the form', left: ['owner: “Jane”'] });
    expect(text(screen())).toContain('New input: library.json, edited in the form');
    expect(text(screen())).toContain('The form has no place for these. Put what they say where it belongs: owner: “Jane”');
  });
});

describe('the check of an input that only leaves fields out', () => {
  const raw = { title: 'Library', context: 'A library lends books.', actors: ['Member', 'Librarian'], functional_requirements: [{ id: 'FR-001', text: 'A member borrows a book.' }] };
  const draw = (given: boolean) => renderToStaticMarkup(createElement(InputCheck, { chosen: true, raw, check: validateInput(raw), onRecord: given ? () => undefined : null, recorded: [] }));

  it('offers one button and the choice of the order, and says every finding in words', () => {
    const shown = text(draw(true));
    expect(shown).toContain('Only left out: priority of FR-001; acceptance criteria of FR-001; non-functional requirements; constraints; operating conditions.');
    expect(shown).toContain('Record as not given and check again Choose the order first.');
    expect(shown).toContain('Priority of FR-001: left out. Write "must", "should" or "could", or null when none is given. STEP0-SCHEMA /functional_requirements/0/priority FR-001');
    expect(tags(draw(true), 'select')).toHaveLength(4);
  });

  it('is not offered for a case, whose input is never changed', () => {
    expect(text(draw(false))).not.toContain('Record as not given');
  });

  it('says afterwards what was recorded', () => {
    const shown = text(renderToStaticMarkup(createElement(InputCheck, { chosen: true, raw, check: { ok: true, findings: [] }, onRecord: () => undefined, recorded: ['constraints', 'growth'] })));
    expect(shown).toContain('Recorded as not given, as you asked: constraints; growth.');
  });
});
