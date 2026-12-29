import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BEFORE_EDIT, InteractionsOutput } from '../contracts/interactions.js';
import { RestructureOutput } from '../contracts/restructure.js';
import { type LlmConfig, loadConfigFromProcess } from '../llm/config.js';
import { buildDeployment } from '../steps/14-deployment/step.js';
import type { ReviewerEdit } from '../steps/9-review/contract.js';
import { RULES } from '../steps/9-review/rules.js';
import { closeRun } from '../store/run-end.js';
import { MemoryRunStore } from '../store/memory-run-store.js';
import { type Artefact, type RunHandle, runOf } from '../store/run-store.js';
import { Scratch } from '../store/scratch.js';
import { computeDeployment, deploymentStatus } from './deployment-run.js';
import { computeIntegration, integrationStatus } from './integration-run.js';
import { openIssues, settledIssues } from './open-issues.js';
import { checkPartition, confirmPartition, quantumStatus, recordRound } from './quantum-run.js';
import { reviewRun } from './review-run.js';
import { type Answer, buildRun, render, scripted, SUMMARY, walk, WITH_CYCLE } from './revise.fixtures.js';
import { carryOut, leaveComment, reviseByHand, RevisionNotDrawn, RevisionRefused, revisionsOf, setAside } from './revise.js';
import { drawingOf } from './revision-artefacts.js';
import { storedRevision } from './revision-state.js';
import { computeStyle } from './style-run.js';

// The reviewer changes the model of a finished run (ADR 0023), on a run the real loop made (revise.fixtures.ts). The settings of the
// LLM are a stand-in: no test reads `.env`.
vi.mock('../llm/config.js', async (original) => ({ ...(await original<typeof import('../llm/config.js')>()), loadConfigFromProcess: vi.fn() }));

const NOW = new Date('2026-12-29T09:00:00.000Z');
const NEW: ReviewerEdit = { op: 'add_component', key: 'NEW1', name: 'Tra cứu phòng khám', purpose: 'Cho nhân viên xem dữ liệu.', kind: 'component' };
/** Splits C3: OP4 and C3.R2 go to a component of their own, which depends on C2. */
const SPLIT: ReviewerEdit[] = [
  NEW, { op: 'move_operation', operationId: 'OP4', to: 'NEW1' }, { op: 'move_responsibility', responsibilityId: 'C3.R2', to: 'NEW1' },
  { op: 'add_relationship', from: 'NEW1', to: 'C2', capability: 'kiểm tra quyền của nhân viên', mode: 'sync', sourceRequirementIds: ['R4'], basis: 'inferred' },
];

let run: RunHandle;
let store: MemoryRunStore;
const byHand = (edits: ReviewerEdit[], base = 1, note = 'Tách phần của nhân viên.') => reviseByHand(run, { base, note, edits, actor: 'An' }, NOW, { render });
/** The edits applied, or the test fails with what was refused. */
const revised = async (...args: Parameters<typeof byHand>) => {
  const r = await byHand(...args);
  if (!r.ok) throw new Error(JSON.stringify(r.findings));
  return r;
};
/** Everything the run has stored, to see that nothing changed. */
const everything = async () => ({ summary: await run.summary(), artefacts: await run.ending('') });
const accept = async (revision: number) => expect((await reviewRun(run, { revision, decision: 'accept', comment: 'ok' })).ok).toBe(true);
const json = async (path: string): Promise<any> => run.json(path);

beforeEach(async () => {
  vi.mocked(loadConfigFromProcess).mockReset().mockReturnValue({ reasoningEffort: null } as LlmConfig);
  for (const name of ['log', 'error'] as const) vi.spyOn(console, name).mockImplementation(() => {});
  store = new MemoryRunStore();
  run = runOf(store, 'clinic', 'r1');
  await buildRun(run);
});

const COMMENT = 'Tách phần xem của nhân viên ra một component riêng.';
/** Sends a comment as the server does, then does the job as run-case does. */
const comment = async (script: Record<string, Answer[]>, o: { base?: number; note?: string; at?: Date; render?: typeof render; onStoring?: () => void } = {}) => {
  await leaveComment(run, { base: o.base ?? 1, comment: o.note ?? COMMENT, actor: 'An' }, o.at ?? NOW);
  const llm = scripted(script);
  const scratch = new Scratch(run);
  try {
    const code = await carryOut(run, scratch, { useCache: true, ...(o.onStoring === undefined ? {} : { onStoring: o.onStoring }) }, { steps: llm.steps, render: o.render ?? render });
    await scratch.flush();
    return { code, asked: llm.asked, calls: llm.asked.map((a) => a.name) };
  } finally {
    scratch.dispose();
  }
};

describe('the run the reviewer finds', () => {
  it('is what the loop left: revision 1, a question, M4 open, and a last pass that changed nothing', async () => {
    expect(await json('model.json')).toMatchObject({ revision: 1, stopped: 'no_progress', openIssueIds: ['M4'], questions: [{ issueId: 'S6' }] });
    expect(await run.has('7-restructure/rev-1/output.json')).toBe(true);
    expect(await revisionsOf(run)).toEqual([
      { revision: 0, madeBy: 'pipeline', kind: null, actor: null, note: null, at: null, changes: [], source: null, hasDiagram: false },
      expect.objectContaining({ revision: 1, madeBy: 'pipeline', kind: null, source: '7-restructure/rev-0', hasDiagram: true }),
    ]);
    expect((await revisionsOf(run))[1]!.changes.map((c) => c.kind)).toEqual(['merge_responsibility', 'add_responsibility', 'drop_relationship']);
  });

  it('gives back what the passes decided, as the next pass of the loop would have got it', async () => {
    const { decided, seen, openIssueIds } = await storedRevision(run, 1);
    expect(decided.retired).toEqual(['C2.R2', 'REL3']);
    expect(decided.settled.map((d) => [d.issueId, d.source, d.decision, d.judgedAgain])).toEqual([['S6', 'scenario', 'ask_ba', undefined], ['CN2', 'concern', 'decline', undefined]]);
    // The lines pass 1 got from pass 0 are in its own input.
    expect(decided.earlier).toEqual((await json('7-restructure/rev-1/input.json')).earlier);
    expect(decided.questions).toEqual((await json('model.json')).questions);
    expect([seen.concernCount, openIssueIds]).toEqual([2, ['M4']]);
  });

  it('is refused on another revision, without a model, or when it was stored with less', async () => {
    await expect(byHand(SPLIT, 0)).rejects.toThrow(/Revision 0 is not the current component model, revision 1 is/);
    await run.writeJson('2-workflows/output.json', { operations: [] });
    await expect(byHand(SPLIT)).rejects.toThrow(/2-workflows\/output\.json is missing, or it was stored by a version that kept less/);
    const empty = runOf(new MemoryRunStore(), 'clinic', 'r2');
    await empty.ensure();
    const refused = reviseByHand(empty, { base: 0, note: 'x', edits: SPLIT, actor: null }, NOW, { render });
    await expect(refused).rejects.toThrow(RevisionRefused);
    await expect(refused).rejects.toThrow('no component model');
  });
});

