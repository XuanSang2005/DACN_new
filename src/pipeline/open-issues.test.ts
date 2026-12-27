import { describe, expect, it } from 'vitest';
import { MemoryRunStore } from '../store/memory-run-store.js';
import { runOf } from '../store/run-store.js';
import { openIssues } from './open-issues.js';

const COMPONENTS = [{ id: 'C1', name: 'Booking' }, { id: 'C2', name: 'Access' }];

async function run(revision: number, openIssueIds: string[]) {
  const r = runOf(new MemoryRunStore(), 'clinic', 'r1');
  await r.ensure();
  await r.writeJson('model.json', { revision, openIssueIds, components: COMPONENTS, relationships: [] });
  await r.writeJson(`5-interactions/rev-${revision}/output.json`, {
    concerns: [{ id: 'CN1', kind: 'missing_responsibility', description: 'Nobody expires a slot.', componentIds: ['C1'] }],
    scenarios: [
      { id: 'S6', name: 'Late cancel', status: 'partial', uncovered: 'No limit is stated.', componentIds: ['C1', 'C2'] },
      { id: 'S7', name: 'Book', status: 'covered', uncovered: null, componentIds: ['C1'] },
    ],
  });
  await r.writeJson(`6-characteristics/rev-${revision}/output.json`, { proposals: [{ id: 'P1', componentId: 'C1', targetComponentId: null, reason: 'It scales alone.', benefit: 'Less load.' }] });
  const mapping = { mappings: [
    { id: 'M3', target: { requirementId: 'R2', criterionIndex: 0 }, status: 'not_covered', uncovered: 'No history.', componentIds: [] },
    { id: 'M4', target: { requirementId: 'R3', criterionIndex: null }, status: 'partial', uncovered: null, componentIds: ['C2'] },
  ] };
  if (revision === 0) await r.writeJson('4-mapping/output.json', mapping);
  else await r.writeJson(`7-restructure/rev-${revision - 1}/output.json`, { mapping });
  return r;
}

describe('openIssues', () => {
  it('gives every issue the loop left open in words, with the components it is about', async () => {
    for (const revision of [0, 2]) {
      expect(await openIssues(await run(revision, ['CN1', 'S6', 'P1', 'M3', 'M4']))).toEqual([
        { id: 'CN1', kind: 'missing responsibility', text: 'Nobody expires a slot.', componentIds: ['C1'] },
        { id: 'S6', kind: 'scenario partial', text: 'Late cancel: No limit is stated.', componentIds: ['C1', 'C2'] },
        { id: 'P1', kind: 'split proposed', text: 'It scales alone. Less load.', componentIds: ['C1'] },
        { id: 'M3', kind: 'requirement not covered', text: 'R2 AC1: No history.', componentIds: [] },
        { id: 'M4', kind: 'requirement partial', text: 'R3', componentIds: ['C2'] },
      ]);
    }
  });

  it('keeps an id it cannot find, and has nothing to say without a model or open issues', async () => {
    expect(await openIssues(await run(1, ['CN9']))).toEqual([{ id: 'CN9', kind: '', text: '', componentIds: [] }]);
    expect(await openIssues(await run(1, []))).toEqual([]);
    const empty = runOf(new MemoryRunStore(), 'clinic', 'r2');
    await empty.ensure();
    expect(await openIssues(empty)).toEqual([]);
  });
});
