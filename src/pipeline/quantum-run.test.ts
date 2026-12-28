import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { QualityKind } from '../contracts/characteristics.js';
import { type CountRecord, DEFAULT_PREFERENCES, type LlmPartition } from '../steps/11-quantum/contract.js';
import { signals } from '../steps/11-quantum/count.js';
import { normalizeProblem } from '../steps/11-quantum/normalize.js';
import { buildCountMessages } from '../steps/11-quantum/prompt.js';
import type { QuantumContext, SurfacesContext } from '../steps/11-quantum/step.js';
import { MemoryRunStore } from '../store/memory-run-store.js';
import { runOf, type RunHandle } from '../store/run-store.js';
import { buildProposal, ISO_OF_QUALITY, problemOf } from './quantum-proposal.js';
import {
  checkPartition, confirmedQuantum, confirmPartition, MAX_ROUNDS, QuantumBadRequest, QuantumLlmFailed, QuantumRefused, quantumStatus,
  recordRound, runCount, runPartitions, runSurfaces, startNextRound, type QuantumDeps,
} from './quantum-run.js';

const gold = (name: string) => JSON.parse(readFileSync(new URL(`../../cases/clinic/gold/${name}.json`, import.meta.url), 'utf8'));
const input = JSON.parse(readFileSync(new URL('../../cases/clinic/input.json', import.meta.url), 'utf8'));
const NOW = new Date('2026-12-03T00:00:00.000Z');
const WHO = { actor: 'reviewer', rationale: 'Checked against the requirements.' };

/** A clinic run at revision 0 from the gold fixtures: C1 and C3 hold operations, C2 holds none. */
async function clinicRun(accepted = true): Promise<RunHandle> {
  const run = runOf(new MemoryRunStore(), 'clinic', 'r1');
  await run.ensure();
  await run.writeJson('0-input/output.json', input);
  await run.writeJson('2-workflows/output.json', gold('2-workflows').analysis);
  await run.writeJson('3-components/output.json', gold('3-components').output);
  await run.writeJson('4-mapping/output.json', gold('4-mapping').output);
  await run.writeJson('6-characteristics/rev-0/output.json', gold('6-characteristics').output);
  await run.writeJson('model.json', { revision: 0, stopped: 'no_issues', openIssueIds: [], ...gold('model') });
  if (accepted) await run.writeJson('9-review/reviews.json', { reviews: [{ id: 'V1', revision: 0, decision: 'accept', comment: 'ok', reviewedAt: 'x', stopped: 'no_issues', openIssueIds: [] }] });
  return run;
}

/** Fakes of the two LLM calls that record what they were given and write one artefact each. */
function fakes(partitions: LlmPartition[] = [], record: CountRecord | null = null) {
  const seen: { partitions: QuantumContext[]; counts: (QuantumContext & { leaderCount: number })[]; surfaces: SurfacesContext[]; dirs: string[]; useCache: (boolean | undefined)[] } =
    { partitions: [], counts: [], surfaces: [], dirs: [], useCache: [] };
  const deps: QuantumDeps = {
    proposePartitions: async (ctx, options) => {
      seen.partitions.push(ctx);
      seen.dirs.push(options.artefactDir);
      seen.useCache.push(options.useCache);
      writeFileSync(join(options.artefactDir, 'raw.json'), JSON.stringify({ call: 'partitions' }));
      return { proposals: partitions, findings: [], usage: [{ name: 'focus-1', ok: true, usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10, reasoningTokens: null, cachedTokens: null }, latencyMs: 1, attempts: 1, cached: false }] };
    },
    proposeCounts: async (ctx, options) => {
      seen.counts.push(ctx);
      seen.dirs.push(options.artefactDir);
      writeFileSync(join(options.artefactDir, 'raw.json'), JSON.stringify({ call: 'count' }));
      return { record, findings: [], usage: [] };
    },
    proposeSurfaces: async (ctx, options) => {
      seen.surfaces.push(ctx);
      writeFileSync(join(options.artefactDir, 'raw.json'), JSON.stringify({ call: 'surfaces' }));
      return { record: { interfaces: [], stores: [], undescribedStores: ['D1'] }, findings: [], usage: [] };
    },
  };
  return { deps, seen };
}

