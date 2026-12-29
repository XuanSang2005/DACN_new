import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Issue, RunDetail } from '../../api/types';
import { built, ISSUE, row } from '../../pipeline/track.fixtures';
import { RunProvider } from '../../run/context';
import { dropAllDrafts } from '../../run/saved-draft';
import { ClarifyScreen } from './ClarifyScreen';

// What the screen says, drawn once without a browser.

const nothing = async () => undefined;
const draw = (run: RunDetail) => renderToStaticMarkup(createElement(RunProvider, {
  caseName: 'library', run: run.run, detail: run, reload: nothing, go: () => undefined, redirect: () => undefined, onTrouble: () => undefined,
  children: createElement(ClarifyScreen),
})).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const issue = (id: string, question: string | null, neededBy: string): Issue => ({ ...ISSUE, id, question, neededBy, options: ['Yes.', 'No.', 'Later.'], recommended: 0 });
const waiting = (issues: Issue[]): RunDetail => ({ ...built, state: 'awaiting_answers', phase: 'clarify', model: null, summary: { loop: null, rows: [row('0-input'), row('1-clarify')] }, issues });

beforeEach(() => dropAllDrafts());

describe('the clarification screen', () => {
  it('opens on the first question the component model needs, also for a run whose ids are in the order of the response', () => {
    const shown = draw(waiting([issue('I1', 'How many tests?', 'later'), issue('I2', 'Who may renew a loan?', 'component_modelling'), issue('I3', null, 'later'), issue('I4', 'Who may cancel a hold?', 'component_modelling')]));
    expect(shown).toContain('3 questions for the Solution Architect');
    expect(shown).toMatch(/Needed for the component model 2 questions .*I2 .*I4 .*Needed later 1 question .*I1 .*I3 · design alternative, recorded only/);
    // The card on the right: the first question of the first group, and the way on in the order of the list.
    expect(shown).toContain('I2 · business gap · Needed for the component model 1 / 3');
    expect(shown).toContain('← Previous Next: I4 →');
  });

  it('shows one heading when every question is needed for the same thing', () => {
    const shown = draw(waiting([issue('I1', 'Who may renew a loan?', 'component_modelling')]));
    expect(shown).toContain('Needed for the component model 1 question');
    expect(shown).not.toContain('Needed later');
  });
});
