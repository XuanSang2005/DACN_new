import { readFileSync } from 'node:fs';
import { computeIntegration, decideIntegration, integrationStatus, resolveFinding } from './integration-run.js';
import { checkPartition, confirmPartition, recordRound } from './quantum-run.js';
import { describe, expect, it } from 'vitest';
import { buildDeployment, type DeploymentFact, type FactsResult } from '../steps/14-deployment/step.js';
import { MemoryRunStore } from '../store/memory-run-store.js';
import { deploymentInput } from './deployment-input.js';
import { runOf, type RunHandle } from '../store/run-store.js';
import {
  computeDeployment, decideDeployment, DeploymentBadRequest, type DeploymentDeps, DeploymentLlmFailed, DeploymentRefused, deploymentDiagram, deploymentStatus,
  editPlacement, reviewFact,
} from './deployment-run.js';

const gold = (name: string) => JSON.parse(readFileSync(new URL(`../../cases/clinic/gold/${name}.json`, import.meta.url), 'utf8'));
const input = JSON.parse(readFileSync(new URL('../../cases/clinic/input.json', import.meta.url), 'utf8'));
const NOW = new Date('2026-12-05T00:00:00.000Z');
const LATER = new Date('2026-12-05T01:00:00.000Z');

const INTEGRATION = {
  quanta: [
    { id: 'Q1', componentIds: ['C1'], name: 'Quản lý lịch hẹn', style: 'unknown', styleSource: 'none', distribution: 'unknown' },
    { id: 'Q2', componentIds: ['C2'], name: 'Kiểm soát truy cập', style: 'unknown', styleSource: 'none', distribution: 'unknown' },
    { id: 'Q3', componentIds: ['C3'], name: 'Tra cứu dữ liệu', style: 'unknown', styleSource: 'none', distribution: 'unknown' },
  ],
  connectors: [{ id: 'X1', fromQuantum: 'Q3', toQuantum: 'Q2', communication: 'sync', consistency: 'unknown', coordination: 'unknown', kind: 'call',
    relationshipIds: ['REL1'], edgeIds: ['REL1'], storeIds: [], sourceRequirementIds: ['R4'], basis: 'inferred' }],
};

const ISSUES = [
  { id: 'I1', kind: 'business_gap', requirementIds: ['R2'], summary: 's', affects: 'a', question: 'Ai được phép hủy lịch?', options: ['a', 'b', 'c'], recommended: 0, neededBy: 'component_modelling', raisedBy: '1-clarify', status: 'open', answer: null },
  { id: 'I7', kind: 'business_gap', requirementIds: ['R3'], summary: 's', affects: 'a', question: 'Tải dự kiến khi vận hành là bao nhiêu?', options: ['Chưa biết tải vận hành.', 'b', 'c'], recommended: 0, neededBy: 'later', raisedBy: '1-clarify', status: 'open', answer: null },
];

const facts = (): DeploymentFact[] => [
  { id: 'F1', requirementId: 'R5', kind: 'location', appliesTo: 'system', statement: 'App và database chạy local.', basis: 'explicit', review: 'proposed' },
  { id: 'F2', requirementId: 'R3', kind: 'load', appliesTo: 'system', statement: 'Tải vận hành chưa biết.', basis: 'unknown', review: 'proposed' },
];

function fakeDeps(result: () => FactsResult = () => ({ facts: facts(), findings: [], usage: null })): { deps: Partial<DeploymentDeps>; calls: number[] } {
  const calls: number[] = [];
  return {
    calls,
    deps: {
      extractFacts: async () => { calls.push(1); return result(); },
      buildDeployment: (i, f, e, o) => buildDeployment(i, f, e, { ...o, draw: false }),
    },
  };
}

const GROUPS = [['C1'], ['C2'], ['C3']];