describe('a pass of the loop nobody took over', () => {
  const pass0 = WITH_CYCLE.patch![0]!;

  it('one whose mapping failed is not part of what was decided: nothing it changed is in the model', async () => {
    run = runOf(store, 'clinic', 'blocked at 0');
    await buildRun(run, { ...WITH_CYCLE, remap: ['fail'] });
    expect(await json('model.json')).toMatchObject({ revision: 0, stopped: 'blocked' });
    expect((await storedRevision(run, 0)).decided).toMatchObject({ settled: [], earlier: [], retired: [] });
    const { asked } = await comment({ patch: ['fail'] }, { base: 0 });
    expect(asked[0]!.user).toContain('## Changed in earlier passes\n(none)\n');
  });

  it('nor is what it declined: the cycle it had declined is still open after an edit by hand, and for stage 4.4', async () => {
    run = runOf(store, 'clinic', 'blocked at 1');
    const declinesAndAdds = { ...(WITH_CYCLE.patch![1] as object), addResponsibilities: [{ componentId: 'C1', text: 'Ghi lại mọi lần hủy.', requirementIds: ['R2'], basis: 'inferred', reason: 'r', issueIds: ['M4'] }] };
    await buildRun(run, { ...WITH_CYCLE, patch: [pass0, declinesAndAdds], remap: [WITH_CYCLE.remap![0]!, 'fail'] });
    const open = ['CN2', 'S6', 'M4', 'CY1'];
    expect(await json('model.json')).toMatchObject({ revision: 1, stopped: 'blocked', openIssueIds: open });
    await revised([{ op: 'edit_component', componentId: 'C3', name: 'Tra cứu', purpose: null }]);
    expect((await json('model.json')).openIssueIds).toEqual(open);
    expect([...(await settledIssues(run)).keys()]).toEqual([]);
  });

  it('nor is one an earlier build of the run left behind', async () => {
    run = runOf(store, 'clinic', 'built twice');
    const more = { ...(WITH_CYCLE.patch![1] as object), addResponsibilities: [{ componentId: 'C1', text: 'Chỉ có trong lần build đầu.', requirementIds: ['R2'], basis: 'inferred', reason: 'r', issueIds: ['M4'] }] };
    const mapped = { mappings: [{ target: 'R2', status: 'covered', primaryResponsibilityIds: ['C1.R3'], supportingResponsibilityIds: [], uncovered: null }] };
    // The first build got as far as revision 2; the second, with other answers, ended on revision 1.
    await buildRun(run, { ...WITH_CYCLE, patch: [pass0, more], remap: [WITH_CYCLE.remap![0]!, mapped], scenarios: [...WITH_CYCLE.scenarios!, { scenarios: [] }], concerns: [...WITH_CYCLE.concerns!, { concerns: [] }] });
    await buildRun(run, { ...WITH_CYCLE, patch: [{ addResponsibilities: (pass0 as { addResponsibilities: object[] }).addResponsibilities }], modes: [], remap: [mapped], scenarios: [WITH_CYCLE.scenarios![0]!, { scenarios: [walk('S3'), walk('S4')] }], concerns: [WITH_CYCLE.concerns![0]!, { concerns: [] }] });
    expect(await json('model.json')).toMatchObject({ revision: 1, stopped: 'no_issues' });
    const { settled, earlier, retired } = (await storedRevision(run, 1)).decided;
    expect([settled, earlier.length, retired]).toEqual([[], 1, []]);
  });
});

