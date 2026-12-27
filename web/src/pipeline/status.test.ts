import { describe, expect, it } from 'vitest';
import { nextStep, pendingOf, STOP_LABEL } from './status';
import { detail, row } from './track.fixtures';

const running = (rows: string[], loop: { stopped: string; revision: number; openIssueIds: string[] } | null = null) =>
  detail({ state: 'running', summary: { loop, rows: rows.map((r) => row(r)) } });
const TO_LOOP = ['0-input', '1-clarify', '2-workflows', '3-components', '4-mapping'];

describe('a step with no output yet', () => {
  it('is running, still ahead, or not part of a run that ended', () => {
    const on3 = running(['0-input', '1-clarify', '2-workflows']);
    expect([pendingOf(on3, '3-components'), pendingOf(on3, '4-mapping')]).toEqual(['running', 'ahead']);
    expect(pendingOf({ ...on3, state: 'failed' }, '3-components')).toBeNull();
  });

  it('in the loop: step 7 has not stopped while steps 5 and 6 look at the new revision', () => {
    const on6 = running([...TO_LOOP, '5-interactions@rev0', '6-characteristics@rev0', '7-restructure@rev0', '5-interactions@rev1']);
    expect([pendingOf(on6, '6-characteristics'), pendingOf(on6, '7-restructure')]).toEqual(['running', 'ahead']);
  });

  it('once the loop has stopped the run draws the diagram, and step 7 did not run on the last revision', () => {
    const drawing = running([...TO_LOOP, '5-interactions@rev0', '6-characteristics@rev0'], { stopped: 'no_issues', revision: 0, openIssueIds: [] });
    expect(nextStep(drawing)).toBe('8-render');
    expect(pendingOf(drawing, '7-restructure')).toBeNull();
    expect(pendingOf(drawing, '8-render')).toBe('running');
  });
});

describe('why the loop stopped', () => {
  it('names no number of passes: stored runs had a limit of two, newer ones have three', () => {
    expect(STOP_LABEL.limit).toBe('all restructure passes used');
  });
});