async function clinicRun({ accepted = true, integration = true } = {}): Promise<RunHandle> {
  const run = runOf(new MemoryRunStore(), 'clinic', 'r1');
  await run.ensure();
  await run.writeJson('0-input/output.json', input);
  await run.writeJson('1-clarify/output.json', { issues: ISSUES });
  await run.writeJson('2-workflows/output.json', gold('2-workflows').analysis);
  await run.writeJson('3-components/output.json', gold('3-components').output);
  await run.writeJson('4-mapping/output.json', gold('4-mapping').output);
  await run.writeJson('6-characteristics/rev-0/output.json', gold('6-characteristics').output);
  await run.writeJson('model.json', { revision: 0, stopped: 'no_issues', openIssueIds: [], ...gold('model') });
  if (accepted) await run.writeJson('9-review/reviews.json', { reviews: [{ id: 'V1', revision: 0, decision: 'accept', comment: 'ok', reviewedAt: 'x', stopped: 'no_issues', openIssueIds: [] }] });
  if (integration && accepted) {
    // Stage 4.7 computed for real on a confirmed 4.5 selection, so 4.8 reads it as it does on a run.
    await recordRound(run, { actor: 'reviewer', rationale: 'Checked.' }, NOW);
    await checkPartition(run, { groups: GROUPS }, NOW);
    await confirmPartition(run, { groups: GROUPS, actor: 'reviewer', rationale: 'Checked.' }, NOW);
    await computeIntegration(run, NOW);
  }
  return run;
}