describe('stage 4.5 proposal from DACN (ADR 0006 point 2)', () => {
  it('takes components, relationship modes, data stores, labels and requirements from the revision', async () => {
    const p = await buildProposal(await clinicRun(), 0);
    expect(p.components.map((c) => c.id)).toEqual(['C1', 'C2', 'C3']);
    expect(p.edges.map((e) => [e.id, e.source, e.target, e.mode])).toEqual([
      ['REL1', 'C3', 'C2', 'SYNC'], ['REL2', 'C1', 'C2', 'SYNC'], ['REL3', 'C3', 'C1', 'UNKNOWN'],
    ]);
    expect(p.stores.map((s) => [s.id, s.members, s.proposedPolicy, s.keepShared])).toEqual([
      ['D1', ['C1'], 'KEEP_SHARED', false], ['D2', ['C1'], 'KEEP_SHARED', false], ['D3', ['C1'], 'SPLITTABLE', false],
      ['D4', ['C3'], 'SPLITTABLE', false], ['D5', ['C3'], 'SPLITTABLE', false],
    ]);
    // Only architectural characteristics: CH1 data_integrity on C1, CH3 security on C1 and C3 through their operations and
    // on C2, which holds none, through R4: a non-functional requirement step 4 maps to it.
    expect(p.labels.map((l) => [l.characteristicId, l.iso, l.componentIds, l.apply, l.note])).toEqual([
      ['CH1', 'Security', ['C1'], true, null],
      ['CH3', 'Security', ['C1', 'C2', 'C3'], true, 'Kiểm soát truy cập holds no operation, so it takes this need from R4, which step 4 maps to it.'],
    ]);
    expect(p.requirements.map((r) => r.kind)).toContain('FR');
    expect(p.requirements.find((r) => r.id === 'R1')).toMatchObject({ kind: 'FR', componentIds: ['C1'] });
    expect(p.notes).toEqual([]);
    const problem = problemOf(p);
    expect(problem.labels).toEqual({ C1: ['Security · CH1', 'Security · CH3'], C2: ['Security · CH3'], C3: ['Security · CH3'] });
    expect(problem.stores!.every((s) => s.policy === 'SPLITTABLE')).toBe(true);
  });

  it('says that a requirement is on the whole system, and why an unknown policy is unknown, where the LLM calls read them', async () => {
    const run = await clinicRun();
    const workflows = gold('2-workflows').analysis;
    Object.assign(workflows.data[3], { policy: 'unknown', policyReason: 'Only the assumed answer on reading needs one version.' });
    await run.writeJson('2-workflows/output.json', workflows);
    const p = await buildProposal(run, 0);
    // Step 4 maps R3 and R5 as system_wide: they are on no component, and not lost.
    expect(p.requirements.map((r) => [r.id, r.componentIds, r.systemWide])).toEqual([
      ['R1', ['C1'], undefined], ['R2', ['C1'], undefined], ['R3', [], true], ['R4', ['C2', 'C3'], undefined], ['R5', [], true],
    ]);
    const { problem } = normalizeProblem(problemOf(p));
    // Its reason speaks for sharing: as the basis of SPLITTABLE it would say the opposite of the policy.
    expect(problem.stores.find((s) => s.id === 'D4')).toMatchObject({ policy: 'SPLITTABLE', basis: 'not known whether it must stay shared: Only the assumed answer on reading needs one version.' });
    const user = buildCountMessages({ problem, requirements: p.requirements, preferences: DEFAULT_PREFERENCES, ranking: 'SYNC_FIRST', previousRound: null, leaderCount: 1 })[1]!.content;
    expect(user).toMatch(/\[R3\] \(NFR\) .*\n {2}components: the whole system\n/);
    expect(user).toMatch(/\[R1\] \(FR\) .*\n {2}components: C1\n/);
  });

  it('leaves out external systems, and reads a known mode without a source requirement as UNKNOWN', async () => {
    const run = await clinicRun();
    const model = gold('model');
    model.components.push({ id: 'X1', name: 'Email', kind: 'external_system', purpose: 'Sends mail.', responsibilities: [], boundaryRationale: null });
    model.relationships.push({ id: 'REL4', from: 'C1', to: 'X1', capability: 'send', sourceRequirementIds: ['R1'], basis: 'explicit', mode: 'async', rationale: null });
    model.relationships[1].sourceRequirementIds = [];
    await run.writeJson('model.json', { revision: 0, ...model });
    const p = await buildProposal(run, 0);
    expect(p.components.map((c) => c.id)).toEqual(['C1', 'C2', 'C3']);
    expect(p.externalSystems).toEqual([{ id: 'X1', name: 'Email' }]);
    expect(p.edges.find((e) => e.id === 'REL2')).toMatchObject({ dacnMode: 'sync', mode: 'UNKNOWN' });
    expect(p.edges.some((e) => e.id === 'REL4')).toBe(false);
    expect(p.notes).toEqual([expect.stringContaining('REL4 C1→X1 involves an external system')]);
  });

  it('maps every step 6 quality to ISO/IEC 25010, other and unknown to none', () => {
    expect(Object.keys(ISO_OF_QUALITY).sort()).toEqual([...QualityKind.options].sort());
    expect(ISO_OF_QUALITY).toMatchObject({ performance: 'Performance efficiency', scalability: 'Flexibility', reliability: 'Reliability', auditability: 'Security', interoperability: 'Compatibility', other: null, unknown: null });
    for (const quality of ['modifiability', 'testability', 'simplicity']) expect(ISO_OF_QUALITY[quality]).toBe('Maintainability');
  });

  describe('where a step 6 need applies (ADR 0019)', () => {
    /** The clinic run with step 6's records changed by id, and step 4's mapping of `also` widened. */
    const placed = async (records: Record<string, Record<string, unknown>>, also: Record<string, string[]> = {}) => {
      const run = await clinicRun();
      const six = gold('6-characteristics').output;
      six.characteristics = six.characteristics.map((c: { id: string }) => ({ ...c, ...records[c.id] }));
      await run.writeJson('6-characteristics/rev-0/output.json', six);
      const mapping = gold('4-mapping').output;
      for (const m of mapping.mappings) m.componentIds = [...new Set([...m.componentIds, ...also[m.target.requirementId] ?? []])];
      await run.writeJson('4-mapping/output.json', mapping);
      return run;
    };
    const on = async (run: RunHandle) => Object.fromEntries((await buildProposal(run, 0)).labels.map((l) => [l.characteristicId, l.componentIds]));

    it('a need step 6 ties to no operation concerns the whole system: it is suggested on every component, and the label says so', async () => {
      const run = await placed({ CH4: { architectural: true }, CH1: { quality: 'other', operationIds: [], componentIds: [] } });
      const p = await buildProposal(run, 0);
      expect(p.labels.map((l) => [l.characteristicId, l.iso, l.componentIds, l.apply])).toEqual([
        // No ISO characteristic yet: the reviewer picks one, and finds the components already there.
        ['CH1', null, ['C1', 'C2', 'C3'], false], ['CH3', 'Security', ['C1', 'C2', 'C3'], true], ['CH4', 'Flexibility', ['C1', 'C2', 'C3'], true],
      ]);
      expect(p.labels[2]!.note).toBe('Step 6 names no operation for this need: it concerns the system as a whole, so it is suggested on every component.');
      expect(p.notes).toEqual([]);
      expect(problemOf(p).labels!.C2).toEqual(['Security · CH3', 'Flexibility · CH4']);
      // The reviewer narrows it; the note stays with the label.
      const { rounds } = await recordRound(run, { ...WHO, labels: [{ characteristicId: 'CH4', iso: 'Flexibility', componentIds: ['C1'], apply: true }] }, NOW);
      expect(rounds[0]!.review!.state.labels[2]).toMatchObject({ characteristicId: 'CH4', componentIds: ['C1'], note: p.labels[2]!.note });
      // Only architectural needs are labels, as before.
      expect(await on(await placed({}))).toEqual({ CH1: ['C1'], CH3: ['C1', 'C2', 'C3'] });
    });

    it('a component without operations takes a need only through a non-functional requirement or a constraint', async () => {
      // CH1 cites R1 and R2, functional requirements: step 4 maps them to C2 here, and C2 still does not take it.
      expect(await on(await placed({}, { R1: ['C2'], R2: ['C2'] }))).toEqual({ CH1: ['C1'], CH3: ['C1', 'C2', 'C3'] });
      // A constraint does (R5), and a component that holds operations takes nothing that way (R4 on C1, whose operations CH3 leaves out).
      const run = await placed({ CH4: { architectural: true, operationIds: ['OP1'], componentIds: ['C1'] }, CH3: { operationIds: ['OP3'], componentIds: ['C3'] } }, { R4: ['C1'], R5: ['C2'] });
      expect(await on(run)).toEqual({ CH1: ['C1'], CH3: ['C2', 'C3'], CH4: ['C1', 'C2'] });
      // Two components without operations, one requirement: one sentence.
      const model = gold('model');
      model.components.push({ id: 'C4', name: 'Nhật ký', kind: 'component' });
      const two = await placed({}, { R4: ['C4'] });
      await two.writeJson('model.json', { revision: 0, ...model });
      expect((await buildProposal(two, 0)).labels[1]).toMatchObject({
        componentIds: ['C1', 'C2', 'C3', 'C4'], note: 'Kiểm soát truy cập, Nhật ký hold no operation, so they take this need from R4, which step 4 maps to them.',
      });
    });

    it('a need on operations that no internal component holds is on none, with a note', async () => {
      const p = await buildProposal(await placed({ CH1: { operationIds: ['OP9'], componentIds: [] } }), 0);
      expect(p.labels[0]).toMatchObject({ characteristicId: 'CH1', componentIds: [], apply: false, note: null });
      expect(p.notes).toEqual(['Characteristic CH1 is on no internal component; its label applies nowhere until the reviewer places it.']);
    });

    it('the ranking counts the same components', async () => {
      const { characteristicRanking } = await quantumStatus(await placed({}));
      expect(Object.fromEntries(characteristicRanking.map((r) => [r.quality, r.components]))).toEqual({
        security: ['C1', 'C2', 'C3'], data_integrity: ['C1'], performance: ['C1', 'C3'], deployment: ['C1', 'C2', 'C3'],
      });
    });
  });
});

