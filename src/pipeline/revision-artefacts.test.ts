import { describe, expect, it } from 'vitest';
import { MemoryRunStore } from '../store/memory-run-store.js';
import { runOf } from '../store/run-store.js';
import { drawingPath, drawingOf, passesUpTo, revisionComponents, revisionInteractions, revisionMapping, revisionSource } from './revision-artefacts.js';

/** What came out of a pass, with a mark that tells it from the others. `revision`: of its model, one more than before when it changed something. */
const made = (mark: string, revision: number) => ({ model: { revision, components: [{ id: mark }] }, mapping: { mappings: [{ id: mark }] }, changes: [{ id: mark }] });

async function run(artefacts: Record<string, unknown>) {
  const r = runOf(new MemoryRunStore(), 'clinic', 'r1');
  await r.ensure();
  for (const [path, value] of Object.entries(artefacts)) await (typeof value === 'string' ? r.writeText(path, value) : r.writeJson(path, value));
  return r;
}

/** A loop of two passes: the first made revision 1, the second changed nothing on it. Then the reviewer made revisions 2 and 3. */
const REVISED = {
  '3-components/output.json': { components: [{ id: 'step 3' }] },
  '4-mapping/output.json': { mappings: [{ id: 'step 4' }] },
  '7-restructure/rev-0/output.json': made('pass 0', 1),
  '7-restructure/rev-1/output.json': made('pass 1, nothing changed', 1),
  '9-review/revision-2/output.json': made('the reviewer, 2', 2),
  '9-review/revision-3/output.json': made('the reviewer, 3', 3),
};

describe('what made a revision', () => {
  it('steps 3-5 for revision 0, a pass of step 7, or the reviewer: also when the loop left a pass on the revision before that changed nothing', async () => {
    const r = await run(REVISED);
    expect(await Promise.all([0, 1, 2, 3].map((n) => revisionSource(r, n)))).toEqual([null, '7-restructure/rev-0', '9-review/revision-2', '9-review/revision-3']);
    const ids = async (n: number) => [(await revisionComponents(r, n))[0]!.id, (await revisionMapping(r, n)).mappings[0].id];
    expect(await Promise.all([0, 1, 2, 3].map(ids))).toEqual([['step 3', 'step 4'], ['pass 0', 'pass 0'], ['the reviewer, 2', 'the reviewer, 2'], ['the reviewer, 3', 'the reviewer, 3']]);
  });

  it('a run without a revision of the reviewer reads as before', async () => {
    const r = await run({ '3-components/output.json': REVISED['3-components/output.json'], '7-restructure/rev-0/output.json': made('pass 0', 1) });
    expect([await revisionSource(r, 1), (await revisionComponents(r, 1))[0]!.id, await revisionMapping(r, 0)]).toEqual(['7-restructure/rev-0', 'pass 0', {}]);
  });
});

describe('passesUpTo', () => {
  it('gives every pass in the order they were made, the one that changed nothing too, and none of a later revision', async () => {
    const r = await run(REVISED);
    const of = async (n: number) => (await passesUpTo(r, n)).map((p) => [p.on, p.source, p.output.changes[0].id]);
    expect(await of(3)).toEqual([
      [0, '7-restructure/rev-0', 'pass 0'], [1, '7-restructure/rev-1', 'pass 1, nothing changed'], [1, '9-review/revision-2', 'the reviewer, 2'], [2, '9-review/revision-3', 'the reviewer, 3'],
    ]);
    expect((await of(1)).map(([on]) => on)).toEqual([0, 1]);
    // It changed something, so it is part of revision 1 and of nothing before.
    expect(await of(0)).toEqual([]);
    expect(await passesUpTo(await run({}), 0)).toEqual([]);
  });

  it('leaves out one that changed something without making the next revision: its mapping failed, or an earlier build left it', async () => {
    const thrownAway = { ...REVISED, '7-restructure/rev-1/output.json': made('pass 1, thrown away', 2) };
    const sources = async (n: number) => (await passesUpTo(await run(thrownAway), n)).map((p) => p.source);
    expect([await sources(1), await sources(2)]).toEqual([['7-restructure/rev-0'], ['7-restructure/rev-0', '9-review/revision-2']]);
  });
});

describe('the drawing of a revision', () => {
  it('is the one of the run for the current revision; one before it is kept apart when it was drawn', async () => {
    const r = await run({ 'model.json': { revision: 2 }, 'diagram.svg': '<svg id="2"/>', 'revisions/rev-1/diagram.svg': '<svg id="1"/>' });
    expect([await drawingOf(r, 2), await drawingOf(r, 1), await drawingOf(r, 0), await drawingOf(r, 3)]).toEqual(['<svg id="2"/>', '<svg id="1"/>', null, null]);
    expect(drawingPath(2, 2)).toBe('diagram.svg');
    expect(drawingPath(1, 2)).toBe('revisions/rev-1/diagram.svg');
  });
});

describe('revisionInteractions', () => {
  it('reads the folder of the revision, and the one without a revision that older runs have', async () => {
    const r = await run({ '5-interactions/output.json': { scenarios: ['old'] }, '5-interactions/rev-1/output.json': { scenarios: ['rev 1'] } });
    expect([(await revisionInteractions(r, 1)).scenarios, (await revisionInteractions(r, 0)).scenarios, await revisionInteractions(await run({}), 0)]).toEqual([['rev 1'], ['old'], {}]);
  });
});
