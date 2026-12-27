import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MemoryRunStore } from '../store/memory-run-store.js';
import { runOf, type RunHandle } from '../store/run-store.js';
import {
  computeIntegration, decideIntegration, IntegrationBadRequest, IntegrationRefused, integrationStatus, resolveFinding,
} from './integration-run.js';
import { checkPartition, confirmPartition, recordRound, startNextRound } from './quantum-run.js';
import { computeStyle, decideStyle } from './style-run.js';

const gold = (name: string) => JSON.parse(readFileSync(new URL(`../../cases/clinic/gold/${name}.json`, import.meta.url), 'utf8'));
const input = JSON.parse(readFileSync(new URL('../../cases/clinic/input.json', import.meta.url), 'utf8'));
const NOW = new Date('2026-12-05T00:00:00.000Z');
const WHO = { actor: 'reviewer', rationale: 'Checked.' };
const GROUPS = [['C1'], ['C2', 'C3']];
/** PlantUML is not run in these tests. */
const DRAW = { render: async () => ({ svg: '<svg>system</svg>' }) };

/** A clinic run at revision 0 from the gold fixtures; `performance` counts as architectural so 4.6 can recommend. */
async function clinicRun(accepted = true): Promise<RunHandle> {
  const run = runOf(new MemoryRunStore(), 'clinic', 'r1');
  await run.ensure();
  await run.writeJson('0-input/output.json', input);
  await run.writeJson('2-workflows/output.json', gold('2-workflows').analysis);
  await run.writeJson('3-components/output.json', gold('3-components').output);
  await run.writeJson('4-mapping/output.json', gold('4-mapping').output);
  await run.writeJson('5-interactions/rev-0/output.json', gold('5-interactions').output);
  const characteristics = gold('6-characteristics').output;
  characteristics.characteristics = characteristics.characteristics.map((c: { quality: string }) => (c.quality === 'performance' ? { ...c, architectural: true } : c));
  await run.writeJson('6-characteristics/rev-0/output.json', characteristics);
  await run.writeJson('model.json', { revision: 0, stopped: 'no_issues', openIssueIds: [], ...gold('model') });
  if (accepted) await run.writeJson('9-review/reviews.json', { reviews: [{ id: 'V1', revision: 0, decision: 'accept', comment: 'ok', reviewedAt: 'x', stopped: 'no_issues', openIssueIds: [] }] });
  return run;
}

async function confirmQuanta(run: RunHandle, groups = GROUPS) {
  await recordRound(run, { ...WHO, keepShared: { D1: true, D2: true } }, NOW);
  await checkPartition(run, { groups }, NOW);
  await confirmPartition(run, { groups, ...WHO }, NOW);
}