describe('by hand', () => {
  it('stores the next revision whole: what was asked, the model, what steps 5 and 6 say of it, and its drawing', async () => {
    const r = await revised(SPLIT);
    expect(r).toMatchObject({ ok: true, revision: 2, changes: [{ kind: 'add_component', subjectIds: ['C4'] }, { kind: 'move_operation' }, { kind: 'move_responsibility' }, { kind: 'add_relationship', subjectIds: ['REL4', 'C4', 'C2'] }] });
    expect(await json('9-review/revision-2/request.json')).toEqual({ kind: 'edits', base: 1, actor: 'An', note: 'Tách phần của nhân viên.', edits: SPLIT, answers: [], at: NOW.toISOString() });
    const output = await json('9-review/revision-2/output.json');
    expect(RestructureOutput.safeParse(output).success).toBe(true);
    expect(output).toMatchObject({ model: { revision: 2 }, issues: [], openIssueIds: [], questions: [], changes: r.changes });
    expect(await json('9-review/revision-2/findings.json')).toEqual(r.findings);

    const model = await json('model.json');
    expect(model).toMatchObject({ revision: 2, stopped: 'reviewer', components: [{ id: 'C1' }, { id: 'C2' }, { id: 'C3' }, { id: 'C4', name: 'Tra cứu phòng khám' }], openQuestions: [{ id: 'I1' }, { id: 'RQ1' }] });
    // The contract of the drawing has no operations.
    expect(model.components[3]).not.toHaveProperty('operationIds');
    expect(await run.text('diagram.svg')).toBe('<svg id="rev-2"/>');
    const { calls, ...five } = await json('5-interactions/rev-2/output.json');
    expect([calls, InteractionsOutput.safeParse(five).success]).toEqual([0, true]);
    expect(five.relationships.map((x: { id: string }) => x.id)).toEqual(['REL1', 'REL2', 'REL4']);
    // CH2 is about OP4 too, which C4 holds now.
    expect((await json('6-characteristics/rev-2/output.json')).characteristics.find((c: { id: string }) => c.id === 'CH2').componentIds).toEqual(['C1', 'C3', 'C4']);
  });

  it('keeps the revision before, with its drawing and the decision on it', async () => {
    await accept(1);
    const before = await json('model.json');
    await revised(SPLIT);
    expect(await json('revisions/rev-1/model.json')).toEqual(before);
    expect([await run.text('revisions/rev-1/diagram.svg'), await run.text('revisions/rev-1/diagram.puml')]).toEqual(['<svg id="rev-1"/>', "@startuml\n' rev 1\n@enduml"]);
    expect([await drawingOf(run, 1), await drawingOf(run, 2), await drawingOf(run, 0)]).toEqual(['<svg id="rev-1"/>', '<svg id="rev-2"/>', null]);
    expect((await json('9-review/reviews.json')).reviews).toMatchObject([{ id: 'V1', revision: 1, decision: 'accept' }]);
    expect(await json('7-restructure/rev-0/output.json')).toMatchObject({ model: { revision: 1 } });
    expect((await revisionsOf(run)).map((x) => [x.revision, x.madeBy, x.kind, x.actor, x.note, x.source, x.hasDiagram])).toEqual([
      [0, 'pipeline', null, null, null, null, false], [1, 'pipeline', null, null, null, '7-restructure/rev-0', true], [2, 'reviewer', 'edits', 'An', 'Tách phần của nhân viên.', '9-review/revision-2', true],
    ]);
  });

  it('adds its rows, puts the row of the new drawing in place of the old one, and leaves the rest of the summary', async () => {
    const before = (await run.summary())!;
    await revised(SPLIT);
    const after = (await run.summary())!;
    const steps = (s: Record<string, unknown>) => (s.rows as { step: string }[]).map((r) => r.step);
    expect(steps(after)).toEqual([...steps(before).filter((x) => x !== '8-render'), '9-review@rev2', '5-interactions@rev2', '6-characteristics@rev2', '8-render']);
    expect((after.rows as { calls: number }[]).slice(-4).map((r) => r.calls)).toEqual([0, 0, 0, 0]);
    expect({ ...after, rows: 0 }).toEqual({ ...before, rows: 0 });
  });

  it('says what nobody judged again, in the findings and among the open issues, and keeps what was open and what was settled', async () => {
    const r = await revised(SPLIT);
    // S5 is about C3, which lost an operation and a responsibility. S6 as well, but it was not covered before, and its question stands.
    expect(r.findings).toEqual([
      expect.objectContaining({ ruleId: RULES.NOT_WALKED, severity: 'warning', recordId: 'S5', path: '/scenarios/4/status' }), expect.objectContaining({ ruleId: RULES.NOT_WALKED, severity: 'info', recordId: 'S6' }),
    ]);
    expect((await json('model.json')).openIssueIds).toEqual(['S5', 'M4']);
    expect(await openIssues(run)).toEqual([
      { id: 'S5', kind: 'scenario unknown', text: `Xem dữ liệu trong phạm vi quyền: ${BEFORE_EDIT}`, componentIds: ['C3', 'C2'] },
      expect.objectContaining({ id: 'M4', kind: 'requirement partial' }),
    ]);
    expect([...(await settledIssues(run)).keys()]).toEqual(['S6', 'CN2']);
  });

  it('a requirement whose last responsibility goes is an open issue in words', async () => {
    const r = await revised([{ op: 'remove_responsibility', responsibilityId: 'C1.R2' }]);
    expect(r.findings).toContainEqual(expect.objectContaining({ ruleId: RULES.LOST_CARRIER, recordId: 'M3' }));
    expect((await openIssues(run)).find((i) => i.id === 'M3')).toEqual({
      id: 'M3', kind: 'requirement not covered', componentIds: [], text: 'R1 AC2: The reviewer removed what stated it: "Trả phản hồi xung đột chỉ rõ slot khi slot đã có lịch được xác nhận."',
    });
    // So is the requirement it is a criterion of.
    expect((await openIssues(run)).find((i) => i.id === 'M1')).toMatchObject({ kind: 'requirement unknown', text: `R1: AC2 is no longer known to be covered. ${BEFORE_EDIT}` });
    const { coverage, mappings } = (await json('9-review/revision-2/output.json')).mapping;
    expect(coverage).toMatchObject({ notCovered: 1, covered: 6, partial: 1, unknown: 1 });
    expect(mappings.find((m: { id: string }) => m.id === 'M3').componentIds).toEqual([]);
  });

  it('a merge takes along the mapping, the scenarios and the questions of the component that goes', async () => {
    await run.writeJson('model.json', { ...(await json('model.json')), questions: [{ ...(await json('model.json')).questions[0], componentIds: ['C3', 'C2'] }] });
    await revised([{ op: 'merge_component', componentId: 'C3', into: 'C2' }]);
    const model = await json('model.json');
    expect(model.questions[0].componentIds).toEqual(['C2']);
    expect(model.openQuestions.find((q: { id: string }) => q.id === 'RQ1').componentIds).toEqual(['C2']);
    const { mappings } = (await json('9-review/revision-2/output.json')).mapping;
    expect(mappings.find((m: { id: string }) => m.id === 'M10')).toMatchObject({ status: 'covered', componentIds: ['C2'] });
    // Nothing the scenarios rest on is gone, so they stay covered; that nobody walked through them again is said.
    expect((await json('5-interactions/rev-2/output.json')).scenarios[4]).toMatchObject({ componentIds: ['C2'], relationshipIds: [], status: 'covered', judgedBeforeEdit: true });
    expect(model.openIssueIds).toEqual(['M4']);
    expect((await json('9-review/revision-2/findings.json')).map((f: { ruleId: string; severity: string; recordId: string }) => [f.ruleId, f.severity, f.recordId])).toEqual([[RULES.NOT_WALKED, 'info', 'S5'], [RULES.NOT_WALKED, 'info', 'S6']]);
  });

  it('says of a scenario once that nobody walked through it since, however many edits follow', async () => {
    await revised([{ op: 'edit_responsibility', responsibilityId: 'C3.R1', text: 'Cho xem hồ sơ của mình.', sourceRequirementIds: null, basis: null }]);
    const again = await revised([{ op: 'edit_responsibility', responsibilityId: 'C3.R1', text: 'Cho bệnh nhân xem hồ sơ của mình.', sourceRequirementIds: null, basis: null }], 2);
    expect(again.findings).toEqual([]);
    // Until something it rests on goes: then it is not known to be covered any more.
    const gone = await revised([{ op: 'remove_responsibility', responsibilityId: 'C3.R1' }], 3);
    expect(gone.findings.filter((f) => f.ruleId === RULES.NOT_WALKED).map((f) => [f.severity, f.recordId])).toEqual([['warning', 'S5']]);
  });

  it('reports a cycle the edits closed', async () => {
    await revised([{ op: 'add_relationship', from: 'C2', to: 'C1', capability: 'chủ lịch hẹn', mode: 'sync', sourceRequirementIds: [], basis: 'inferred' }]);
    expect((await openIssues(run)).map((i) => [i.id, i.text])).toContainEqual(['CY1', '2 components depend on each other in a cycle: REL2, REL4.']);
    expect(await json('5-interactions/rev-2/findings.json')).toContainEqual(expect.objectContaining({ ruleId: 'STEP5-DEPENDENCY-CYCLE' }));
  });

  it('a cycle a pass declined stays settled when the reviewer renames one of its members; with another member it is a new one', async () => {
    run = runOf(store, 'clinic', 'cyclic');
    await buildRun(run, WITH_CYCLE);
    const open = async () => (await openIssues(run)).map((i) => i.id);
    expect(await open()).toEqual(['M4']);
    await revised([{ op: 'edit_component', componentId: 'C1', name: 'Lịch hẹn', purpose: null }]);
    expect(await open()).toEqual(['M4']);
    // Also for whoever starts from that revision.
    expect((await storedRevision(run, 2)).decided.settled.find((d) => d.source === 'cycle')!.issueText).toContain('Lịch hẹn and Kiểm soát truy cập depend on each other in a cycle');
    await revised([{ op: 'edit_component', componentId: 'C2', name: 'Quyền', purpose: null }], 2);
    expect(await open()).toEqual(['M4']);
    await revised([{ op: 'add_relationship', from: 'C2', to: 'C3', capability: 'x', mode: 'sync', sourceRequirementIds: [], basis: 'inferred' }], 3);
    expect(await open()).toEqual(['M4', 'CY1']);
  });

  it('stores nothing when an edit does not fit', async () => {
    const before = await everything();
    expect(await byHand([...SPLIT, { op: 'remove_component', componentId: 'C9' }, { op: 'remove_component', componentId: 'C1' }])).toEqual({
      ok: false, error: '2 of 6 edits do not fit the model, so nothing was changed.', findings: [expect.objectContaining({ path: '/edits/4/componentId' }), expect.objectContaining({ path: '/edits/5/componentId' })],
    });
    expect(await everything()).toEqual(before);
  });

  it('says in one line what is wrong with the list, also when it is the list as a whole', async () => {
    const error = async (edits: ReviewerEdit[]) => { const r = await byHand(edits); return r.ok ? 'made' : r.error; };
    expect(await error([NEW, { op: 'drop_relationship', relationshipId: 'REL9' }])).toBe('1 of 2 edits does not fit the model, so nothing was changed.');
    expect(await error([NEW, { op: 'remove_component', componentId: 'NEW1' }])).toBe('Together the edits leave the model as it was.');
  });

  it('stores nothing when the new revision cannot be drawn: nobody could review it', async () => {
    const before = await everything();
    const broken: typeof render = async () => ({ ok: false, displayed: { componentIds: [], relationshipIds: [], foldedRelationshipIds: [] }, findings: [{ ruleId: 'STEP8-RENDER-FAILED', severity: 'blocking', path: '', message: 'PlantUML jar not found.' }] });
    const failed = reviseByHand(run, { base: 1, note: 'x', edits: SPLIT, actor: null }, NOW, { render: broken });
    await expect(failed).rejects.toThrow(RevisionNotDrawn);
    await expect(failed).rejects.toThrow('PlantUML jar not found.');
    expect(await everything()).toEqual(before);
  });

  it('gives a run whose build ended badly a result', async () => {
    await run.writeSummary({ ...(await run.summary()), status: 'failed', error: 'x' });
    await revised(SPLIT);
    expect(await run.summary()).toMatchObject({ status: 'done' });
    expect(await run.summary()).not.toHaveProperty('error');
  });
});

