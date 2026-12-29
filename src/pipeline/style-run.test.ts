import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MemoryRunStore } from '../store/memory-run-store.js';
import { runOf, type RunHandle } from '../store/run-store.js';
import { checkPartition, confirmPartition, recordRound, startNextRound } from './quantum-run.js';
import { answerStyleCards, computeStyle, decideStyle, StyleProfileRefused, styleStatus } from './style-run.js';

const gold = (name: string) => JSON.parse(readFileSync(new URL(`../../cases/clinic/gold/${name}.json`, import.meta.url), 'utf8'));
const input = JSON.parse(readFileSync(new URL('../../cases/clinic/input.json', import.meta.url), 'utf8'));
const GROUPS = [['C1'], ['C2', 'C3']];
const NOW = new Date('2026-12-03T00:00:00.000Z');

/**
 * A clinic run at revision 0; `architectural` says which needs of step 6 count as such. `performance` does, so the system
 * has a characteristic the style knowledge rates.
 */
async function clinicRun(accepted = true, architectural: Record<string, boolean> = { performance: true }): Promise<RunHandle> {
  const run = runOf(new MemoryRunStore(), 'clinic', 'r1');
  await run.ensure();
  await run.writeJson('0-input/output.json', input);
  await run.writeJson('2-workflows/output.json', gold('2-workflows').analysis);
  await run.writeJson('3-components/output.json', gold('3-components').output);
  const characteristics = gold('6-characteristics').output;
  characteristics.characteristics = characteristics.characteristics.map((c: { quality: string; architectural: boolean }) => ({ ...c, architectural: architectural[c.quality] ?? c.architectural }));
  await run.writeJson('6-characteristics/rev-0/output.json', characteristics);
  await run.writeJson('model.json', { revision: 0, stopped: 'no_issues', openIssueIds: [], ...gold('model') });
  if (accepted) await run.writeJson('9-review/reviews.json', { reviews: [{ id: 'V1', revision: 0, decision: 'accept', comment: 'ok', reviewedAt: 'x', stopped: 'no_issues', openIssueIds: [] }] });
  return run;
}

const WHO = { actor: 'reviewer', rationale: 'Checked.' };
async function confirmQuanta(run: RunHandle, groups: string[][]) {
  await checkPartition(run, { groups }, NOW);
  await confirmPartition(run, { groups, ...WHO }, NOW);
}
/** Approves the first bundle of the current recommendation. */
async function approveFirst(run: RunHandle) {
  const l1 = (await styleStatus(run)).recommendation!.bundles[0]!.l1;
  return (await decideStyle(run, { decision: 'HUMAN_APPROVED', l1, comment: 'ok' }, NOW)).status;
}