describe('stage 4.5 rounds on a run', () => {
  it('works only on an accepted revision', async () => {
    const run = await clinicRun(false);
    await expect(recordRound(run, WHO, NOW)).rejects.toThrow(QuantumRefused);
    expect(await quantumStatus(run)).toMatchObject({ revision: 0, accepted: false, proposal: null, reason: expect.stringContaining('accept') });
  });

  it('records a round: confirmed keep_shared stores become hard rules, the solver runs, the round cannot be recorded twice', async () => {
    const run = await clinicRun();
    const before = await quantumStatus(run);
    expect(before).toMatchObject({ accepted: true, currentRound: 1, rounds: [{ round: 1, review: null, analysis: null }], selection: null });
    expect(before.proposal?.edges).toHaveLength(3);

    await expect(recordRound(run, { ...WHO, modes: { REL9: 'SYNC' } })).rejects.toThrow(QuantumBadRequest);
    await expect(recordRound(run, { ...WHO, keepShared: { D3: true } })).rejects.toThrow(/only a keep_shared data item/);
    await expect(recordRound(run, { ...WHO, labels: [{ characteristicId: 'CH1', iso: null, componentIds: ['C1'], apply: true }] })).rejects.toThrow(/without an ISO/);
    await expect(recordRound(run, { ...WHO, keepApart: [{ left: 'C1', right: 'C1', basis: '' }] })).rejects.toThrow(/two different/);

    const status = await recordRound(run, { ...WHO, keepShared: { D1: true }, modes: { REL3: 'ASYNC' } }, NOW);
    const problem = (await run.json('11-quantum/rev-0/round-1/problem.json')).problem;
    expect(problem.stores.find((s: { id: string }) => s.id === 'D1').policy).toBe('KEEP_SHARED');
    expect(problem.stores.find((s: { id: string }) => s.id === 'D2').policy).toBe('SPLITTABLE');
    expect(problem.edges.find((e: { id: string }) => e.id === 'REL3').mode).toBe('ASYNC');
    expect(await run.json('11-quantum/rev-0/proposal.json')).toMatchObject({ revision: 0 });
    expect(await run.json('11-quantum/rev-0/rounds.json')).toEqual({ rounds: [{ round: 1, startedAt: NOW.toISOString(), feedback: null }] });
    const round = status.rounds[0]!;
    expect(round.analysis).toMatchObject({ search: { backend: 'EXHAUSTIVE', status: 'OPTIMAL' }, enumerated: 5 });
    expect(round.options?.top.length).toBeGreaterThan(0);
    expect(round.options?.leader).toMatchObject({ groups: expect.any(Array), k: expect.any(Number) });
    expect(round.options?.top[0]?.groupNames[0]?.[0]).not.toMatch(/^C\d$/);
    await expect(recordRound(run, WHO)).rejects.toThrow(/already recorded/);
  });

  it('keeps the ranking of the characteristics with the round: a later change of the ranking does not change what its reviewer saw', async () => {
    const run = await clinicRun();
    const before = (await quantumStatus(run)).characteristicRanking;
    await recordRound(run, WHO, NOW);
    await run.writeJson('6-characteristics/rev-0/output.json', { characteristics: [], proposals: [] });
    const status = await quantumStatus(run);
    expect(status.characteristicRanking).toEqual([]);
    expect(before.length).toBeGreaterThan(0);
    expect(status.rounds[0]!.review!.ranking).toEqual(before);
  });

  it('explains an INFEASIBLE round by its conflict and refuses the LLM calls on it', async () => {
    // D1 read by OP3 too: a confirmed KEEP_SHARED store joins C1 and C3, which a KEEP_APART pair separates.
    const run = await clinicRun();
    const workflows = gold('2-workflows').analysis;
    workflows.data[0].readBy = ['OP1', 'OP3'];
    await run.writeJson('2-workflows/output.json', workflows);
    const infeasible = await recordRound(run, { ...WHO, keepShared: { D1: true }, keepApart: [{ left: 'C1', right: 'C3', basis: 'regulation' }] });
    const analysis = infeasible.rounds[0]!.analysis!;
    expect(analysis.search.status).toBe('INFEASIBLE');
    expect(analysis.conflicts[0]?.text).toContain('C1');
    expect(infeasible.rounds[0]!.options).toMatchObject({ leader: null, labelSensitivity: null });
    await expect(runPartitions(run, { deps: fakes().deps })).rejects.toThrow(/No partition satisfies/);
    await expect(runCount(run, { deps: fakes().deps })).rejects.toThrow(/No partition satisfies/);
  });

  it('adds LLM partitions once per round and stores the call artefacts under the round', async () => {
    const run = await clinicRun();
    await expect(runPartitions(run, { deps: fakes().deps })).rejects.toThrow(/not been recorded/);
    await recordRound(run, WHO);
    const { deps, seen } = fakes([{ id: 'LLM-01', groups: [['C1'], ['C2', 'C3']], title: 't', rationale: 'r', tradeoff: 'x', evidenceIds: [] }]);
    const status = await runPartitions(run, { deps, useCache: false }, NOW);
    expect(seen.useCache).toEqual([false]);
    expect(seen.partitions[0]).toMatchObject({ ranking: 'SYNC_FIRST', previousRound: null, requirements: expect.any(Array) });
    expect(seen.partitions[0]!.problem.components).toHaveLength(3);
    expect(await run.json('11-quantum/rev-0/round-1/partitions/raw.json')).toEqual({ call: 'partitions' });
    expect(status.rounds[0]!.partitions?.summary).toMatchObject({ llmProposed: 1, llmValid: 1 });
    const options = status.rounds[0]!.options!;
    const llm = [...options.top, ...options.rejected].find((o) => o.origin !== 'SOLVER')!;
    expect(llm.acceptability).toBeDefined();
    expect(options.top.every((o) => o.acceptability!.acceptable) || options.acceptance!.acceptable === 0).toBe(true);
    await expect(runPartitions(run, { deps })).rejects.toThrow(/already proposed/);
  });

  it('describes the leader the reviewer sees: ties, LLM agreement and the count option come from the revised ranking', async () => {
    // C1 Security and C3 Reliability joined by REL3 (UNKNOWN); REL1 and REL2 ASYNC. Studio's leader is every component
    // alone (cutting REL3 is free on its five axes); with the tax the leader keeps C1 and C3 together.
    const labels = [
      { characteristicId: 'CH1', iso: 'Security' as const, componentIds: ['C1'], apply: true },
      { characteristicId: 'CH3', iso: 'Reliability' as const, componentIds: ['C3'], apply: true },
    ];
    const review = { ...WHO, modes: { REL1: 'ASYNC' as const, REL2: 'ASYNC' as const }, labels };
    const proposal = (groups: string[][]): LlmPartition => ({ id: 'LLM-01', groups, title: 't', rationale: 'r', tradeoff: 'x', evidenceIds: [] });
    const run = await clinicRun();
    const recorded = (await recordRound(run, review, NOW)).rounds[0]!.options!;
    expect(recorded.leader!.groups).toEqual([['C1', 'C3'], ['C2']]);
    expect(recorded.acceptance).toEqual({ acceptable: 5, candidates: 5, scope: 'ALL' });
    const studio = (await runPartitions(run, { deps: fakes([proposal([['C1'], ['C2'], ['C3']])]).deps }, NOW)).rounds[0]!;
    expect(studio.options!.leader!.groups).toEqual([['C1', 'C3'], ['C2']]);
    expect(studio.partitions!.summary).toMatchObject({ llmValid: 1, llmAgreesWithLeader: false });

    const other = await clinicRun();
    await recordRound(other, review, NOW);
    const agreed = (await runPartitions(other, { deps: fakes([proposal([['C1', 'C3'], ['C2']])]).deps }, NOW)).rounds[0]!;
    expect(agreed.options!.leader).toMatchObject({ groups: [['C1', 'C3'], ['C2']], origin: 'BOTH' });
    expect(agreed.partitions!.summary.llmAgreesWithLeader).toBe(true);
    const problem = (await other.json('11-quantum/rev-0/round-1/problem.json')).problem;
    const counted = (await runCount(other, { deps: fakes([], { proposals: [], signals: signals(problem) }).deps }, NOW)).rounds[0]!;
    expect(counted.count!.options.find((o) => o.sources.includes('Solver: step 6 leading partition'))?.groups).toEqual([['C1', 'C3'], ['C2']]);

    // No labels: {C1, C3} {C2} and every component alone cost the same on the five axes, so Studio counts a tie of two;
    // only the second cuts REL3, so the leader shown stands alone.
    const plain = await clinicRun();
    const off = labels.map((l) => ({ ...l, apply: false }));
    const untied = (await recordRound(plain, { ...review, labels: off }, NOW)).rounds[0]!.options!;
    expect(untied.leader!.groups).toEqual([['C1', 'C3'], ['C2']]);
    expect(untied.tiedWithLeader).toBe(1);
    // Every edge UNKNOWN and no labels: no partition differs from another except by the tax.
    const even = await clinicRun();
    const tied = (await recordRound(even, { ...WHO, modes: { REL1: 'UNKNOWN', REL2: 'UNKNOWN' }, labels: off }, NOW)).rounds[0]!.options!;
    expect(tied.leader!.groups).toEqual([['C1', 'C2', 'C3']]);
    expect(tied.tiedWithLeader).toBe(1);
  });

  it('ranks the count options with the candidates the leader was chosen from, a partition only the LLM found included', async () => {
    // Ten components, two dependencies (U→V of unknown mode, W1→W2 ASYNC): too many SYNC clusters to rank every partition,
    // and the search drops those that keep U with V. The LLM proposes one, and it leads.
    const run = await clinicRun();
    const ids = ['U', 'V', 'W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8'];
    const link = (id: string, from: string, to: string, mode: string) => ({ id, from, to, capability: 'x', sourceRequirementIds: ['R1'], basis: 'explicit', mode, rationale: null });
    await run.writeJson('model.json', { revision: 0, components: ids.map((id) => ({ id, name: id, kind: 'component' })), relationships: [link('REL1', 'U', 'V', 'unknown'), link('REL2', 'W1', 'W2', 'async')] });
    await run.writeJson('2-workflows/output.json', { data: [] });
    await run.writeJson('3-components/output.json', { components: ids.map((id) => ({ id, name: id, operationIds: [`OP-${id}`] })) });
    const need = (id: string, quality: string, on: string) => ({ id, quality, name: id, sourceRequirementIds: ['R4'], operationIds: [`OP-${on}`], componentIds: [on], architectural: true });
    await run.writeJson('6-characteristics/rev-0/output.json', { characteristics: [need('CH1', 'security', 'U'), need('CH2', 'performance', 'V')], proposals: [] });
    const recorded = (await recordRound(run, WHO, NOW)).rounds[0]!.options!;
    expect([recorded.acceptance!.scope, recorded.leader!.k]).toEqual(['FOUND_POOL', 9]);

    const groups = [ids.filter((id) => id !== 'W2'), ['W2']];
    const problem = (await run.json('11-quantum/rev-0/round-1/problem.json')).problem;
    const count = { llmCount: 2, guardedCount: 2, guardReason: 'x', criteria: [], rationale: 'x', checks: [] };
    const { deps } = fakes([{ id: 'LLM-01', groups, title: 't', rationale: 'r', tradeoff: 'x', evidenceIds: [] }], { proposals: [count], signals: signals(problem) });
    expect((await runPartitions(run, { deps }, NOW)).rounds[0]!.options!.leader).toMatchObject({ id: 'LLM-01', k: 2, origin: 'LLM' });
    const options = (await runCount(run, { deps }, NOW)).rounds[0]!.count!.options;
    // The leader is the option for two quanta, and there is no second, worse one with the same number.
    expect(options.filter((o) => o.k === 2).map((o) => [o.option, o.id, o.sources])).toEqual([
      ['A', 'LLM-01', ['LLM k=2', 'Code: 2 characteristic sets to satisfy; still mixed: 2 in Q1', 'Solver: step 6 leading partition']],
    ]);
    expect(options[0]!.groups.map((g) => g.length)).toEqual([9, 1]);
  });

  it('records which labels the count of the leader rests on, each as a warning, and keeps that when partitions and counts are added', async () => {
    // No dependency between the components: Security on C1 and Reliability on C3 alone make the two quanta (ADR 0017).
    const run = await clinicRun();
    await run.writeJson('model.json', { revision: 0, stopped: 'no_issues', openIssueIds: [], ...gold('model'), relationships: [] });
    const labels = [
      { characteristicId: 'CH1', iso: 'Security' as const, componentIds: ['C1'], apply: true },
      { characteristicId: 'CH3', iso: 'Reliability' as const, componentIds: ['C3'], apply: true },
    ];
    const recorded = (await recordRound(run, { ...WHO, labels }, NOW)).rounds[0]!;
    const rests = {
      checked: 2,
      changes: [
        { componentId: 'C1', characteristic: 'Security', labelIds: ['CH1'], k: 1 },
        { componentId: 'C3', characteristic: 'Reliability', labelIds: ['CH3'], k: 1 },
      ],
    };
    expect(recorded.options!.leader!.k).toBe(2);
    expect(recorded.options!.labelSensitivity).toEqual(rests);
    expect((await run.json('11-quantum/rev-0/round-1/options.json')).labelSensitivity).toEqual(rests);
    const name = (id: string) => recorded.review!.state.components.find((c) => c.id === id)!.name;
    expect(recorded.analysis!.findings).toEqual([
      expect.objectContaining({ ruleId: 'STEP11-COUNT-RESTS-ON-LABEL', severity: 'warning', recordId: 'C1', message: expect.stringContaining(`Security (CH1) of ${name('C1')}: without it the leading partition has 1 quantum instead of 2`) }),
      expect.objectContaining({ ruleId: 'STEP11-COUNT-RESTS-ON-LABEL', severity: 'warning', recordId: 'C3', message: expect.stringContaining(`Reliability (CH3) of ${name('C3')}`) }),
    ]);

    const problem = (await run.json('11-quantum/rev-0/round-1/problem.json')).problem;
    const { deps } = fakes([{ id: 'LLM-01', groups: [['C1'], ['C2', 'C3']], title: 't', rationale: 'r', tradeoff: 'x', evidenceIds: [] }], { proposals: [], signals: signals(problem) });
    await runPartitions(run, { deps }, NOW);
    const later = (await runCount(run, { deps }, NOW)).rounds[0]!;
    expect(later.count).not.toBeNull();
    expect(later.options!.labelSensitivity).toEqual(rests);
    expect(later.analysis!.findings).toEqual(recorded.analysis!.findings);

    // A round recorded before the value existed has no such field and is not computed again.
    const { labelSensitivity: _, ...older } = await run.json('11-quantum/rev-0/round-1/options.json');
    await run.writeJson('11-quantum/rev-0/round-1/options.json', older);
    expect((await quantumStatus(run)).rounds[0]!.options!.labelSensitivity).toBeNull();
  });

  it('describes interfaces and stores once per round, with the actors and component purposes', async () => {
    const run = await clinicRun();
    await recordRound(run, WHO);
    const { deps, seen } = fakes();
    const status = await runSurfaces(run, { deps }, NOW);
    expect(status.rounds[0]!.surfaces).toMatchObject({ record: { undescribedStores: ['D1'] }, at: NOW.toISOString() });
    expect(seen.surfaces[0]!.actors.length).toBeGreaterThan(0);
    expect(Object.keys(seen.surfaces[0]!.purposes)).toEqual(['C1', 'C2', 'C3']);
    expect(await run.json('11-quantum/rev-0/round-1/surfaces/raw.json')).toEqual({ call: 'surfaces' });
    await expect(runSurfaces(run, { deps })).rejects.toThrow(/already described/);
    const failing: Partial<QuantumDeps> = { proposeSurfaces: async () => ({ record: null, usage: [], findings: [{ ruleId: 'LLM-HTTP-ERROR', severity: 'blocking', path: '', message: 'HTTP 503' }] }) };
    const other = await clinicRun();
    await recordRound(other, WHO);
    await expect(runSurfaces(other, { deps: failing })).rejects.toThrow(QuantumLlmFailed);
    expect((await quantumStatus(other)).rounds[0]!.surfaces).toBeNull();
  });

  it('keeps nothing when the provider fails, so the call can be tried again', async () => {
    const run = await clinicRun();
    await recordRound(run, WHO);
    const failing: Partial<QuantumDeps> = {
      proposePartitions: async () => ({ proposals: [], usage: [], findings: [{ ruleId: 'LLM-HTTP-ERROR', severity: 'blocking', path: '', message: 'HTTP 503' }] }),
    };
    await expect(runPartitions(run, { deps: failing })).rejects.toThrow(QuantumLlmFailed);
    expect((await quantumStatus(run)).rounds[0]!.partitions).toBeNull();
    await expect(runPartitions(run, { deps: fakes().deps })).resolves.toBeTruthy();
  });

  it('builds options A/B/C from the count, guards the reviewer’s partition and confirms only a fresh guard', async () => {
    const run = await clinicRun();
    await recordRound(run, WHO);
    await expect(checkPartition(run, { groups: [['C1', 'C2', 'C3']], baseOption: 'A' })).rejects.toThrow(/Option A does not exist/);
    const problem = (await run.json('11-quantum/rev-0/round-1/problem.json')).problem;
    const { deps, seen } = fakes([], { proposals: [], signals: signals(problem) });
    const counted = await runCount(run, { deps }, NOW);
    const leader = counted.rounds[0]!.options!.leader!;
    expect(seen.counts[0]!.leaderCount).toBe(leader.k);
    const options = counted.rounds[0]!.count!.options;
    expect(options.map((o) => o.option)).toEqual(['A', 'B', 'C'].slice(0, options.length));
    expect(await run.json('11-quantum/rev-0/round-1/count/raw.json')).toEqual({ call: 'count' });
    await expect(runCount(run, { deps })).rejects.toThrow(/already proposed/);

    await expect(confirmPartition(run, { groups: options[0]!.groups, ...WHO })).rejects.toThrow(/Run the guard again/);
    const checked = await checkPartition(run, { groups: options[0]!.groups, baseOption: 'A' }, NOW);
    expect(checked.guard.status).not.toBe('BLOCKED');
    expect(checked.status.rounds[0]!.guard?.digest).toBe(checked.guard.digest);
    const other = JSON.stringify(options[0]!.groups) === JSON.stringify([['C1', 'C2', 'C3']]) ? [['C1'], ['C2'], ['C3']] : [['C1', 'C2', 'C3']];
    await expect(confirmPartition(run, { groups: other, ...WHO })).rejects.toThrow(QuantumRefused);
    const blocked = await checkPartition(run, { groups: [['C1']] });
    expect(blocked.guard.status).toBe('BLOCKED');
    await expect(confirmPartition(run, { groups: [['C1']], ...WHO })).rejects.toThrow(/Guard blocked/);

    await checkPartition(run, { groups: options[0]!.groups, baseOption: 'A' }, NOW);
    const confirmed = await confirmPartition(run, { groups: options[0]!.groups, ...WHO }, NOW);
    expect(confirmed.selection).toMatchObject({ round: 1, option: 'A', actor: 'reviewer', provenance: 'HUMAN_DECISION' });
    expect(confirmed.recheck).toEqual({ status: 'CURRENT', guard: null });
    expect((await confirmedQuantum(run, 0)).selection.groups).toEqual(options[0]!.groups);
  });

  it('starts a new round from the previous review with feedback; a changed problem makes the selection STALE', async () => {
    const run = await clinicRun();
    await expect(startNextRound(run, 'more quanta')).rejects.toThrow(/not been recorded/);
    await recordRound(run, { ...WHO, keepShared: { D1: true } });
    await checkPartition(run, { groups: [['C1', 'C2', 'C3']] });
    await confirmPartition(run, { groups: [['C1', 'C2', 'C3']], ...WHO });
    await expect(startNextRound(run, '   ')).rejects.toThrow(QuantumBadRequest);
    await expect(startNextRound(run, 'x'.repeat(1501))).rejects.toThrow(QuantumBadRequest);

    const next = await startNextRound(run, 'REL3 is asynchronous.', NOW);
    expect(next.currentRound).toBe(2);
    expect(next.rounds.map((r) => [r.round, r.feedback])).toEqual([[1, null], [2, 'REL3 is asynchronous.']]);
    expect(next.proposal?.stores.find((s) => s.id === 'D1')?.keepShared).toBe(true);
    expect(next.recheck?.status).toBe('CURRENT');
    await expect(checkPartition(run, { groups: [['C1', 'C2', 'C3']] })).rejects.toThrow(/Round 2 has not been recorded/);

    const { deps, seen } = fakes();
    await recordRound(run, { ...WHO, modes: { REL3: 'ASYNC' } });
    await runPartitions(run, { deps });
    expect(seen.partitions[0]!.previousRound).toMatchObject({ round: 1, feedback: 'REL3 is asynchronous.', leaderGroups: expect.any(Array) });
    const status = await quantumStatus(run);
    expect(status.recheck?.status).toBe('STALE');
    await expect(confirmedQuantum(run, 0)).rejects.toThrow(/STALE/);
  });

  it('allows at most five rounds', async () => {
    const run = await clinicRun();
    for (let r = 1; r < MAX_ROUNDS; r += 1) {
      await recordRound(run, WHO);
      await startNextRound(run, `round ${r + 1}`);
    }
    await recordRound(run, WHO);
    await expect(startNextRound(run, 'again')).rejects.toThrow(/at most 5 rounds/);
  });
});
