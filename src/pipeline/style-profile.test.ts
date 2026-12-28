import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { StyleInput } from '../steps/12-style/contract.js';
import { loadKnowledge } from '../steps/12-style/knowledge.js';
import { recommendStyles } from '../steps/12-style/step.js';
import { MemoryRunStore } from '../store/memory-run-store.js';
import { runOf, type RunHandle } from '../store/run-store.js';
import { checkPartition, confirmPartition, recordRound, startNextRound, type RoundReview } from './quantum-run.js';
import { styleProfile, StyleProfileRefused } from './style-profile.js';

const gold = (name: string) => JSON.parse(readFileSync(new URL(`../../cases/clinic/gold/${name}.json`, import.meta.url), 'utf8'));
const input = JSON.parse(readFileSync(new URL('../../cases/clinic/input.json', import.meta.url), 'utf8'));
const WHO = { actor: 'reviewer', rationale: 'ok' };

/** A clinic run at revision 0 from the gold fixtures, accepted in Human Review: C1 and C3 hold operations, C2 holds none. */
async function clinicRun(): Promise<RunHandle> {
  const run = runOf(new MemoryRunStore(), 'clinic', '2026-12-03T00-00-00-000Z');
  await run.ensure();
  await run.writeJson('0-input/output.json', input);
  await run.writeJson('2-workflows/output.json', gold('2-workflows').analysis);
  await run.writeJson('3-components/output.json', gold('3-components').output);
  await run.writeJson('4-mapping/output.json', gold('4-mapping').output);
  await run.writeJson('6-characteristics/rev-0/output.json', gold('6-characteristics').output);
  await run.writeJson('model.json', { revision: 0, stopped: 'no_issues', openIssueIds: [], ...gold('model') });
  await run.writeJson('9-review/reviews.json', { reviews: [{ id: 'V1', revision: 0, decision: 'accept', comment: 'ok', reviewedAt: 'x', stopped: 'no_issues', openIssueIds: [] }] });
  return run;
}

const EQUAL_WEIGHTS = 'Stage 4.5 has no reviewed weights w_q,c yet (report 4.5 step 7), so each quantum\'s characteristics get equal weights.';

/** Changes step 6's records before anything reads them: `change` gets each record and returns it. */
async function withNeeds(run: RunHandle, change: (c: Record<string, unknown>) => Record<string, unknown>, extra: Record<string, unknown>[] = []) {
  const output = gold('6-characteristics').output;
  output.characteristics = [...output.characteristics.map(change), ...extra.map((e) => ({ ...output.characteristics[0], ...e }))];
  await run.writeJson('6-characteristics/rev-0/output.json', output);
}

/** The qualities of each quantum, in order. */
const qualities = (profile: { input: Record<string, unknown> }) => (profile.input as StyleInput).quanta.map((q) => q.characteristics.map((c) => c.name));

/** Stage 4.5 on the run: one round with `review`, then `groups` checked by the guard and confirmed. */
async function withSelection(run: RunHandle, groups: string[][], review: Partial<RoundReview> = {}) {
  await recordRound(run, { ...WHO, ...review });
  await checkPartition(run, { groups });
  await confirmPartition(run, { groups, ...WHO });
}