describe('whether a 4.6 decision still counts', () => {
  it('counts while the result and the confirmed quanta stand, and not once stage 4.5 confirms others', async () => {
    const run = await clinicRun();
    await recordRound(run, WHO, NOW);
    await confirmQuanta(run, GROUPS);
    await computeStyle(run, undefined, NOW);
    expect(await approveFirst(run)).toMatchObject({ outdated: null, decisions: [{ id: 'D1', current: true }] });

    await confirmQuanta(run, [['C1', 'C2', 'C3']]);
    const changed = await styleStatus(run);
    expect(changed.outdated).toBe('Stage 4.5 now confirms 1 quantum; this result was computed for 2.');
    expect(changed.decisions).toMatchObject([{ id: 'D1', current: false }]);
    await expect(approveFirst(run)).rejects.toThrow(/this result was computed for 2\. Compute it again/);

    await computeStyle(run, undefined, NOW);
    expect(await styleStatus(run)).toMatchObject({ outdated: null, decisions: [{ id: 'D1', current: false }] });
  });

  it('does not count while a later 4.5 round is not confirmed', async () => {
    const run = await clinicRun();
    await recordRound(run, WHO, NOW);
    await confirmQuanta(run, GROUPS);
    await computeStyle(run, undefined, NOW);
    await approveFirst(run);
    await startNextRound(run, 'REL3 is asynchronous.', NOW);
    await recordRound(run, { ...WHO, modes: { REL3: 'ASYNC' } }, NOW);
    expect(await styleStatus(run)).toMatchObject({ outdated: expect.stringMatching(/STALE/), decisions: [{ current: false }] });
  });

  /** Quanta confirmed in round 1 and computed; round 2 changes `review`, and the same quanta are confirmed again. */
  async function confirmedAgain(review: Parameters<typeof recordRound>[1]) {
    const run = await clinicRun();
    await recordRound(run, WHO, NOW);
    await confirmQuanta(run, GROUPS);
    await computeStyle(run, undefined, NOW);
    await approveFirst(run);
    await startNextRound(run, 'Look again.', NOW);
    await recordRound(run, review, NOW);
    await confirmQuanta(run, GROUPS);
    return run;
  }

  it.each([
    ['a mode', { modes: { REL3: 'ASYNC' as const } }],
    ['a store', { keepShared: { D1: true } }],
    ['a label', { labels: [{ characteristicId: 'CH3', iso: 'Security' as const, componentIds: ['C1'], apply: false }] }],
  ])('does not count once stage 4.5 changed %s and confirmed the same quanta again', async (_, change) => {
    const run = await confirmedAgain({ ...WHO, ...change });
    const status = await styleStatus(run);
    expect(status.outdated).toBe('Stage 4.5 confirmed the same quanta again in round 2, on a problem whose modes, stores, labels or keep-apart pairs changed since this result was computed.');
    expect(status.decisions).toMatchObject([{ id: 'D1', current: false }]);
    await expect(approveFirst(run)).rejects.toThrow(/Compute it again/);
    await computeStyle(run, undefined, NOW);
    expect((await styleStatus(run)).outdated).toBeNull();
  });

  it('still counts when the round confirmed again changed nothing, and for a result stored without the digest of its round', async () => {
    const same = await confirmedAgain(WHO);
    expect(await styleStatus(same)).toMatchObject({ outdated: null, decisions: [{ id: 'D1', current: true }] });
    // A result of before 2026-12-27 has no digest: its quanta are all there is to compare.
    const run = await confirmedAgain({ ...WHO, modes: { REL3: 'ASYNC' } });
    const { inputDigest, ...old } = (await run.json<{ inputDigest?: string }>('12-style/rev-0/profile.json'))!;
    expect(inputDigest).toMatch(/^[0-9a-f]{64}$/);
    await run.writeJson('12-style/rev-0/profile.json', old);
    expect(await styleStatus(run)).toMatchObject({ outdated: null, decisions: [{ current: true }] });
  });

  it('does not count once an answer on a card changed the recommendation', async () => {
    const run = await clinicRun();
    const first = await computeStyle(run, { groups: GROUPS }, NOW);
    expect((await approveFirst(run)).decisions).toMatchObject([{ current: true }]);
    const card = first.recommendation!.cards[0]!;
    const answer = { l1: card.l1, quantumId: card.quantumId, l2: card.proposed, answer: 'should_not', reasons: [{ code: 'RC1', text: '' }], confidence: 'very_sure', scope: 'project', explanation: 'no' };
    const answered = await answerStyleCards(run, [answer]);
    expect(answered).toMatchObject({ outdated: null, decisions: [{ current: false }] });
  });

  it('says that quanta grouped by hand are not the ones 4.7 takes', async () => {
    const run = await clinicRun();
    await computeStyle(run, { groups: GROUPS }, NOW);
    expect((await styleStatus(run)).outdated).toBeNull(); // nothing is confirmed in 4.5 to compare with
    await recordRound(run, WHO, NOW);
    await confirmQuanta(run, GROUPS);
    expect((await styleStatus(run)).outdated).toMatch(/grouped by hand/);
  });
});

