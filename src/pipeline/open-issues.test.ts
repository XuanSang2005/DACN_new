import { describe, expect, it } from 'vitest';
import { BEFORE_EDIT } from '../contracts/interactions.js';
import { MemoryRunStore } from '../store/memory-run-store.js';
import { runOf } from '../store/run-store.js';
import { openIssues, settledIssues } from './open-issues.js';

const COMPONENTS = [{ id: 'C1', name: 'Booking', kind: 'component' }, { id: 'C2', name: 'Access', kind: 'component' }, { id: 'C3', name: 'Reports', kind: 'component' }];
const link = (id: string, from: string, to: string, capability: string) => ({ id, from, to, capability });

async function run(revision: number, openIssueIds: string[], model: Record<string, unknown> = { components: COMPONENTS, relationships: [] }) {
  const r = runOf(new MemoryRunStore(), 'clinic', 'r1');
  await r.ensure();
  await r.writeJson('model.json', { revision, openIssueIds, ...model });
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

  it('puts an open dependency cycle into words from the stored model: who is in it, and which dependencies make it', async () => {
    const relationships = [link('REL1', 'C1', 'C2', 'who may book'), link('REL2', 'C3', 'C1', 'bookings to count'), link('REL4', 'C2', 'C1', 'who holds the slot')];
    expect(await openIssues(await run(3, ['M4', 'CY1'], { components: COMPONENTS, relationships }))).toEqual([
      { id: 'M4', kind: 'requirement partial', text: 'R3', componentIds: ['C2'] },
      {
        id: 'CY1', kind: 'dependency cycle', componentIds: ['C1', 'C2'],
        text: '2 components depend on each other in a cycle: REL1, REL4.',
      },
    ]);
  });

  it('says of a run stored before cycles were issues what its own list of open issues says', async () => {
    const cyclic = { components: COMPONENTS, relationships: [link('REL1', 'C1', 'C2', 'a'), link('REL2', 'C2', 'C1', 'b')] };
    expect((await openIssues(await run(2, ['CN1'], cyclic))).map((i) => i.id)).toEqual(['CN1']);
    expect((await openIssues(await run(2, ['CN1'], {}))).map((i) => i.kind)).toEqual(['missing responsibility']);
  });

  it('finds a proposal the last pass left when step 5 blocked the run before step 6 looked at the new revision', async () => {
    const r = runOf(new MemoryRunStore(), 'clinic', 'r3');
    await r.ensure();
    await r.writeJson('model.json', { revision: 1, stopped: 'blocked', openIssueIds: ['P1'], components: COMPONENTS, relationships: [] });
    await r.writeJson('6-characteristics/rev-0/output.json', { proposals: [{ id: 'P1', componentId: 'C1', targetComponentId: 'C2', reason: 'It scales alone.', benefit: 'Less load.' }] });
    expect(await openIssues(r)).toEqual([{ id: 'P1', kind: 'split proposed', text: 'It scales alone. Less load.', componentIds: ['C1', 'C2'] }]);
  });

  it('reads a revision of the reviewer from where it is kept, and says which records are older than an edit by hand (ADR 0023)', async () => {
    const r = await run(2, ['CN1', 'S6', 'S7', 'M3', 'M4']);
    const mapping = (await r.json('7-restructure/rev-1/output.json')).mapping;
    await r.writeJson('9-review/revision-2/output.json', { mapping: { mappings: mapping.mappings.map((m: { id: string }) => (m.id === 'M4' ? { ...m, uncovered: 'No report.', judgedBeforeEdit: true } : m)) } });
    await r.writeJson('7-restructure/rev-1/output.json', { mapping: { mappings: [] } });
    const { concerns, scenarios } = (await r.json('5-interactions/rev-2/output.json'))!;
    const [s6, s7] = scenarios;
    await r.writeJson('5-interactions/rev-2/output.json', { concerns: [{ ...concerns[0], judgedBeforeEdit: true }], scenarios: [{ ...s6, judgedBeforeEdit: true }, { ...s7, status: 'unknown', uncovered: BEFORE_EDIT, judgedBeforeEdit: true }] });
    expect((await openIssues(r)).map((i) => [i.id, i.kind, i.text])).toEqual([
      ['CN1', 'missing responsibility', `Nobody expires a slot. ${BEFORE_EDIT}`],
      ['S6', 'scenario partial', `Late cancel: No limit is stated. ${BEFORE_EDIT}`],
      // The text of the record says it already.
      ['S7', 'scenario unknown', `Book: ${BEFORE_EDIT}`],
      ['M3', 'requirement not covered', 'R2 AC1: No history.'],
      ['M4', 'requirement partial', `R3: No report. ${BEFORE_EDIT}`],
    ]);
  });

  it('keeps an id it cannot find, and has nothing to say without a model or open issues', async () => {
    expect(await openIssues(await run(1, ['CN9']))).toEqual([{ id: 'CN9', kind: '', text: '', componentIds: [] }]);
    expect(await openIssues(await run(1, []))).toEqual([]);
    const empty = runOf(new MemoryRunStore(), 'clinic', 'r2');
    await empty.ensure();
    expect(await openIssues(empty)).toEqual([]);
  });
});