describe('stages 4.5 to 4.8 on a revision of the reviewer', () => {
  const WHO = { actor: 'An', rationale: 'Đã xem.' };
  const GROUPS = [['C1'], ['C2', 'C3'], ['C4']];
  const facts = { extractFacts: async () => ({ facts: [], findings: [], usage: null }), buildDeployment: async (...[i, f, e, o]: Parameters<typeof buildDeployment>) => ({ ...(await buildDeployment(i, f, e, { ...o, draw: false })), svg: '<svg/>' }) };
  const drawn = async () => ({ svg: '<svg/>' });

  it('need their own acceptance; then they read the model, the mapping and the operations of that revision, and leave those of the one before', async () => {
    await accept(1);
    await recordRound(run, WHO);
    const earlier = await json('11-quantum/rev-1/proposal.json');
    await revised(SPLIT);
    expect(await quantumStatus(run)).toMatchObject({ revision: 2, accepted: false, reason: expect.stringContaining('Revision 2 has no Human Review "accept"') });
    await expect(recordRound(run, WHO)).rejects.toThrow('Revision 2 has no Human Review');
    // The rounds of revision 1 stay where they are.
    expect(await json('11-quantum/rev-1/proposal.json')).toEqual(earlier);

    await accept(2);
    const { proposal } = await quantumStatus(run);
    expect(proposal!.components.map((c) => c.id)).toEqual(['C1', 'C2', 'C3', 'C4']);
    // D5 is read by OP4, which moved to C4 by hand.
    expect(proposal!.stores.find((s) => s.id === 'D5')!.members).toEqual(['C4']);
    expect(proposal!.requirements.find((r) => r.id === 'R4')!.componentIds).toEqual(['C2', 'C3', 'C4']);
    expect(proposal!.edges.map((e) => [e.id, e.source, e.target, e.mode])).toContainEqual(['REL4', 'C4', 'C2', 'SYNC']);

    await recordRound(run, WHO);
    await checkPartition(run, { groups: GROUPS });
    await confirmPartition(run, { groups: GROUPS, ...WHO });
    expect((await computeStyle(run)).profile).toMatchObject({ groupsFrom: 'stage_4_5', groups: GROUPS });
    const integration = await computeIntegration(run, NOW, { render: drawn });
    expect(integration.output!.connectors.flatMap((c) => c.relationshipIds).sort()).toEqual(['REL2', 'REL4']);
    expect(integration.input!.scenarios!.find((s) => s.id === 'S5')).toMatchObject({ status: 'unknown' });
    const deployment = await computeDeployment(run, { deps: facts as never }, NOW);
    expect(deployment.trace.C4!.map((t) => t.requirementId)).toEqual(['R4']);
    for (const stage of ['11-quantum', '12-style', '13-integration', '14-deployment']) expect((await run.ending('.json')).some((a) => a.path.startsWith(`${stage}/rev-2/`)), stage).toBe(true);

    // One more revision: these are of the revision before now, and still there to be read.
    await revised([{ op: 'edit_component', componentId: 'C4', name: 'Phòng khám', purpose: null }], 2);
    expect(await integrationStatus(run)).toMatchObject({ revision: 3, accepted: false, output: null });
    expect(await deploymentStatus(run)).toMatchObject({ revision: 3, accepted: false, model: null });
    expect(await json('13-integration/rev-2/output.json')).toMatchObject({ quanta: [{ id: 'Q1' }, { id: 'Q2' }, { id: 'Q3' }] });
  });
});