describe('stage 4.6 on a run', () => {
  it('works only on an accepted revision', async () => {
    const run = await clinicRun(false);
    await expect(computeStyle(run, { groups: GROUPS }, NOW)).rejects.toThrow(/no Human Review "accept"/);
    expect(await styleStatus(run)).toMatchObject({ revision: 0, accepted: false, recommendation: null });
  });

  it('computes, takes answers on the cards, and records a decision with what it was made on', async () => {
    // Without the security need sources rate three quarters of the weight, enough for a recommendation (ADR 0021).
    const run = await clinicRun(true, { performance: true, security: false });
    const first = await computeStyle(run, { groups: GROUPS }, NOW);
    expect(first.profile).toEqual({ groupsFrom: 'given', groups: GROUPS, notes: [expect.stringMatching(/no reviewed weights w_q,c yet/)], computedAt: NOW.toISOString() });
    expect(first.recommendation?.state).toBe('RECOMMENDED');
    expect(first.answers).toEqual([]);

    const card = first.recommendation!.cards[0]!;
    const answer = { l1: card.l1, quantumId: card.quantumId, l2: card.proposed, answer: 'fits_naturally', reasons: [{ code: 'AGREE', text: '' }], confidence: 'fairly_sure', scope: 'project' };
    const answered = await answerStyleCards(run, [answer]);
    expect(answered.answers).toEqual([answer]);
    expect(answered.recommendation!.cards.find((c) => c.id === card.id)!.answered).toBe(true);

    const l1 = answered.recommendation!.bundles[0]!.l1;
    const decided = await decideStyle(run, { decision: 'HUMAN_APPROVED', l1, comment: 'fits' }, NOW);
    expect(decided.ok).toBe(true);
    expect(decided.status.decisions).toHaveLength(1);
    const saved = await run.json<{ recommendation: unknown; review: unknown }>(`12-style/rev-0/recommendations/${decided.record!.recommendationHash}.json`);
    expect(saved).toMatchObject({ review: { answers: [answer] }, recommendation: { state: 'RECOMMENDED' } });

    // A new profile starts without answers; earlier decisions stay.
    const again = await computeStyle(run, { groups: [['C1', 'C2', 'C3']] }, NOW);
    expect(again.answers).toEqual([]);
    expect(again.decisions).toHaveLength(1);
  });

  it('ranks the distributed styles for one quantum only with the architect\'s reason, which the input keeps', async () => {
    const run = await clinicRun();
    const all = [['C1', 'C2', 'C3']];
    const first = (await computeStyle(run, { groups: all }, NOW)).recommendation!;
    expect(first.s1.notConsidered).toEqual({ reason: 'ONE_QUANTUM', styles: expect.arrayContaining(['event_driven', 'microservices']) });
    expect(first.l1.map((r) => r.style)).not.toContain('event_driven');

    const distributed = { reason: 'Booking and access control are released apart.' };
    const opened = await computeStyle(run, { groups: all, distributed }, NOW);
    expect(opened.input).toMatchObject({ distributed });
    expect(opened.recommendation!.l1.map((r) => r.style)).toContain('event_driven');
    expect(opened.recommendation!.assumptions).toContain('DISTRIBUTED_WITH_ONE_QUANTUM: Booking and access control are released apart.');
    // Each computation starts from what it is given: without the reason the range is the default one again.
    expect((await computeStyle(run, { groups: all }, NOW)).recommendation).toEqual(first);
    expect(await run.json('12-style/rev-0/input.json')).not.toHaveProperty('distributed');
  });

  it('decides on a result without enough evidence: no style is the way on, a bundle can be approved', async () => {
    // `deployment` is where the system runs, which no source rates; performance, on C1 only, is a quarter of the weight.
    const run = await clinicRun();
    const [need] = gold('6-characteristics').output.characteristics;
    const needs = [['deployment', ['C1', 'C3']], ['performance', ['C1']]].map(([quality, componentIds], i) => ({ ...need, id: `CH${i + 1}`, quality, componentIds, architectural: true }));
    await run.writeJson('6-characteristics/rev-0/output.json', { characteristics: needs, proposals: [] });
    const { recommendation, findings } = await computeStyle(run, { groups: GROUPS }, NOW);
    expect(recommendation).toMatchObject({ state: 'NOT_ENOUGH_EVIDENCE', evidence: { ratedShare: 0.25, unrated: ['deployment'] } });
    expect(findings.map((f) => f.ruleId)).toContain('STEP12-NOT-ENOUGH-EVIDENCE');

    const without = await decideStyle(run, { decision: 'HUMAN_NO_STYLE' }, NOW);
    expect(without).toMatchObject({ ok: true, findings: [], status: { decisions: [{ decision: 'HUMAN_NO_STYLE', current: true }] } });
    const l1 = recommendation!.bundles[0]!.l1;
    const approved = await decideStyle(run, { decision: 'HUMAN_APPROVED', l1, comment: 'we run it already' }, NOW);
    expect(approved).toMatchObject({ ok: true, record: { l1 }, status: { decisions: [{ id: 'D1' }, { id: 'D2', current: true }] } });
    expect(approved.findings.map((f) => f.ruleId)).toContain('STEP12-NOT-ENOUGH-EVIDENCE');
  });

  it('reads and decides a result stored before 2026-12-29, which has none of the fields of ADR 0021', async () => {
    const run = await clinicRun(true, { performance: true, security: false, data_integrity: false });
    const groups = [['C1', 'C2', 'C3']];
    // As it was stored then: one quantum, every style ranked, a distributed one first.
    const computed = await computeStyle(run, { groups, distributed: { reason: 'as then' } }, NOW);
    const stored = { ...computed.recommendation!, assumptions: ['QUANTUM_IS_DEPLOYMENT_UNIT'] };
    const { distributed, ...input } = computed.input!;
    await run.writeJson('12-style/rev-0/output.json', stored);
    await run.writeJson('12-style/rev-0/input.json', input);
    expect(Object.keys(stored)).not.toContain('evidence');
    expect(stored).toMatchObject({ state: 'RECOMMENDED', bundles: [{ l1: 'event_driven' }, {}, {}] });

    expect(await approveFirst(run)).toMatchObject({ outdated: null, recommendation: stored, decisions: [{ l1: 'event_driven', current: true }] });
    // Computed again it follows the rule for one quantum, so the approval no longer counts.
    const again = await computeStyle(run, { groups }, NOW);
    expect(again.recommendation!.l1.map((r) => r.style)).not.toContain('event_driven');
    expect(again.decisions).toMatchObject([{ id: 'D1', current: false }]);
  });

  it('refuses an approval that names no bundle and writes nothing', async () => {
    const run = await clinicRun();
    await computeStyle(run, { groups: GROUPS }, NOW);
    const refused = await decideStyle(run, { decision: 'HUMAN_APPROVED', l1: null }, NOW);
    expect(refused.ok).toBe(false);
    expect(refused.findings[0]).toMatchObject({ ruleId: 'STEP12-DECISION-INVALID' });
    expect(refused.status.decisions).toEqual([]);
  });

  it('asks to compute before answers or a decision', async () => {
    const run = await clinicRun();
    await expect(answerStyleCards(run, [])).rejects.toThrow(StyleProfileRefused);
    await expect(decideStyle(run, { decision: 'HUMAN_REJECTED', comment: 'no' })).rejects.toThrow(/Compute the style recommendation first/);
  });
});