describe('stage 4.7 on a run', () => {
  it('refuses without an accepted revision or a confirmed 4.5 selection', async () => {
    const unaccepted = await clinicRun(false);
    await expect(computeIntegration(unaccepted, NOW, DRAW)).rejects.toThrow(/no Human Review "accept"/);
    expect(await integrationStatus(unaccepted)).toMatchObject({ revision: 0, accepted: false, output: null });
    const run = await clinicRun();
    await expect(computeIntegration(run, NOW, DRAW)).rejects.toThrow(IntegrationRefused);
    expect((await integrationStatus(run)).reason).toMatch(/no confirmed quantum selection/);
  });

  it('computes on the confirmed quanta and writes input, output and findings under 13-integration/rev-0', async () => {
    const run = await clinicRun();
    await confirmQuanta(run);
    const status = await computeIntegration(run, NOW, DRAW);
    expect(status).toMatchObject({ revision: 0, accepted: true, reason: null, stale: false, readiness: { groups: GROUPS, style: { status: 'none' } } });
    expect(status.output!.connectors.map((c) => [c.id, c.fromQuantum, c.toQuantum, c.kind])).toEqual([['X1', 'Q1', 'Q2', 'call'], ['X2', 'Q2', 'Q1', 'unknown']]);
    expect(status.output!.computedAt).toBe(NOW.toISOString());
    const stored = await run.json('13-integration/rev-0/output.json');
    expect(stored).toMatchObject({ quanta: [{ id: 'Q1' }, { id: 'Q2' }], connectors: [{ id: 'X1' }, { id: 'X2' }], inputDigest: expect.any(String) });
    expect(await run.json('13-integration/rev-0/input.json')).toMatchObject({ selection: { groups: GROUPS }, scenarios: expect.any(Array) });
    expect((await run.json<unknown[]>('13-integration/rev-0/findings.json'))!.length).toBe(status.findings.length);
    expect(await run.text('13-integration/rev-0/system.puml')).toMatch(/package "[^"]*Quantum Q1 [^"]*«style unknown»[^"]*" as Q1[\s\S]*Q1 ---> Q2 : X1 call\\nsync\/unknown\/unknown/);
    expect(await run.text('13-integration/rev-0/system.svg')).toBe('<svg>system</svg>');
  });

  it('keeps the result without a drawing when PlantUML fails, with an info finding', async () => {
    const run = await clinicRun();
    await confirmQuanta(run);
    const status = await computeIntegration(run, NOW, { render: async () => ({ error: 'PlantUML jar not found.' }) });
    expect(status.findings.at(-1)).toMatchObject({ ruleId: 'STEP13-RENDER-FAILED', severity: 'info', message: expect.stringContaining('jar not found') });
    expect(await run.text('13-integration/rev-0/system.svg')).toBeNull();
    expect(await run.text('13-integration/rev-0/system.puml')).toContain('@startuml');
  });

  it('takes resolutions, refuses approval while warnings are open, and records a provisional approval with what it was made on', async () => {
    const run = await clinicRun();
    await confirmQuanta(run);
    const { findings } = await computeIntegration(run, NOW, DRAW);
    await expect(decideIntegration(run, { decision: 'HUMAN_APPROVED', comment: 'ok' }, NOW)).rejects.toThrow(/Resolve or keep as outstanding/);
    await expect(resolveFinding(run, { findingId: 'F99', resolution: 'resolved_by_change' })).rejects.toThrow(IntegrationBadRequest);
    await expect(resolveFinding(run, { findingId: 'F1', resolution: 'accepted_outstanding' })).rejects.toThrow(/needs a comment/);
    for (const f of findings.filter((x) => x.severity === 'warning')) {
      await resolveFinding(run, { findingId: f.id, resolution: 'accepted_outstanding', comment: 'Known for the demo.' }, NOW);
    }
    const decided = await decideIntegration(run, { decision: 'HUMAN_APPROVED', comment: 'Provisional: no approved style yet.' }, NOW);
    const decision = decided.decisions.at(-1)!;
    expect(decision).toMatchObject({ id: 'D1', decision: 'HUMAN_APPROVED', provisional: true, current: true });
    const proposal = await run.json(`13-integration/rev-0/proposals/${decision.proposalHash}.json`);
    expect(proposal).toMatchObject({ output: { connectors: expect.any(Array) }, resolutions: expect.any(Array) });
  });

  it('counts a resolution only for the finding it was made on, and a decision only for the result it was made on', async () => {
    const run = await clinicRun();
    await confirmQuanta(run);
    const { findings } = await computeIntegration(run, NOW, DRAW);
    const warnings = findings.filter((x) => x.severity === 'warning');
    for (const f of warnings) await resolveFinding(run, { findingId: f.id, resolution: 'accepted_outstanding', comment: 'Known.' }, NOW);
    expect(await decideIntegration(run, { decision: 'HUMAN_APPROVED', comment: 'Provisional.' }, NOW)).toMatchObject({ decisions: [{ current: true }] });

    // The checks changed between two computations of the same input: one finding less, so the ids after it name others.
    const dir = '13-integration/rev-0';
    const renumbered = findings.slice(1).map((f, i) => ({ ...f, id: `F${i + 1}` }));
    await run.writeJson(`${dir}/findings.json`, renumbered);
    await run.writeJson(`${dir}/output.json`, { ...(await run.json<object>(`${dir}/output.json`)), notes: ['computed anew'] });
    const after = await integrationStatus(run);
    expect(after.stale).toBe(false);
    expect(after.resolutions).toHaveLength(warnings.length);
    expect(after.resolutions.filter((r) => r.current)).toEqual([]);
    expect(after.decisions).toMatchObject([{ id: 'D1', current: false }]);
    await expect(decideIntegration(run, { decision: 'HUMAN_APPROVED', comment: 'again' }, NOW)).rejects.toThrow(/Resolve or keep as outstanding/);
  });

  it('turns STALE when 4.6 records a decision after the computation, and refuses actions until computed again', async () => {
    const run = await clinicRun();
    await confirmQuanta(run);
    await computeIntegration(run, NOW, DRAW);
    await computeStyle(run, undefined, NOW);
    const style = (await run.json('12-style/rev-0/output.json')) as { bundles: { l1: string }[] };
    expect((await decideStyle(run, { decision: 'HUMAN_APPROVED', l1: style.bundles[0]!.l1, comment: 'ok' }, NOW)).ok).toBe(true);

    const stale = await integrationStatus(run);
    expect(stale).toMatchObject({ stale: true, staleFinding: { ruleId: 'STEP13-STALE-QUANTA', severity: 'blocking' } });
    await expect(resolveFinding(run, { findingId: 'F1', resolution: 'resolved_by_change' })).rejects.toThrow(/STALE/);
    await expect(decideIntegration(run, { decision: 'HUMAN_REJECTED', comment: 'x' })).rejects.toThrow(/STALE/);

    const again = await computeIntegration(run, NOW, DRAW);
    expect(again.stale).toBe(false);
    expect(again.output!.style).toMatchObject({ status: 'approved', l1: style.bundles[0]!.l1 });
    expect(again.output!.quanta.every((q) => q.styleSource === 'approved_bundle')).toBe(true);
  });

  it('stays current when the same 4.6 bundle is approved a second time', async () => {
    const run = await clinicRun();
    await confirmQuanta(run);
    await computeStyle(run, undefined, NOW);
    const l1 = ((await run.json('12-style/rev-0/output.json')) as { bundles: { l1: string }[] }).bundles[0]!.l1;
    const approve = (comment: string) => decideStyle(run, { decision: 'HUMAN_APPROVED', l1, comment }, NOW);
    await approve('ok');
    await computeIntegration(run, NOW, DRAW);
    await approve('still ok');
    expect(await integrationStatus(run)).toMatchObject({ stale: false, readiness: { style: { status: 'approved', decisionId: 'D1' } } });

    // A rejection in between is a change of mind: 4.7 has to be computed again.
    await decideStyle(run, { decision: 'HUMAN_REJECTED', l1: null, comment: 'no' }, NOW);
    expect((await integrationStatus(run)).stale).toBe(true);
    await approve('after all');
    expect((await integrationStatus(run)).readiness.style).toMatchObject({ status: 'approved', decisionId: 'D4' });
  });

  it('no longer takes the approved style once 4.5 changed the problem and confirmed the same quanta again', async () => {
    const run = await clinicRun();
    await confirmQuanta(run);
    await computeStyle(run, undefined, NOW);
    const l1 = ((await run.json('12-style/rev-0/output.json')) as { bundles: { l1: string }[] }).bundles[0]!.l1;
    await decideStyle(run, { decision: 'HUMAN_APPROVED', l1, comment: 'ok' }, NOW);
    const style = async () => (await integrationStatus(run)).readiness.style;
    const again = async (modes: Record<string, 'ASYNC'>) => {
      await startNextRound(run, 'Look again.', NOW);
      await recordRound(run, { ...WHO, keepShared: { D1: true, D2: true }, modes }, NOW);
      await checkPartition(run, { groups: GROUPS }, NOW);
      await confirmPartition(run, { groups: GROUPS, ...WHO }, NOW);
    };
    await again({}); // the same problem: the style was chosen for it
    expect(await style()).toMatchObject({ status: 'approved', decisionId: 'D1' });
    await again({ REL3: 'ASYNC' });
    expect(await style()).toMatchObject({ status: 'none', note: 'decision D1 was made before stage 4.5 changed the problem behind these quanta' });
    expect((await computeIntegration(run, NOW, DRAW)).output!.quanta.every((q) => q.style === 'unknown')).toBe(true);

    // A style stored before profiles carried the digest has only its quanta to compare.
    const { inputDigest, ...old } = (await run.json<{ inputDigest?: string }>('12-style/rev-0/profile.json'))!;
    expect(inputDigest).toEqual(expect.any(String));
    await run.writeJson('12-style/rev-0/profile.json', old);
    expect(await style()).toMatchObject({ status: 'approved', decisionId: 'D1' });
  });

  it.each(['HUMAN_NO_STYLE', 'HUMAN_REJECTED'] as const)('stays current when 4.6 leaves the quanta without a style after the computation (%s)', async (decision) => {
    const run = await clinicRun();
    await confirmQuanta(run);
    const first = await computeIntegration(run, NOW, DRAW);
    for (const f of first.findings.filter((x) => x.severity === 'warning')) await resolveFinding(run, { findingId: f.id, resolution: 'accepted_outstanding', comment: 'later' });
    await decideIntegration(run, { decision: 'HUMAN_APPROVED', comment: 'provisional' });
    await computeStyle(run, undefined, NOW);
    await decideStyle(run, { decision, l1: null, comment: 'no evidence' }, NOW);

    const after = await integrationStatus(run);
    expect(after).toMatchObject({ stale: false, readiness: { style: { status: 'none', note: expect.stringContaining('D1') } } });
    expect(after.decisions.at(-1)).toMatchObject({ provisional: true, current: true });
    // What the finding says stays true: it tells how things were at the computation.
    expect(after.findings.find((f) => f.ruleId === 'STEP13-NO-APPROVED-STYLE')!.message).toContain('(at this computation: stage 4.6 has no decision)');
  });

  it('turns STALE when stage 4.5 changes the problem after the selection was confirmed', async () => {
    const run = await clinicRun();
    await confirmQuanta(run);
    await computeIntegration(run, NOW, DRAW);
    await startNextRound(run, 'REL3 is asynchronous.', NOW);
    await recordRound(run, { ...WHO, modes: { REL3: 'ASYNC' } }, NOW);
    const status = await integrationStatus(run);
    expect(status.stale).toBe(true);
    expect(status.staleFinding!.message).toMatch(/STALE/);
    await expect(computeIntegration(run, NOW, DRAW)).rejects.toThrow(/STALE/);
  });
});