describe('settledIssues', () => {
  const change = (kind: string, id: string, reason = 'r') => ({ id: 'CHG1', kind, subjectIds: [id], reason, issueIds: [id] });
  const settled = async (model: Record<string, unknown>, passes: Record<number, unknown>) => {
    const r = runOf(new MemoryRunStore(), 'clinic', 'r1');
    await r.ensure();
    await r.writeJson('model.json', model);
    for (const [rev, output] of Object.entries(passes)) await r.writeJson(`7-restructure/rev-${rev}/output.json`, output);
    return Object.fromEntries(await settledIssues(r));
  };

  it('says what the passes declined or asked about, the last word of each issue, and nothing of an issue that is open again', async () => {
    const asked = { changes: [change('decline', 'CN1', 'Not needed.'), change('ask_ba', 'S3', 'Not stated.'), change('decline', 'CN2')], questions: [{ issueId: 'S3', question: 'Who decides?' }] };
    const passes = {
      0: { model: { revision: 1 }, ...asked, changes: [...asked.changes, change('add_responsibility', 'C1.R5')] },
      1: { model: { revision: 1 }, changes: [change('decline', 'S3', 'Answered since.')], questions: [] },
    };
    // Revision 1 is the last: its own pass, which changed nothing, counts as well.
    expect(await settled({ revision: 1, openIssueIds: ['CN2'] }, passes)).toEqual({
      CN1: { decision: 'declined', reason: 'Not needed.', question: null },
      S3: { decision: 'declined', reason: 'Answered since.', question: null },
    });
    expect(await settled({ revision: 0, openIssueIds: [] }, { 0: { model: { revision: 0 }, ...asked } })).toMatchObject({ S3: { decision: 'asked', reason: 'Not stated.', question: 'Who decides?' } });
    // A pass that changed something, but made no revision: the loop dropped it, and what it decided with it.
    expect(await settled({ revision: 0, openIssueIds: [] }, passes)).toEqual({});
  });

  it('counts what the last pass of the loop and the passes of the reviewer decided (ADR 0023)', async () => {
    const r = runOf(new MemoryRunStore(), 'clinic', 'r1');
    await r.ensure();
    await r.writeJson('model.json', { revision: 2, openIssueIds: ['S3'] });
    // The loop ended on revision 1 with a pass that changed nothing; then the reviewer made revision 2 from a comment.
    await r.writeJson('7-restructure/rev-1/output.json', { model: { revision: 1 }, changes: [change('decline', 'CN1', 'Not needed.'), change('decline', 'S3')], questions: [] });
    await r.writeJson('9-review/revision-2/output.json', { model: { revision: 2 }, changes: [change('ask_ba', 'SA1', 'Not stated.'), change('add_responsibility', 'C1.R5')], questions: [{ issueId: 'SA1', question: 'Which limit?' }] });
    expect(Object.fromEntries(await settledIssues(r))).toEqual({
      CN1: { decision: 'declined', reason: 'Not needed.', question: null }, SA1: { decision: 'asked', reason: 'Not stated.', question: 'Which limit?' },
    });
  });

  it('has nothing to say of a run without a model or without a pass', async () => {
    expect(await settled({}, {})).toEqual({});
    expect(await settled({ revision: 0, openIssueIds: ['CN1'] }, {})).toEqual({});
  });
});