describe('from a comment', () => {
  const change = (o: Record<string, unknown>) => ({ reason: 'Solution Architect yêu cầu.', issueIds: ['SA1'], ...o });
  const SPLIT_ANSWER = {
    newComponents: [change({ key: 'N1', name: 'Tra cứu phòng khám', kind: 'component', purpose: 'p', boundaryRationale: 'b' })],
    moves: [change({ id: 'OP4', toComponentId: 'N1' }), change({ id: 'C3.R2', toComponentId: 'N1' })],
    addRelationships: [{ from: 'N1', to: 'C2', capability: 'kiểm tra quyền', requirementIds: ['R4'], basis: 'inferred', rationale: 'r', issueIds: ['SA1'] }],
  };
  const S56 = { scenarios: [walk('S5', { componentIds: ['C3', 'C4', 'C2'] }), walk('S6', { componentIds: ['C3', 'C4', 'C2'], status: 'partial', uncovered: 'Không nói báo cho ai.' })] };
  /** The answers of a comment that splits C3. */
  const GOOD: Record<string, Answer[]> = {
    patch: [SPLIT_ANSWER], remap: [{ mappings: [{ target: 'R2', status: 'covered', primaryResponsibilityIds: ['C1.R3', 'C1.R5'], supportingResponsibilityIds: [], uncovered: null }] }],
    modes: [{ modes: [{ relationshipId: 'REL4', mode: 'sync' }] }], scenarios: [S56], concerns: [{ concerns: [] }], proposals: [{ proposals: [] }],
  };
  /** What a comment that came to nothing leaves. */
  const ASIDE = '9-review/comments/2026-12-29T09-00-00-000Z';
  const without = async (path: string) => (await run.ending('')).filter((a) => !a.path.startsWith(path));

  it('makes one revision: the pass on the comment, then steps 5 and 6 on what it touched', async () => {
    const { code, calls, asked } = await comment(GOOD);
    expect(code).toBe(0);
    expect(calls).toEqual(['patch', 'remap', 'modes', 'scenarios', 'concerns', 'proposals']);
    expect(asked[0]!.system).toContain('An issue marked `reviewer` is an instruction of the Solution Architect');
    expect(asked[0]!.user).toContain(`## Open issues\n- [SA1] (reviewer) ${COMMENT}\n`);
    // What the loop decided stands: the question on S6, the declined CN2, and the merge of C2.R2.
    expect(asked[0]!.user).toMatch(/## Settled in earlier passes\n- \(asked the Solution Architect\) .*Không nói báo cho ai\.\n.*\n- \(declined\) too_narrow: Chỉ còn hai trách nhiệm\./);
    expect(asked[0]!.user).toContain('## Changed in earlier passes\n- Merged "Chặn nhân viên');

    expect(await json('model.json')).toMatchObject({ revision: 2, stopped: 'reviewer', components: [{ id: 'C1' }, { id: 'C2' }, { id: 'C3' }, { id: 'C4' }], questions: [{ issueId: 'S6' }] });
    expect(await json('9-review/revision-2/request.json')).toEqual({ kind: 'comment', base: 1, actor: 'An', note: COMMENT, edits: [], answers: [{ question: expect.stringContaining('revision 1'), requirementIds: [], answer: COMMENT }], at: NOW.toISOString() });
    const output = await json('9-review/revision-2/output.json');
    expect(RestructureOutput.safeParse(output).success).toBe(true);
    expect(output).toMatchObject({ issues: [{ id: 'SA1', source: 'reviewer' }], openIssueIds: [] });
    const paths = (await run.ending('raw.json')).map((a) => a.path);
    for (const path of ['9-review/revision-2/patch/raw.json', '9-review/revision-2/remap/raw.json', '5-interactions/rev-2/scenarios/raw.json', '6-characteristics/rev-2/proposals/raw.json']) expect(paths).toContain(path);
    expect(await run.text('revisions/rev-1/diagram.svg')).toBe('<svg id="rev-1"/>');
    expect((await revisionsOf(run)).at(-1)).toMatchObject({ revision: 2, madeBy: 'reviewer', kind: 'comment', actor: 'An', note: COMMENT, source: '9-review/revision-2', hasDiagram: true });
  });

  it('a dependency it says anew is reworded in place, and what rested on it is walked again', async () => {
    const [before] = (await json('model.json')).relationships.filter((r: { from: string }) => r.from === 'C1');
    const anew = { from: 'C1', to: 'C2', capability: 'kiểm tra quyền hủy lịch và quyền đặt lịch thay', requirementIds: ['R1', 'R2'], basis: 'explicit', rationale: 'Đặt thay cũng theo quy tắc này.', issueIds: ['SA1'] };
    const { code, calls, asked } = await comment({ patch: [{ addRelationships: [anew] }], remap: [{ mappings: [] }], scenarios: [{ scenarios: [walk('S3'), walk('S4')] }], concerns: [{ concerns: [] }] });
    // No new dependency, so nobody is asked for a mode.
    expect([code, calls]).toEqual([0, ['patch', 'remap', 'scenarios', 'concerns']]);
    expect((await json('model.json')).relationships.filter((r: { from: string }) => r.from === 'C1')).toEqual([{ ...before, capability: anew.capability, sourceRequirementIds: [...new Set([...before.sourceRequirementIds, 'R1', 'R2'])], basis: 'explicit', rationale: anew.rationale }]);
    expect((await json('9-review/revision-2/output.json')).changes).toMatchObject([{ kind: 'edit_relationship', subjectIds: [before.id, 'C1', 'C2'] }]);
    for (const { name, user } of asked.slice(2)) expect(user, name).toContain(`reworded the dependency of`);
  });

  it('carried out in part, it is not among what was declined: neither for the recheck nor for the next comment', async () => {
    const part = { addResponsibilities: [change({ componentId: 'C1', text: 'Báo cho quản trị viên khi truy cập bị chặn.', requirementIds: ['R2'], basis: 'explicit' })], declined: [{ issueId: 'SA1', reason: 'Tên phải sửa bằng tay.', question: '' }] };
    const first = await comment({ patch: [part], remap: [{ mappings: [] }], scenarios: [{ scenarios: [walk('S6', { componentIds: ['C3', 'C2'] })] }], concerns: [{ concerns: [] }] }, { note: 'S6: báo cho quản trị viên và đổi tên.' });
    expect(first.code).toBe(0);
    const next = await comment({ patch: [{ declined: [{ issueId: 'SA2', reason: 'Không.', question: '' }] }] }, { base: 2, note: 'Gộp lại.' });
    const settledOf = (user: string) => /## Settled in earlier passes\n([\s\S]*?)\n\n## /.exec(user)?.[1] ?? '';
    for (const { name, user } of [...first.asked.slice(2), ...next.asked]) expect(settledOf(user), name).not.toContain('đổi tên');
  });

  it('a responsibility it says anew is reworded in place: mapped again, and the scenarios of its component are walked again', async () => {
    const [before] = (await json('model.json')).components[0].responsibilities;
    const text = 'Nhận yêu cầu đặt lịch của bệnh nhân hoặc của nhân viên đặt thay.';
    const { code, calls, asked } = await comment({
      patch: [{ addResponsibilities: [change({ componentId: before.id, text, requirementIds: ['R1'], basis: 'explicit' })] }], remap: [{ mappings: [] }], scenarios: [{ scenarios: ['S1', 'S2', 'S3', 'S4'].map((id) => walk(id)) }], concerns: [{ concerns: [] }],
    });
    expect([code, calls]).toEqual([0, ['patch', 'remap', 'scenarios', 'concerns']]);
    expect((await json('model.json')).components[0].responsibilities[0]).toEqual({ id: before.id, text, sourceRequirementIds: ['R1'], basis: 'explicit' });
    expect((await json('9-review/revision-2/output.json')).changes).toMatchObject([{ kind: 'edit_responsibility', subjectIds: [before.id, 'C1'] }]);
    expect(asked[1]!.user).toContain('- R1\n');
    for (const { name, user } of asked.slice(2)) expect(user, name).toContain(`reworded "${before.text}" of`);
  });

  it('ends with the summary the run had, the new rows, and nothing of the job', async () => {
    const before = (await run.summary())!;
    await comment(GOOD);
    const after = (await run.summary())!;
    expect((after.rows as { step: string; calls: number }[]).slice(-4).map((r) => [r.step, r.calls])).toEqual([['9-review@rev2', 2], ['5-interactions@rev2', 3], ['6-characteristics@rev2', 1], ['8-render', 0]]);
    expect({ ...after, rows: 0 }).toEqual({ ...before, rows: 0 });
  });

  it('while it goes the run says so, with its process, and shows each step that is over; nothing of the revision is stored before it is whole', async () => {
    let summary: Record<string, unknown> | null = null;
    let stored: Artefact[] = [];
    await comment({ ...GOOD, scenarios: [async () => { [summary, stored] = [await run.summary(), await without('9-review/comment.json')]; return S56 as never; }] });
    expect(summary).toMatchObject({ phase: 'revise', status: 'running', pid: process.pid, startedAt: SUMMARY.startedAt, revising: { revision: 2 } });
    expect((summary!.rows as { step: string }[]).at(-1)!.step).toBe('9-review@rev2');
    expect([stored.length > 0, stored.filter((x) => /(rev|revision)-2\/|^revisions\//.test(x.path)), (stored.find((x) => x.path === 'model.json')!.value as { revision: number }).revision]).toEqual([true, [], 1]);
  });

  it.each([
    ['declined', { patch: [{ declined: [{ issueId: 'SA1', reason: 'R4 buộc giữ chung.', question: '' }] }] }, 'The comment was not carried out: R4 buộc giữ chung.', { answered: true }],
    ['asked about', { patch: [{ declined: [{ issueId: 'SA1', reason: 'Input không nói.', question: 'Nhân viên nào?' }] }] }, 'The comment cannot be carried out before this is answered: Nhân viên nào? (Input không nói.)', { answered: true }],
    ['with an answer nobody can read', { patch: [{ something: [] }] }, "Step 7 got no usable answer: Field '/newComponents' must be an array of records, so no record of it was read.", { answered: true }],
    ['without an answer', { patch: ['fail' as const] }, 'Step 7 got no usable answer: LLM provider returned HTTP 529: overloaded.', {}],
    ['without an answer on the recheck', { ...GOOD, concerns: ['fail' as const] }, 'Step 5 got no usable answer: LLM provider returned HTTP 529: overloaded.', {}],
  ])('%s: the run is what it was, and says why; what was asked and answered is kept apart', async (_what, script, error, answered) => {
    await accept(1);
    const before = await everything();
    expect((await comment(script)).code).toBe(1);
    expect(await run.summary()).toEqual({ ...before.summary, revisionFailed: { revision: 2, error, at: expect.any(String) } });
    expect(await without('9-review/comment')).toEqual(before.artefacts);
    expect(await json(`${ASIDE}/comment.json`)).toEqual({ id: 'SA1', base: 1, actor: 'An', note: COMMENT, at: NOW.toISOString(), ...answered });
    expect((await run.ending('raw.json')).map((a) => a.path)).toContain(`${ASIDE}/9-review/revision-2/patch/raw.json`);
    // Stage 4.5 goes on where it was.
    expect(await quantumStatus(run)).toMatchObject({ revision: 1, accepted: true });
  });

  it('cannot be drawn: no revision, and why', async () => {
    const before = await everything();
    const broken: typeof render = async () => ({ ok: false, displayed: { componentIds: [], relationshipIds: [], foldedRelationshipIds: [] }, findings: [{ ruleId: 'STEP8-RENDER-FAILED', severity: 'blocking', path: '', message: 'PlantUML jar not found.' }] });
    expect((await comment(GOOD, { render: broken })).code).toBe(1);
    expect((await run.summary())!.revisionFailed).toMatchObject({ revision: 2, error: expect.stringContaining('PlantUML jar not found.') });
    expect(await without('9-review/comment')).toEqual(before.artefacts);
  });

  it('settings the LLM cannot be called with: it says which one is missing and does not begin, so whoever started it closes the run', async () => {
    vi.mocked(loadConfigFromProcess).mockImplementation(() => { throw new Error('Missing required environment variable(s): LLM_API_KEY.'); });
    const before = await everything();
    const { code, calls } = await comment(GOOD);
    expect([code, calls]).toEqual([1, []]);
    expect(console.error).toHaveBeenLastCalledWith('Missing required environment variable(s): LLM_API_KEY.');
    // No number of a process: it is as the server left it (jobs.ts reads that nothing was asked of the model).
    expect(await run.summary()).toMatchObject({ status: 'running', phase: 'revise', pid: null });
    await closeRun(run, { status: 'failed', error: 'why' });
    expect(await run.summary()).toEqual({ ...before.summary, revisionFailed: expect.objectContaining({ error: 'why' }) });
    expect(await without('9-review/comment.json')).toEqual(before.artefacts);
  });

  it('stopped in the middle of a call, as run-case does it: the run is what it was, and the replies so far are kept', async () => {
    const before = await everything();
    await leaveComment(run, { base: 1, comment: COMMENT, actor: 'An' }, NOW);
    const scratch = new Scratch(run);
    let stop!: () => void;
    const waiting = new Promise<void>((resolve) => { stop = resolve; });
    const never = async () => { stop(); return new Promise<never>(() => {}); };
    void carryOut(run, scratch, { useCache: true }, { steps: scripted({ ...GOOD, scenarios: [never] }).steps, render });
    await waiting;
    await setAside(run, scratch);
    await closeRun(run, { status: 'stopped', error: 'The run was stopped.', at: NOW });
    expect(await run.summary()).toEqual({ ...before.summary, revisionFailed: { revision: 2, error: 'It was stopped.', at: NOW.toISOString() } });
    expect(await without('9-review/comment')).toEqual(before.artefacts);
    expect((await run.ending('raw.json')).map((a) => a.path)).toContain(`${ASIDE}/9-review/revision-2/remap/raw.json`);
    scratch.dispose();
  });

  describe('sent again', () => {
    const LATER = { at: new Date('2026-12-29T09:05:00.000Z') };

    it('after an error it is the same call, so what the model has answered already replays', async () => {
      const first = await comment({ ...GOOD, scenarios: ['fail'] });
      const again = await comment(GOOD, LATER);
      expect([first.code, again.code]).toEqual([1, 0]);
      expect(again.asked[0]).toEqual(first.asked[0]);
      expect(await run.summary()).not.toHaveProperty('revisionFailed');
      // Nobody took the ids of the revision that was not made, and what it asked is still there.
      expect((await json('model.json')).components.at(-1).id).toBe('C4');
      expect(await run.has(`${ASIDE}/5-interactions/rev-2/scenarios/raw.json`)).toBe(true);
    });

    it('after an answer it is another call, or the stored reply would come back for ever', async () => {
      await comment({ patch: [{ something: [] }] });
      const again = await comment({ patch: [{ declined: [{ issueId: 'SA2', reason: 'R4 buộc giữ chung.', question: '' }] }] }, LATER);
      expect(again.asked[0]!.user).toContain(`- [SA2] (reviewer) ${COMMENT}`);
      const third = await comment({ patch: ['fail'] }, { at: new Date('2026-12-29T09:10:00.000Z') });
      expect(third.asked[0]!.user).toContain('- [SA3] (reviewer)');
    });

    it('the one after a revision has the next number', async () => {
      await comment(GOOD);
      expect((await comment({ patch: ['fail'] }, { ...LATER, base: 2, note: 'Gộp lại.' })).asked[0]!.user).toContain('- [SA2] (reviewer) Gộp lại.');
      // Also when the reviewer has changed the model by hand in between.
      await revised([NEW], 2);
      expect((await comment({ patch: ['fail'] }, { ...LATER, base: 3, note: 'Gộp lại.' })).asked[0]!.user).toContain('- [SA3] (reviewer) Gộp lại.');
    });
  });

  it('tells whoever may stop it that the revision is being stored, before it is', async () => {
    const at: number[] = [];
    await comment(GOOD, { onStoring: () => { at.push(1); } });
    expect(at).toEqual([1]);
    await comment({ patch: ['fail'] }, { base: 2, onStoring: () => { at.push(2); } });
    expect(at).toEqual([1]);
  });

  it('without a comment waiting there is nothing to do, and the run is not touched', async () => {
    const before = await everything();
    const scratch = new Scratch(run);
    expect(await carryOut(run, scratch, { useCache: true }, { render })).toBe(1);
    scratch.dispose();
    expect(await everything()).toEqual(before);
  });

  describe('what the comment says is an answer of the Solution Architect', () => {
    const ASSUMED = 'Nhân viên phòng khám.';
    const NOTE = 'I1: không phải nhân viên, bác sĩ tự tạo slot khám.';
    const add = (id: string) => ({ addResponsibilities: [{ componentId: 'C1', text: 'Cho bác sĩ tạo slot khám.', requirementIds: ['R1'], basis: 'explicit', reason: 'r', issueIds: [id] }] });
    const nothingMore = { remap: [{ mappings: [] }], concerns: [{ concerns: [] }] };
    const questions = async () => (await json('model.json')).openQuestions.map((q: { id: string; assumedAnswer: string | null }) => [q.id, q.assumedAnswer]);
    const answersIn = (user: string) => /## Questions already answered by the Solution Architect\n(.*?)\n\n## /s.exec(user)?.[1] ?? '';

    it('a question it names is answered by it: every call has the answer and none the assumption, and it is open no more', async () => {
      expect(await questions()).toEqual([['I1', ASSUMED], ['RQ1', null]]);
      const { asked, calls } = await comment({ patch: [add('SA1')], ...nothingMore }, { note: NOTE });
      expect(calls).toEqual(['patch', 'remap', 'concerns']);
      for (const { name, user } of asked) {
        expect(answersIn(user), name).toBe(`1. [R1] Question: Ai tạo slot khám?\n   Answer: ${NOTE}`);
        // The pass is told what was assumed so far, beside the comment.
        expect(user.split(ASSUMED).length - 1, name).toBe(name === 'patch' ? 1 : 0);
        expect(user, name).not.toContain('Assumed answers');
      }
      expect(await questions()).toEqual([['RQ1', null]]);
      expect((await json('9-review/revision-2/request.json')).answers).toEqual([{ question: 'Ai tạo slot khám?', requirementIds: ['R1'], answer: NOTE }]);
    });

    it('it still is after an edit by hand, and for the next comment', async () => {
      await comment({ patch: [add('SA1')], ...nothingMore }, { note: NOTE });
      await revised([NEW], 2);
      expect(await questions()).toEqual([['RQ1', null]]);
      const { asked } = await comment({ patch: [add('SA2')], ...nothingMore, scenarios: [{ scenarios: [] }] }, { base: 3, note: 'Đặt lại lý do ranh giới của C1.' });
      for (const { name, user } of asked) {
        expect(answersIn(user), name).toMatch(new RegExp(`^1\\. \\[R1\\] Question: Ai tạo slot khám\\?\\n   Answer: ${NOTE.replace('.', '\\.')}\\n2\\. \\[\\] Question: What did the Solution Architect say of revision 3 .*\\n   Answer: Đặt lại lý do ranh giới của C1\\.$`));
        expect(user, name).not.toContain(ASSUMED);
      }
      expect(await questions()).toEqual([['RQ1', null]]);
    });

    it('a question it does not name stays as it is, though the comment is about the same requirement; what it says goes along all the same', async () => {
      const note = 'Bác sĩ tự tạo slot khám, theo R1.';
      const first = await comment({ patch: [add('SA1')], ...nothingMore }, { note });
      for (const { name, user } of first.asked) {
        expect(answersIn(user), name).toContain(`   Answer: ${note}`);
        expect(user, name).toContain(`Question: Ai tạo slot khám?\n   Answer: ${ASSUMED}`);
      }
      expect(await questions()).toEqual([['I1', ASSUMED], ['RQ1', null]]);
      expect((await json('model.json')).openQuestions[0].possiblyAnswered).toEqual([]);
    });

    it('a question of step 7: the record it was asked about is judged again, and open again when the answer does not settle it', async () => {
      const send = async (script: Record<string, Answer[]>, o: { base?: number; note: string }) => { const { calls } = await comment(script, o); return calls; };
      const partial = walk('S6', { componentIds: ['C3', 'C2'], status: 'partial', uncovered: 'Chưa component nào báo.' });
      expect(await send({ patch: [add('SA1')], ...nothingMore, scenarios: [{ scenarios: [partial] }] }, { note: 'RQ1: báo cho quản trị viên của phòng khám.' })).toEqual(['patch', 'remap', 'scenarios', 'concerns']);
      expect(await questions()).toEqual([['I1', ASSUMED]]);
      expect((await json('model.json')).openIssueIds).toEqual(['S6', 'M4']);
      expect((await settledIssues(run)).has('S6')).toBe(false);
      // Named again it is judged again, with both answers. A question that comes later keeps a number of its own.
      await send({ patch: [{ ...add('SA2'), declined: [{ issueId: 'SA2', reason: 'r', question: 'Báo bằng cách nào?' }] }], ...nothingMore, scenarios: [{ scenarios: [walk('S6', { componentIds: ['C3', 'C2'] })] }] }, { base: 2, note: 'RQ1: C1 làm việc đó.' });
      expect(await questions()).toEqual([['I1', ASSUMED], ['RQ2', null]]);
      expect((await json('model.json')).openIssueIds).toEqual(['M4']);
      expect((await storedRevision(run, 3)).answers.answered.map((a) => a.answer)).toEqual(['RQ1: báo cho quản trị viên của phòng khám.', 'RQ1: C1 làm việc đó.']);
    });

    it('nothing of it is kept when no revision comes of it', async () => {
      await comment({ patch: [{ declined: [{ issueId: 'SA1', reason: 'R1 nói khác.', question: '' }] }] }, { note: NOTE });
      expect(await questions()).toEqual([['I1', ASSUMED], ['RQ1', null]]);
      expect((await storedRevision(run, 1)).answers).toMatchObject({ answered: [], assumedAnswers: [{ answer: ASSUMED }] });
    });
  });

  describe('what the comment names', () => {
    const add = { addResponsibilities: [change({ componentId: 'C1', text: 'Báo cho quản trị viên khi truy cập bị chặn.', requirementIds: ['R2'], basis: 'explicit' })] };

    it('a scenario is walked again, open or not, although the change does not touch it', async () => {
      for (const [n, id] of [[1, 'S6'], [2, 'S5']] as const) {
        const { calls } = await comment({ patch: [{ ...add, addResponsibilities: add.addResponsibilities.map((a) => ({ ...a, issueIds: [`SA${n}`] })) }], remap: [{ mappings: [] }], scenarios: [{ scenarios: [walk(id, { componentIds: ['C3', 'C2', 'C1'] })] }], concerns: [{ concerns: [] }] }, { base: n, note: `${id}: báo cho quản trị viên.` });
        expect(calls).toEqual(['patch', 'remap', 'scenarios', 'concerns']);
        expect((await json(`5-interactions/rev-${n + 1}/output.json`)).scenarios.find((s: { id: string }) => s.id === id)).toMatchObject({ status: 'covered', componentIds: ['C3', 'C2', 'C1'] });
      }
      expect((await settledIssues(run)).has('S6')).toBe(true);
    });

    it('a target of the mapping is mapped again, also one that is covered', async () => {
      const { asked } = await comment({ patch: [add], remap: [{ mappings: [{ target: 'R4#1', status: 'partial', primaryResponsibilityIds: ['C2.R1'], supportingResponsibilityIds: [], uncovered: 'Chưa nói người đã nghỉ việc.' }] }], concerns: [{ concerns: [] }] }, { note: 'R4 AC1 chưa đủ: người đã nghỉ việc vẫn xem được.' });
      expect(asked[1]!.user).toMatch(/## Targets to map now\n- R2\n- R2#1\n- R2#2\n- R4#1\n\n/);
      expect((await json('model.json')).openIssueIds).toEqual(['M4', 'M11']);
    });
  });
});

describe('two revisions in a row', () => {
  it('edits, then a comment: the pass is told of the edits, walks what they left unwalked, and gives no id twice', async () => {
    await revised([...SPLIT, { op: 'remove_responsibility', responsibilityId: 'C2.R3' }, { op: 'drop_relationship', relationshipId: 'REL1' }]);
    const answer = {
      newComponents: [{ key: 'N1', name: 'Thông báo', kind: 'component', purpose: 'p', boundaryRationale: 'b', reason: 'r', issueIds: ['SA1'] }],
      addResponsibilities: [{ componentId: 'C2', text: 'Biết ai đang hỏi.', requirementIds: ['R4'], basis: 'inferred', reason: 'r', issueIds: ['SA1'] }, { componentId: 'N1', text: 'Báo cho bệnh nhân.', requirementIds: ['R2'], basis: 'inferred', reason: 'r', issueIds: ['SA1'] }],
      addRelationships: [{ from: 'C1', to: 'N1', capability: 'báo đã hủy', requirementIds: ['R2'], basis: 'inferred', rationale: 'r', issueIds: ['SA1'] }],
    };
    const flagged = (await json('5-interactions/rev-2/output.json')).scenarios.filter((s: { judgedBeforeEdit?: boolean }) => s.judgedBeforeEdit).map((s: { id: string }) => s.id);
    expect(flagged).toEqual(['S3', 'S4', 'S5', 'S6']);
    await leaveComment(run, { base: 2, comment: 'Thêm phần báo cho bệnh nhân.', actor: 'Bình' }, NOW);
    const llm = scripted({ patch: [answer], remap: [{ mappings: [] }], modes: [{ modes: [{ relationshipId: 'REL5', mode: 'async' }] }], scenarios: [{ scenarios: flagged.map((id: string) => walk(id, { componentIds: ['C1'] })) }], concerns: [{ concerns: [] }], proposals: [{ proposals: [] }] });
    const scratch = new Scratch(run);
    expect(await carryOut(run, scratch, { useCache: true }, { steps: llm.steps, render })).toBe(0);
    scratch.dispose();

    const [patch] = llm.asked;
    expect(patch!.user).toContain('- the Solution Architect made the changes that follow by hand, saying: "Tách phần của nhân viên."\n- Added the component "Tra cứu phòng khám": Cho nhân viên xem dữ liệu.\n');
    // The proposals because the edits moved OP4.
    expect(llm.asked.map((a) => a.name)).toEqual(['patch', 'remap', 'modes', 'scenarios', 'concerns', 'proposals']);
    const model = await json('model.json');
    expect(model.revision).toBe(3);
    // C4, C2.R3, REL3 and REL4 have been given out, C2.R2 and REL1 too: none comes back.
    expect(model.components.map((c: { id: string }) => c.id)).toEqual(['C1', 'C2', 'C3', 'C4', 'C5']);
    expect(model.components[1].responsibilities.map((r: { id: string }) => r.id)).toEqual(['C2.R1', 'C2.R4']);
    expect(model.relationships.map((r: { id: string; mode: string }) => `${r.id} ${r.mode}`)).toEqual(['REL2 sync', 'REL4 sync', 'REL5 async']);
    const all = (await Promise.all([0, 1, 2, 3].map((n) => json(`5-interactions/rev-${n}/output.json`)))).flatMap((o) => o.concerns.map((c: { id: string; description: string }) => `${c.id} ${c.description}`));
    expect(new Set(all.map((x) => x.split(' ')[0])).size).toBe(new Set(all).size);
    // Nothing is left that nobody has walked since the edits.
    expect((await json('5-interactions/rev-3/output.json')).scenarios.some((s: { judgedBeforeEdit?: boolean }) => s.judgedBeforeEdit)).toBe(false);
    expect((await revisionsOf(run)).map((r) => [r.revision, r.kind, r.actor, r.hasDiagram])).toEqual([[0, null, null, false], [1, null, null, true], [2, 'edits', 'An', true], [3, 'comment', 'Bình', true]]);
    expect(await run.text('revisions/rev-2/diagram.svg')).toBe('<svg id="rev-2"/>');
  });

  /** A comment that changes a rationale and nothing else. */
  const rationale = (id: string): Record<string, Answer[]> => ({ patch: [{ updateRationales: [{ componentId: 'C1', boundaryRationale: `Vì ${id}.`, reason: 'r', issueIds: [id] }] }], remap: [{ mappings: [] }], scenarios: [{ scenarios: [] }], concerns: [{ concerns: [] }], proposals: [{ proposals: [] }] });

  it('boundaries are proposed again once the reviewer has moved an operation, also on a comment that moves none', async () => {
    await revised([{ op: 'move_operation', operationId: 'OP4', to: 'C1' }]);
    await revised([{ op: 'edit_component', componentId: 'C1', name: 'Lịch hẹn', purpose: null }], 2);
    expect((await comment(rationale('SA1'), { base: 3 })).calls).toContain('proposals');
    expect((await comment(rationale('SA2'), { base: 4 })).calls).not.toContain('proposals');
  });

  it('the recheck of a comment is told of the edits by hand since a model judged this one: they have caused what it finds too', async () => {
    await revised([{ op: 'move_operation', operationId: 'OP4', to: 'C1' }], 1, 'Một.');
    await revised([{ op: 'drop_relationship', relationshipId: 'REL1' }], 2, 'Hai.');
    const told = ({ asked }: { asked: { name: string; user: string }[] }, name: string) => /## What the last pass changed\n(.*?)\n\n## /s.exec(asked.find((a) => a.name === name)!.user)![1]!.split('\n');
    const first = await comment(rationale('SA1'), { base: 3 });
    for (const name of ['scenarios', 'concerns']) {
      expect(told(first, name)).toEqual([
        '- the Solution Architect made the changes that follow by hand, saying: "Một."', expect.stringMatching(/^- Moved the operation /),
        '- the Solution Architect made the changes that follow by hand, saying: "Hai."', expect.stringMatching(/^- Dropped the dependency /),
        '- gave Quản lý lịch hẹn a new boundary rationale (why: r)',
      ]);
    }
    // The next one looks at a model that has been judged since.
    expect(told(await comment(rationale('SA2'), { base: 4 }), 'concerns')).toEqual(['- gave Quản lý lịch hẹn a new boundary rationale (why: r)']);
  });

  it('a comment, then edits: what the pass asked and settled is still there', async () => {
    await leaveComment(run, { base: 1, comment: 'Ghi thêm thời hạn hủy.', actor: null }, NOW);
    const answer = {
      addResponsibilities: [{ componentId: 'C1', text: 'Từ chối hủy quá hạn.', requirementIds: ['R2'], basis: 'inferred', reason: 'r', issueIds: ['SA1'] }],
      declined: [{ issueId: 'SA1', reason: 'Input không nói hạn.', question: 'Hạn hủy là bao lâu?' }],
    };
    const scratch = new Scratch(run);
    const llm = scripted({ patch: [answer], remap: [{ mappings: [] }], concerns: [{ concerns: [{ concernId: 'none', kind: 'overlapping_responsibility', componentIds: ['C1'], responsibilityIds: ['C1.R5'], requirementIds: ['R2'], description: 'Trùng với C1.R5.' }] }] });
    expect(await carryOut(run, scratch, { useCache: true }, { steps: llm.steps, render })).toBe(0);
    scratch.dispose();
    expect((await json('model.json')).openIssueIds).toEqual(['CN3', 'M4']);

    await revised([{ op: 'remove_responsibility', responsibilityId: 'C1.R6' }], 2, 'Bỏ lại.');
    const model = await json('model.json');
    expect(model.questions.map((q: { question: string }) => q.question)).toEqual(['Báo cho ai khi truy cập bị chặn?', 'Hạn hủy là bao lâu?']);
    expect(model.openQuestions.map((q: { id: string }) => q.id)).toEqual(['I1', 'RQ1', 'RQ2']);
    expect(model.openIssueIds).toContain('CN3');
    expect((await storedRevision(run, 3)).decided.retired).toEqual(['C2.R2', 'REL3', 'C1.R6']);
  });
});