describe('stage 4.8 on a run', () => {
  it('refuses without an accepted revision or a computed 4.7, and says why', async () => {
    const notAccepted = await clinicRun({ accepted: false });
    await expect(computeDeployment(notAccepted, fakeDeps())).rejects.toThrow(/no Human Review "accept"/);
    expect((await deploymentStatus(notAccepted)).reason).toMatch(/no Human Review "accept"/);
    const noIntegration = await clinicRun({ integration: false });
    await expect(computeDeployment(noIntegration, fakeDeps())).rejects.toThrow(DeploymentRefused);
    const status = await deploymentStatus(noIntegration);
    expect(status).toMatchObject({ accepted: true, integration: { computed: false }, model: null });
    expect(status.reason).toMatch(/Stage 4.7 has not been computed/);
  });

  it('computes: facts, model, findings, diagram text, later questions with assumed answers and the trace', async () => {
    const run = await clinicRun();
    const status = await computeDeployment(run, fakeDeps(), NOW);
    expect(status.reason).toBeNull();
    expect(status.integration).toMatchObject({ computed: true, approved: false, decision: null });
    expect(status.model?.environment.kind).toBe('local');
    expect(status.model?.nodes.map((n) => n.id)).toEqual(['N1']);
    expect(status.deployedElements).toEqual([{ nodeId: 'N1', componentIds: ['C1', 'C2', 'C3'] }]);
    expect(status.findings.map((f) => f.ruleId)).toEqual(['STEP14-PROVISIONAL', 'STEP14-PLACEMENT-ASSUMED']);
    expect(status.laterQuestions).toEqual([{ id: 'I7', requirementIds: ['R3'], question: 'Tải dự kiến khi vận hành là bao nhiêu?', answer: null, assumedAnswer: 'Chưa biết tải vận hành.' }]);
    expect(status.trace.C1?.some((t) => t.requirementId === 'R1' && t.label === 'explicit')).toBe(true);
    expect(status.stale).toBe(false);
    expect(await run.text('14-deployment/rev-0/deployment.puml')).toContain('<<environment.local>>');
    expect(await run.json('14-deployment/rev-0/input.json')).toMatchObject({ quanta: INTEGRATION.quanta });
    expect(await deploymentDiagram(run, 'svg')).toBeNull();
  });

  it('a question a comment of the reviewer has answered is one of the Solution Architect here too (ADR 0023)', async () => {
    const run = await clinicRun();
    const [question, requirementIds] = ['Tải dự kiến khi vận hành là bao nhiêu?', ['R3']];
    // Revision 1, from a comment that names I7. Everything else of it is as on revision 0.
    await run.writeJson('model.json', { ...(await run.json('model.json')), revision: 1 });
    await run.writeJson('9-review/revision-1/output.json', { model: { revision: 1, components: gold('3-components').output.components }, mapping: gold('4-mapping').output, changes: [], questions: [] });
    await run.writeJson('9-review/revision-1/request.json', { kind: 'comment', answers: [{ question, requirementIds, answer: 'I7: 200 người dùng mỗi ngày.' }, { question: 'What did he say?', requirementIds: [], answer: 'x' }] });
    await run.writeJson('13-integration/rev-1/output.json', await run.json('13-integration/rev-0/output.json'));
    const later = async () => (await deploymentInput(run, 1)).laterQuestions;
    expect(await later()).toEqual([{ id: 'I7', requirementIds, question, answer: 'I7: 200 người dùng mỗi ngày.', assumedAnswer: null }]);
    // Answered before the build as well: both, in order, since the comment may only add to it.
    await run.writeJson('answers.json', { answers: [{ question, requirementIds, answer: '100 người dùng.' }] });
    expect(await later()).toEqual([{ id: 'I7', requirementIds, question, answer: '100 người dùng. I7: 200 người dùng mỗi ngày.', assumedAnswer: null }]);
  });

  it('hands on what each component rests on and cites, without making models computed before that STALE', async () => {
    const run = await clinicRun();
    const model = (await run.json<any>('model.json'))!;
    const record = (basis: string) => ({ id: 'x', text: 't', sourceRequirementIds: ['R5'], basis });
    model.components.push(
      { id: 'C8', name: 'SMS gateway', kind: 'external_system', purpose: 'p', boundaryRationale: null, responsibilities: [record('unknown')] },
      { id: 'C9', name: 'Insurance', kind: 'external_system', purpose: 'p', boundaryRationale: null, responsibilities: [record('unknown')] },
    );
    const rel = (id: string, to: string, basis: string) => ({ id, from: 'C1', to, capability: 'c', sourceRequirementIds: ['R5'], basis, mode: 'unknown', rationale: null });
    model.relationships.push(rel('REL8', 'C8', 'unknown'), rel('REL9', 'C9', 'inferred'));
    await run.writeJson('model.json', model);
    await computeIntegration(run, NOW);
    const status = await computeDeployment(run, fakeDeps(), NOW);
    const input = (await run.json<any>('14-deployment/rev-0/input.json'))!;
    expect(input.components.map((c: any) => [c.id, c.basis, c.requirementIds])).toEqual([
      ['C1', 'explicit', ['R1', 'R2']], ['C2', 'explicit', ['R4']], ['C3', 'explicit', ['R4']], ['C8', 'unknown', ['R5']], ['C9', 'inferred', ['R5']],
    ]);
    expect(status.model!.nodes.filter((n) => n.origin === 'external').map((n) => [n.name, n.basis])).toEqual([['SMS gateway', 'unknown'], ['Insurance', 'inferred']]);

    // An input stored before the two fields existed: still current, and the next edit derives the model from the full one.
    await run.writeJson('14-deployment/rev-0/input.json', { ...input, components: input.components.map(({ basis: _b, requirementIds: _r, ...c }: any) => c) });
    expect((await deploymentStatus(run)).stale).toBe(false);
    const edited = await editPlacement(run, { artifactId: 'A1', nodeId: 'N1' }, fakeDeps(), LATER);
    expect(edited.model!.nodes.find((n) => n.name === 'Insurance')!.basis).toBe('inferred');
  });

  it('keeping every artifact where it is answers the assumed-placement finding', async () => {
    const run = await clinicRun();
    const fake = fakeDeps();
    const computed = await computeDeployment(run, fake, NOW);
    expect(computed.findings.map((f) => f.ruleId)).toContain('STEP14-PLACEMENT-ASSUMED');
    let status = computed;
    for (const d of computed.model!.deployments) status = await editPlacement(run, { artifactId: d.artifactId, nodeId: d.nodeId, comment: 'One machine is right.' }, fake, LATER);
    expect(status.findings.map((f) => f.ruleId)).not.toContain('STEP14-PLACEMENT-ASSUMED');
    expect(status.model!.deployments.every((d) => d.basis === 'explicit' && d.nodeId === 'N1')).toBe(true);
  });

  it('records an edit with what its ids stand for, so it stays with that record when a fact is reviewed later', async () => {
    const run = await clinicRun();
    const client = (id: string, requirementId: string): DeploymentFact => ({ id, requirementId, kind: 'client', appliesTo: 'system', statement: `Client of ${requirementId}.`, basis: 'explicit', review: 'proposed' });
    const fake = fakeDeps(() => ({ facts: [...facts(), client('F3', 'R3'), client('F4', 'R4')], findings: [], usage: null }));
    const computed = await computeDeployment(run, fake, NOW);
    const at = (status: typeof computed, factId: string) => {
      const artifact = status.model!.artifacts.find((a) => a.kind === 'client_app' && a.factIds.includes(factId))!;
      return { id: artifact.id, node: status.model!.nodes.find((n) => n.id === status.model!.deployments.find((d) => d.artifactId === artifact.id)!.nodeId)!.name };
    };
    const { id } = at(computed, 'F4');
    await expect(editPlacement(run, { artifactId: id, nodeId: 'N1', about: { artifact: { key: 'quantum Q1', name: 'x' } } }, fake)).rejects.toThrow(DeploymentBadRequest); // the server says what it is about
    await editPlacement(run, { artifactId: id, newNode: { name: 'Kiosk', kind: 'client_device' } }, fake, LATER);
    expect(await run.json('14-deployment/rev-0/placements.json')).toEqual({ edits: [expect.objectContaining({ id: 'E1', artifactId: id, about: { artifact: { key: 'client fact F4', name: 'Client · R4' } } })] });
    const after = await reviewFact(run, { factId: 'F3', action: 'reject' }, fake, LATER);
    expect(at(after, 'F4')).toEqual({ id: at(computed, 'F3').id, node: 'Kiosk' }); // renumbered, still where the reviewer put it
    expect(after.findings.map((f) => f.ruleId)).not.toContain('STEP14-DANGLING-REF');

    // An edit stored before names were: by its id, as it was.
    const { edits } = (await run.json<{ edits: any[] }>('14-deployment/rev-0/placements.json'))!;
    await run.writeJson('14-deployment/rev-0/placements.json', { edits: edits.map(({ about: _, ...e }) => ({ ...e, artifactId: 'A1' })) });
    const old = await reviewFact(run, { factId: 'F1', action: 'accept' }, fake, LATER);
    expect(old.model!.nodes.find((n) => n.id === old.model!.deployments[0]!.nodeId)!.name).toBe('Kiosk');
  });

  it('a provider failure records nothing and says why', async () => {
    const run = await clinicRun();
    const { deps } = fakeDeps(() => ({ facts: [], findings: [{ ruleId: 'LLM-HTTP-ERROR', severity: 'blocking', path: '', message: 'HTTP 500 from the provider' }], usage: null }));
    await expect(computeDeployment(run, { deps }, NOW)).rejects.toThrow(DeploymentLlmFailed);
    expect((await deploymentStatus(run)).model).toBeNull();
  });

  it('placement edits re-derive the model without a call; bad ones are 400', async () => {
    const run = await clinicRun();
    const fake = fakeDeps();
    await computeDeployment(run, fake, NOW);
    await expect(editPlacement(run, { artifactId: 'A9', nodeId: 'N1' }, fake, NOW)).rejects.toThrow(DeploymentBadRequest);
    await expect(editPlacement(run, { artifactId: 'A1' }, fake, NOW)).rejects.toThrow(DeploymentBadRequest);
    const moved = await editPlacement(run, { artifactId: 'A2', newNode: { name: 'Auth server', kind: 'physical_host' }, comment: 'secure apart' }, fake, LATER);
    expect(fake.calls).toHaveLength(1);
    expect(moved.placements.map((e) => e.id)).toEqual(['E1']);
    expect(moved.model?.paths).toEqual([expect.objectContaining({ connectorIds: ['X1', 'X3'] })]); // X1 C1→C2 (REL2) and X3 C3→C1 (REL3) now cross the new node
    const kind = await editPlacement(run, { nodeId: 'N1', kind: 'physical_host' }, fake, LATER);
    expect(kind.model?.nodes[0]).toMatchObject({ kind: 'physical_host', basis: 'explicit' });
  });

  it('fact reviews: accept clears the provisional mark, edits are checked, rejected facts are not used', async () => {
    const run = await clinicRun();
    const fake = fakeDeps();
    await computeDeployment(run, fake, NOW);
    const accepted = await reviewFact(run, { factId: 'F2', action: 'accept' }, fake, LATER);
    expect(accepted.facts.find((f) => f.id === 'F2')?.review).toBe('accepted');
    expect(accepted.findings.map((f) => f.ruleId)).not.toContain('STEP14-PROVISIONAL');
    await expect(reviewFact(run, { factId: 'F9', action: 'accept' }, fake)).rejects.toThrow(DeploymentBadRequest);
    await expect(reviewFact(run, { factId: 'F1', action: 'edit', appliesTo: 'Q9' }, fake)).rejects.toThrow(DeploymentBadRequest);
    await expect(reviewFact(run, { factId: 'F1', action: 'edit' }, fake)).rejects.toThrow(DeploymentBadRequest);
    const rejected = await reviewFact(run, { factId: 'F1', action: 'reject' }, fake, LATER);
    expect(rejected.model?.environment.kind).toBe('unspecified');
  });

  it('decisions are append-only, provisional with outstanding items, and no longer current after an edit', async () => {
    const run = await clinicRun();
    const fake = fakeDeps();
    await computeDeployment(run, fake, NOW);
    await expect(decideDeployment(run, { decision: 'HUMAN_REJECTED', comment: ' ' })).rejects.toThrow(DeploymentBadRequest);
    await expect(decideDeployment(run, { decision: 'MAYBE' })).rejects.toThrow(DeploymentBadRequest);
    const approved = await decideDeployment(run, { decision: 'HUMAN_APPROVED', comment: 'ok for now' }, LATER);
    expect(approved.decisions).toEqual([expect.objectContaining({ id: 'D1', decision: 'HUMAN_APPROVED', provisional: true, current: true })]);
    expect(approved.decisions[0]!.outstanding).toEqual(expect.arrayContaining(['1 × STEP14-PLACEMENT-ASSUMED', '2 fact(s) not reviewed', 'stage 4.7 is not approved']));
    const edited = await editPlacement(run, { nodeId: 'N1', kind: 'physical_host' }, fake, LATER);
    expect(edited.decisions[0]!.current).toBe(false);
    const rejected = await decideDeployment(run, { decision: 'HUMAN_REJECTED', comment: 'split auth' }, LATER);
    expect(rejected.decisions.map((d) => [d.id, d.current])).toEqual([['D1', false], ['D2', true]]);
  });

  it('a changed 4.7 makes the model STALE and refuses a decision; a new computation resets reviews and edits, keeps decisions', async () => {
    const run = await clinicRun();
    const fake = fakeDeps();
    await computeDeployment(run, fake, NOW);
    await reviewFact(run, { factId: 'F1', action: 'accept' }, fake, NOW);
    await editPlacement(run, { artifactId: 'A2', newNode: { name: 'x', kind: 'unknown' } }, fake, NOW);
    await decideDeployment(run, { decision: 'HUMAN_REJECTED', comment: 'later' }, NOW);
    await run.writeJson('13-integration/rev-0/output.json', { ...INTEGRATION, connectors: [] });
    expect((await deploymentStatus(run)).stale).toBe(true);
    await expect(decideDeployment(run, { decision: 'HUMAN_APPROVED' })).rejects.toThrow(/STALE/);
    const again = await computeDeployment(run, fake, LATER);
    expect(again).toMatchObject({ stale: false, placements: [] });
    expect(again.facts.every((f) => f.review === 'proposed')).toBe(true);
    expect(again.decisions).toHaveLength(1);
    expect(fake.calls).toHaveLength(2);
  });

  it('reports a provisional or STALE 4.7 without refusing', async () => {
    const run = await clinicRun();
    // Approve 4.7 for real: every warning kept as outstanding, so the approval is provisional.
    const before = await integrationStatus(run);
    for (const f of before.findings.filter((x) => x.severity === 'warning')) {
      await resolveFinding(run, { findingId: f.id, resolution: 'accepted_outstanding', comment: 'Known.' }, NOW);
    }
    await decideIntegration(run, { decision: 'HUMAN_APPROVED', comment: 'Provisional for now.' }, NOW);
    const status = await computeDeployment(run, fakeDeps(), NOW);
    expect(status.integration).toMatchObject({ approved: true, provisional: true, stale: false });
    // A different 4.5 selection changes 4.7's input, so 4.7 is STALE; 4.8 reports it without refusing.
    const other = [['C1', 'C2'], ['C3']];
    await checkPartition(run, { groups: other }, NOW);
    await confirmPartition(run, { groups: other, actor: 'reviewer', rationale: 'Regrouped.' }, NOW);
    expect((await deploymentStatus(run)).integration).toMatchObject({ stale: true });
  });

  it('does not let a model be decided, or an earlier approval count, while the 4.7 it rests on is STALE', async () => {
    const run = await clinicRun();
    await computeDeployment(run, fakeDeps(), NOW);
    expect((await decideDeployment(run, { decision: 'HUMAN_APPROVED', comment: 'ok' }, NOW)).decisions).toMatchObject([{ id: 'D1', current: true }]);
    const other = [['C1', 'C2'], ['C3']];
    await checkPartition(run, { groups: other }, NOW);
    await confirmPartition(run, { groups: other, actor: 'reviewer', rationale: 'Regrouped.' }, NOW);
    const status = await deploymentStatus(run);
    expect(status).toMatchObject({ stale: false, integration: { stale: true }, decisions: [{ id: 'D1', current: false }] });
    await expect(decideDeployment(run, { decision: 'HUMAN_APPROVED', comment: 'again' }, NOW)).rejects.toThrow(/4\.7 is STALE/);
  });

  it('gives the diagram source of the last computation', async () => {
    const run = await clinicRun();
    expect(await deploymentDiagram(run, 'puml')).toBeNull();
    await computeDeployment(run, fakeDeps(), NOW);
    expect(await deploymentDiagram(run, 'puml')).toContain('@startuml');
  });
});
