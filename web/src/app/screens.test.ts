import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import type { RunDetail } from '../api/types';
import { RunBanner } from '../layout/RunBanner';
import { built, detail, ISSUE, row } from '../pipeline/track.fixtures';
import { RunProvider } from '../run/context';
import { dropAllDrafts, saveDraft } from '../run/saved-draft';
import { ClarifyScreen } from '../screens/1-clarify/ClarifyScreen';
import { NewRunScreen } from '../screens/new-run/NewRunScreen';

// What a few screens say, drawn once without a browser: nothing is loaded and nothing is clicked. Rules that live in a
// function are tested beside it; here is what only the screen puts together.

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const nothing = async () => undefined;
const onRun = (run: RunDetail, children: ReactNode) => renderToStaticMarkup(createElement(RunProvider, {
  caseName: 'clinic', run: run.run, detail: run, reload: nothing, go: () => undefined, redirect: () => undefined, onTrouble: () => undefined, children,
}));
const asked = { ...ISSUE, id: 'I2', question: 'Who may cancel?', options: ['The patient.', 'Staff.', 'Both.'], recommended: 0 };
const rows = [row('0-input'), row('1-clarify')];

beforeEach(() => dropAllDrafts());

describe('step 1', () => {
  const bar = (run: Partial<RunDetail>) => text(onRun({ ...built, issues: [asked], ...run }, createElement(ClarifyScreen)));

  it('sends answers only while the run has no model; after that it offers a new run with them', () => {
    const waiting = { state: 'awaiting_answers', phase: 'clarify', model: null, summary: { loop: null, rows } } as const;
    expect(bar(waiting)).toContain('Send and run steps 2–9');
    expect(bar({ ...waiting, state: 'failed', phase: 'build' })).toContain('Send and run steps 2–9');
    for (const state of ['done', 'failed', 'interrupted'] as const) {
      const shown = bar({ state, answers: [{ issueId: 'I2', question: 'Who may cancel?', requirementIds: ['R1'], answer: 'Staff.' }] });
      expect(shown, state).not.toContain('Send and run');
      expect(shown, state).toContain('Start a new run with these answers');
    }
    expect(bar({ state: 'running', model: null })).not.toMatch(/Send and run|Start a new run/);
  });

  it('counts an answer that came from a file, and shows one that may settle a question worded differently', () => {
    expect(bar({ answers: [{ question: 'who may cancel? ', requirementIds: ['R1'], answer: 'The patient.' }] })).toContain('Solution Architect answered 1/1.');
    const open = { id: 'I2', requirementIds: ['R1'], question: 'Who may cancel?', assumedAnswer: 'The patient.', possiblyAnswered: ['Only the patient, for their own booking.'], neededBy: '', componentIds: [], responsibilityIds: [], relationshipIds: [] };
    const shown = bar({ model: { ...built.model!, openQuestions: [open] }, answers: [{ question: 'Who is allowed to cancel a booking?', requirementIds: ['R1'], answer: 'Only the patient, for their own booking.' }] });
    expect(shown).toContain('answered 0/1. 1 question took the recommended option as an assumed answer. An earlier answer, to a question worded differently, may settle I2.');
    expect(shown).toContain('May already be answered. Asked differently about the same requirement, the Solution Architect said: “Only the patient, for their own booking.”');
  });

  it('says why a run was started from another one', () => {
    const waiting = { run: 'r2', state: 'awaiting_answers', phase: 'clarify', model: null } as const;
    const from = (after: string, change = '') => {
      saveDraft('clinic/r2/drafts', '1', { answers: {}, comment: '', carried: { run: 'r1', after, change, answers: [{ question: 'Who may cancel?', answer: 'Staff.' }] } });
      return bar(waiting);
    };
    expect(from('rejected', 'Split access control.')).toContain('Started again after the model of r1 was rejected: Split access control. Its answers are filled in. The same answers give the same model, so change or add one.');
    expect(from('failed')).toMatch(/Started again after the run of r1 stopped before it was done\. Its answers are filled in\. (?!The same answers)/);
    expect(from('done')).toContain('Started from the run of r1. Its answers are filled in. The same answers');
  });
});

describe('the banner of a run that stopped', () => {
  it('links the log when there is one', () => {
    const failed = detail({ state: 'failed', phase: 'build', log: '$ run-case clinic\nError: x\n' });
    expect(onRun(failed, createElement(RunBanner))).toContain('href="/api/cases/clinic/runs/r1/files/console.log"');
    expect(onRun({ ...failed, log: '' }, createElement(RunBanner))).not.toContain('console.log');
  });
});

describe('the new-run screen', () => {
  const screen = () => renderToStaticMarkup(createElement(NewRunScreen, { cases: [], caseName: null, busy: null, onStarted: () => undefined, onTotal: () => undefined, refresh: nothing }));

  it('opens after a reload with the input that was given, its name, or the text still in the paste box', () => {
    expect(screen()).not.toContain('New input:');
    saveDraft('new-run', '1', { given: { text: '{"title":"Clinic"}', origin: 'Pasted JSON' }, paste: null, name: 'my-clinic' });
    expect(text(screen())).toContain('New input: Pasted JSON');
    expect(screen()).toContain('value="my-clinic"');
    saveDraft('new-run', '1', { given: { text: '{"title":', origin: 'Pasted JSON' }, paste: '{"title":', name: '' });
    expect(text(screen())).toContain('Not valid JSON:');
    expect(screen()).toContain('{&quot;title&quot;:</textarea>');
  });
});