describe('style profile from a run (4.5 → 4.6)', () => {
  it('places relationships, data and step 6 needs on the quanta, with mode and policy', async () => {
    const profile = await styleProfile(await clinicRun(), [['C1'], ['C2', 'C3']]);
    expect(profile.groupsFrom).toBe('given');
    expect(profile.notes).toEqual([EQUAL_WEIGHTS]);
    const p = profile.input as StyleInput;
    expect(p.system).toEqual({ id: 'clinic-2026-12-03T00-00-00-000Z', name: input.title });
    expect(p.quanta.map((q) => [q.id, q.label])).toEqual([['Q1', expect.any(String)], ['Q2', expect.stringContaining(' + ')]]);
    // REL1 C3→C2 sync stays inside Q2, REL2 C1→C2 sync crosses, REL3 C3→C1 has no known mode.
    expect(p.edges).toEqual([{ from: 'Q2', to: 'Q2', mode: 'SYNC' }, { from: 'Q1', to: 'Q2', mode: 'SYNC' }, { from: 'Q2', to: 'Q1', mode: 'UNKNOWN' }]);
    expect(p.stores).toEqual([
      { id: 'D1', policy: 'KEEP_SHARED', quanta: ['Q1'] }, { id: 'D2', policy: 'KEEP_SHARED', quanta: ['Q1'] },
      { id: 'D3', policy: 'SPLITTABLE', quanta: ['Q1'] }, { id: 'D4', policy: 'SPLITTABLE', quanta: ['Q2'] }, { id: 'D5', policy: 'SPLITTABLE', quanta: ['Q2'] },
    ]);
    // Only architectural needs count, each quantum's with equal weights until stage 4.5 has reviewed ones.
    expect(p.quanta.map((q) => q.characteristics)).toEqual([
      [{ name: 'data_integrity', weight: 0.5 }, { name: 'security', weight: 0.5 }],
      [{ name: 'security', weight: 1 }],
    ]);
    expect(StyleInput.safeParse(p).success).toBe(true);
    expect(recommendStyles(p, loadKnowledge()).ok).toBe(true);
  });

  it('gives equal weights whatever the priorities, so stage 4.6 derives none of its own', async () => {
    const run = await clinicRun();
    const characteristics = gold('6-characteristics').output;
    characteristics.characteristics = characteristics.characteristics.map((c: { id: string }) => ({ ...c, priority: c.id === 'CH1' ? 'should' : 'must' }));
    await run.writeJson('6-characteristics/rev-0/output.json', characteristics);
    const p = (await styleProfile(run, [['C1', 'C2', 'C3']])).input as StyleInput;
    expect(p.quanta[0]!.characteristics).toEqual([{ name: 'data_integrity', weight: 0.5 }, { name: 'security', weight: 0.5 }]);
  });

  it('names what it leaves out instead of guessing', async () => {
    const profile = await styleProfile(await clinicRun(), [['C1', 'C9'], ['C1', 'C3']]);
    expect(profile.notes).toEqual([
      'Q1: C9 is not a component of revision 0; left out.',
      'Q2: C1 is already in Q1; left out here.',
      expect.stringMatching(/^C2 .* is in no quantum/),
      EQUAL_WEIGHTS,
    ]);
    const p = profile.input as StyleInput;
    expect(p.edges).toEqual([{ from: 'Q2', to: 'Q1', mode: 'UNKNOWN' }]);
  });

  it('takes the quanta, reviewed modes and confirmed stores of the stage 4.5 selection', async () => {
    const run = await clinicRun();
    await withSelection(run, [['C1', 'C2'], ['C3']], { keepShared: { D1: true }, modes: { REL3: 'ASYNC' } });
    const profile = await styleProfile(run);
    expect(profile.groupsFrom).toBe('stage_4_5');
    expect(profile.notes).toEqual([EQUAL_WEIGHTS]);
    const p = profile.input as StyleInput;
    expect(p.quanta.map((q) => q.id)).toEqual(['Q1', 'Q2']);
    // REL1 C3→C2 crosses, REL2 C1→C2 stays in Q1, REL3 C3→C1 is ASYNC as reviewed.
    expect(p.edges).toEqual([{ from: 'Q2', to: 'Q1', mode: 'SYNC' }, { from: 'Q1', to: 'Q1', mode: 'SYNC' }, { from: 'Q2', to: 'Q1', mode: 'ASYNC' }]);
    // D1 confirmed; D2 is keep_shared in step 2 but not confirmed, so it is not a known policy.
    expect(p.stores).toEqual([
      { id: 'D1', policy: 'KEEP_SHARED', quanta: ['Q1'] }, { id: 'D2', policy: 'UNKNOWN', quanta: ['Q1'] },
      { id: 'D3', policy: 'SPLITTABLE', quanta: ['Q1'] }, { id: 'D4', policy: 'SPLITTABLE', quanta: ['Q2'] }, { id: 'D5', policy: 'SPLITTABLE', quanta: ['Q2'] },
    ]);
    expect(recommendStyles(p, loadKnowledge()).ok).toBe(true);
  });

  it('takes the qualities of a quantum from the labels the reviewed round applies, and names the ones left out', async () => {
    // Step 6: CH1 data_integrity on C1, CH3 security on C1 and C3. The reviewer defers CH1, puts CH3 on C2 and C3 only
    // (widened to C2, narrowed from C1), and gives CH5, which step 6 could not name, an ISO characteristic.
    const run = await clinicRun();
    await withNeeds(run, (c) => c, [{ id: 'CH5', quality: 'other', name: 'Chạy nền', operationIds: ['OP1'], componentIds: ['C1'] }]);
    await withSelection(run, [['C1'], ['C2'], ['C3']], { labels: [
      { characteristicId: 'CH1', iso: 'Security', componentIds: ['C1'], apply: false },
      { characteristicId: 'CH3', iso: 'Security', componentIds: ['C2', 'C3'], apply: true },
      { characteristicId: 'CH5', iso: 'Flexibility', componentIds: ['C1'], apply: true },
    ] });
    const profile = await styleProfile(run);
    expect(qualities(profile)).toEqual([[], ['security'], ['security']]);
    expect(profile.notes).toEqual([
      'CH1 Slot và lịch hẹn nhất quán (data_integrity) is deferred in stage 4.5; left out.',
      'CH5 Chạy nền (other) has no quality a source could rate; left out.',
      EQUAL_WEIGHTS,
    ]);
  });

  it('gives a quantum each quality once, with equal weights, whatever the number of labels', async () => {
    const run = await clinicRun();
    await withNeeds(run, (c) => c, [
      { id: 'CH5', quality: 'testability', name: 'Test without the clinic', componentIds: ['C1'] },
      { id: 'CH6', quality: 'security', name: 'Audit of access', componentIds: ['C1'] },
    ]);
    await withSelection(run, [['C1', 'C2'], ['C3']], { labels: [{ characteristicId: 'CH5', iso: 'Maintainability', componentIds: ['C1'], apply: true }] });
    const p = (await styleProfile(run)).input as StyleInput;
    expect(p.quanta.map((q) => q.characteristics)).toEqual([
      [{ name: 'data_integrity', weight: 1 / 3 }, { name: 'security', weight: 1 / 3 }, { name: 'testability', weight: 1 / 3 }],
      [{ name: 'security', weight: 1 }],
    ]);
  });

  it('says that a label is on no component, and carries the digest of the confirmed round', async () => {
    const run = await clinicRun();
    await withSelection(run, [['C1', 'C2'], ['C3']], { labels: [{ characteristicId: 'CH1', iso: 'Security', componentIds: [], apply: true }] });
    const profile = await styleProfile(run);
    expect(profile.notes).toEqual(['CH1 Slot và lịch hẹn nhất quán (data_integrity) is on no component of a quantum; left out.', EQUAL_WEIGHTS]);
    const selection = await run.json<{ inputDigest: string }>('11-quantum/rev-0/selection.json');
    expect(profile.inputDigest).toBe(selection!.inputDigest);
    expect((await styleProfile(run, [['C1', 'C2', 'C3']])).inputDigest).toBeUndefined();
  });

  it('counts a need on the whole system for every quantum of hand-made groups, and leaves out one without a quality', async () => {
    const run = await clinicRun();
    // CH4 (local deployment) has no component in step 6: it concerns the system as a whole.
    await withNeeds(run, (c) => (c.id === 'CH4' ? { ...c, architectural: true } : c), [{ id: 'CH5', quality: 'other', name: 'Chạy nền', componentIds: ['C1'] }]);
    const profile = await styleProfile(run, [['C1'], ['C2'], ['C3']]);
    expect(qualities(profile)).toEqual([['data_integrity', 'security', 'deployment'], ['deployment'], ['security', 'deployment']]);
    expect(profile.notes).toEqual([
      'CH4 Triển khai local, dữ liệu không ra ngoài (deployment) concerns the whole system, so it counts for every quantum.',
      'CH5 Chạy nền (other) has no quality a source could rate; left out.',
      EQUAL_WEIGHTS,
    ]);
  });

  it('leaves external systems out of hand-made groups, as stage 4.5 does, with a note', async () => {
    const run = await clinicRun();
    const model = gold('model');
    model.components.push({ id: 'X1', name: 'Email', kind: 'external_system' }, { id: 'X2', name: 'SMS', kind: 'external_system' });
    model.relationships.push({ id: 'REL4', from: 'C1', to: 'X1', capability: 'send', sourceRequirementIds: ['R1'], basis: 'explicit', mode: 'async' });
    await run.writeJson('model.json', { revision: 0, ...model });
    const NOTE = 'X1 Email, X2 SMS are external systems, never part of a quantum; left out with their relationships.';
    const profile = await styleProfile(run, [['C1', 'X1'], ['X2'], ['C2', 'C3']]);
    // The group that held only an external system is no quantum: with it there would be three.
    expect(profile.groups).toEqual([['C1'], ['C2', 'C3']]);
    expect((profile.input as StyleInput).quanta.map((q) => q.id)).toEqual(['Q1', 'Q2']);
    expect((profile.input as StyleInput).edges).not.toContainEqual(expect.objectContaining({ mode: 'ASYNC' }));
    expect(profile.notes).toEqual([NOTE, EQUAL_WEIGHTS]);
    // The same groups without them say the same.
    expect(await styleProfile(run, [['C1'], ['C2', 'C3']])).toEqual(profile);
    await expect(styleProfile(run, [['X1', 'X2']])).rejects.toThrow(StyleProfileRefused);
  });

  it('refuses without a confirmed selection, or when a later round made it STALE', async () => {
    const run = await clinicRun();
    await expect(styleProfile(run)).rejects.toThrow(/no confirmed quantum selection/);
    await withSelection(run, [['C1', 'C2', 'C3']]);
    await startNextRound(run, 'REL3 is asynchronous.');
    await recordRound(run, { ...WHO, modes: { REL3: 'ASYNC' } });
    await expect(styleProfile(run)).rejects.toThrow(StyleProfileRefused);
    await expect(styleProfile(run)).rejects.toThrow(/STALE/);
    expect((await styleProfile(run, [['C1', 'C2', 'C3']])).groupsFrom).toBe('given');
  });

  it('reads an old run without mode or policy as unknown', async () => {
    const run = await clinicRun();
    const model = gold('model');
    await run.writeJson('model.json', { revision: 0, ...model, relationships: model.relationships.map(({ mode: _, ...r }: Record<string, unknown>) => r) });
    const workflows = gold('2-workflows').analysis;
    await run.writeJson('2-workflows/output.json', { ...workflows, data: workflows.data.map(({ policy: _, policyReason: __, ...d }: Record<string, unknown>) => d) });
    const p = (await styleProfile(run, [['C1'], ['C2', 'C3']])).input as StyleInput;
    expect(new Set(p.edges.map((e) => e.mode))).toEqual(new Set(['UNKNOWN']));
    expect(new Set(p.stores.map((s) => s.policy))).toEqual(new Set(['UNKNOWN']));
  });
});
