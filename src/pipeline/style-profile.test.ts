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

/** Stage 4.5 on the run: one round with `review`, then `groups` checked by the guard and confirmed. */
const EQUAL_WEIGHTS = 'Stage 4.5 has no reviewed weights w_q,c yet (report 4.5 step 7), so each quantum\'s characteristics get equal weights.';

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
