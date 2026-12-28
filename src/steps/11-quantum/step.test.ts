import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Finding } from '../../contracts/finding.js';
import { toProviderSchema } from '../../llm/schema.js';
import type { StructuredCall, StructuredDeps, StructuredResult } from '../../llm/structured.js';
import type { Analysis, Preferences, QuantumContext, QuantumProblem, Ranking } from './contract.js';
import { buildCountSchema, buildPartitionSchema, buildSurfacesSchema, DEFAULT_PREFERENCES, evidenceIds, quantumLabels, SLIDE_RULES, SurfaceBasis } from './contract.js';
import { acceptability, candidateId, canonicalGroups, costDrivers, Fnv64, groupKey, hardConstraints, isFeasible, rankPrefix, scoreBounds, syncClusters, vectorOf } from './costs.js';
import { Engine } from './engine.js';
import { enumerateUnits } from './enumerate.js';
import { reconcile, signals } from './count.js';
import { normalizeCountAnswer, normalizePartitionCandidate, normalizeProblem, quantumNumber } from './normalize.js';
import { type Json, fixture, studioProfiles, toPrefs, toProblem, toSignals } from './parity-fixtures.js';
import { buildCountMessages, buildPartitionMessages, buildSurfacesMessages, FOCI } from './prompt.js';
import { RULES } from './rules.js';
import { acceptableAnchors, analyze, bestByCount, closure, combine, conflictWitnesses, labelFindings, labelGroups, labelSensitivity, optimalOptions, partitionIssues, tiedWithLeader, topOptions } from './solver.js';
import { PARTITION_FOCI, proposeCounts, proposePartitions, proposeSurfaces } from './step.js';

// Parity with Quantum Studio (knowledge/quantum/parity/*.json, produced by Studio's own code at
// commit 30f8f19). Up to 8 components every field must match exactly, ids included. For the 10-component
// fixtures the gold is Studio's exhaustive algorithm run on all partitions (`exact_by_enumeration*`):
// vectors, groups and keys are compared, not ids (this port names partitions above 8 components `X-<hash>`).

const RANKINGS: Ranking[] = ['WEIGHTED', 'SYNC_FIRST', 'CHARACTERISTIC_FIRST'];

/** Every exhaustive analysis block in the fixtures: [name, architecture, preferences, analysis, best_with_count, count_signals]. */
const ANALYSES: [string, Json, Preferences, Json, Json | undefined, Json | undefined][] = [];
for (const name of ['ticket_example', 'ticket_example_custom_weights', 'ticket_unknown_create_route', 'clinic_all_sync_r3_perf',
  'clinic_e1_async_r3_perf', 'infeasible_transitive_abcde', 'infeasible_oc10_ticket']) {
  const f = fixture(name);
  ANALYSES.push([name, f.input.architecture, toPrefs(f.preferences), f.expected.analysis, f.expected.best_with_count_SYNC_FIRST, f.expected.count_signals]);
}
for (const name of ['count_chain4_all_sync_collapse', 'count_chain4_async1_guard', 'count_chain5_unknown1_async3', 'count_chain6_async13']) {
  const f = fixture(name);
  ANALYSES.push([name, f.input.architecture, toPrefs(f.preferences), f.expected.analysis, f.expected.best_with_count_SYNC_FIRST, f.expected.signals]);
}
{
  const f = fixture('clinic_round_flow');
  const prefs = toPrefs(f.preferences);
  ANALYSES.push(['clinic_round_flow import', f.expected.import.architecture, prefs, f.expected.import_analysis, undefined, undefined]);
  ANALYSES.push(['clinic_round_flow round 1', f.expected.round1_review.architecture, prefs, f.expected.round1_analysis, f.expected.round1_best_with_count, undefined]);
  ANALYSES.push(['clinic_round_flow round 2', f.expected.round2_review.architecture, prefs, f.expected.round2_analysis, undefined, undefined]);
}

const studioDriver = (d: Json) => ({ axis: d.axis, subject: d.subject, components: d.components, quanta: d.quanta, units: d.units });

describe.each(ANALYSES)('parity: %s', (_name, arch, prefs, gold, bestGold, signalsGold) => {
  const problem = toProblem(arch);

  it('builds the same profile labels and hard constraints', () => {
    for (const [id, labels] of Object.entries(gold.profiles as Record<string, Record<string, string[]>>)) {
      expect(studioProfiles(arch)[id]!.slice().sort()).toEqual(Object.keys(labels).sort());
    }
    expect(hardConstraints(problem)).toEqual(gold.hard_constraints.map((r: Json) => ({ kind: r.kind, index: r.index, components: r.components, basis: r.basis })));
  });

  it('enumerates the same feasible candidates (ids, groups, vectors, scores, drivers, score bounds)', () => {
    const a = analyze(problem, prefs, 'WEIGHTED');
    expect(a.enumerated).toBe(gold.enumerated);
    expect(a.feasibleCount).toBe(gold.feasible_count);
    expect(a.search.status).toBe(gold.status);
    expect(a.search.backend).toBe('EXHAUSTIVE');
    expect(a.feasible.map((c) => ({ id: c.id, groups: c.groups, k: c.k, vector: c.vector, score: c.score })))
      .toEqual(gold.feasible.map((c: Json) => ({ id: c.id, groups: c.groups, k: c.k, vector: c.vector, score: c.score })));
    expect(a.feasible.map((c) => c.drivers)).toEqual(gold.feasible.map((c: Json) => c.drivers.map(studioDriver)));
    expect(a.feasible.map((c) => scoreBounds(problem, c.groups, prefs))).toEqual(gold.feasible.map((c: Json) => ({
      lower: c.score_bounds.lower, upper: c.score_bounds.upper, unresolvedEdges: c.score_bounds.unresolved_edges, conditionalEdges: c.score_bounds.conditional_edges,
    })));
    expect(a.frontier.map((c) => c.id)).toEqual(gold.frontier_ids);
  });

  it.each(RANKINGS)('ranks the frontier the same way under %s', (ranking) => {
    expect(analyze(problem, prefs, ranking).ranked.map((c) => c.id)).toEqual(gold.ranked_ids[ranking]);
  });

  it('explains INFEASIBLE with the same conflict witnesses', () => {
    const a = analyze(problem, prefs);
    expect(a.conflicts).toEqual(gold.conflict_witnesses ?? []);
    if (gold.status === 'INFEASIBLE') {
      expect(a.findings.map((f) => f.ruleId)).toEqual(a.conflicts.map(() => RULES.INFEASIBLE));
      expect(a.findings.every((f) => f.severity === 'blocking')).toBe(true);
    }
  });

  it.runIf(bestGold)('finds the same best partition per k (SYNC_FIRST)', () => {
    const best = bestByCount(problem, prefs, 'SYNC_FIRST');
    for (const row of bestGold) {
      const { candidate, status } = best(row.k);
      expect(status).toBe(row.status);
      expect(candidate && { id: candidate.id, groups: candidate.groups, vector: candidate.vector, score: candidate.score })
        .toEqual(row.best && { id: row.best.id, groups: row.best.groups, vector: row.best.vector, score: row.best.score });
    }
  });

  it.runIf(signalsGold)('computes the same count signals', () => {
    expect(signals(problem)).toEqual(toSignals(signalsGold));
  });
});

describe('parity: step 6 pool with an LLM partition (clinic_round_flow round 1)', () => {
  const f = fixture('clinic_round_flow');
  const problem = toProblem(f.expected.round1_review.architecture);
  const prefs = toPrefs(f.preferences);
  const gold = f.expected.round1_hybrid;
  const names = Object.fromEntries(problem.components.map((c) => [c.id, c.name]));
  const payload = f.expected.round1_partition_run.proposals[0].payload;
  const combined = combine(problem, prefs, 'SYNC_FIRST', analyze(problem, prefs, 'SYNC_FIRST'),
    [{ id: 'LLM-01', groups: payload.groups, title: payload.title, rationale: payload.rationale, tradeoff: payload.tradeoff }]);

  it('merges the LLM partition into the solver pool as BOTH', () => {
    expect(combined.analysis.feasible.map((c) => c.id)).toEqual(gold.pool.map((c: Json) => c.id));
    expect(combined.analysis.frontier.map((c) => c.id)).toEqual(gold.frontier_ids);
    expect(combined.analysis.ranked.map((c) => c.id)).toEqual(gold.ranked_ids);
    expect(combined.origins).toEqual(Object.fromEntries(Object.entries(gold.origins as Record<string, Json>).map(([id, o]) => [id, {
      origin: o.origin, llmIds: o.llm_ids, ...(o.title !== undefined ? { title: o.title, rationale: o.rationale, tradeoff: o.tradeoff } : {}),
    }])));
    expect(combined.summary).toEqual({
      solverCandidates: gold.summary.solver_candidates, llmProposed: gold.summary.llm_proposed, llmValid: gold.summary.llm_valid,
      agreements: gold.summary.agreements, llmOnly: gold.summary.llm_only, llmAgreesWithLeader: gold.summary.llm_agrees_with_leader,
    });
    expect(tiedWithLeader(combined.analysis)).toBe(gold.tied_with_leader);
  });

  it('returns the same top-5 options', () => {
    expect(topOptions(combined.analysis, prefs, 'SYNC_FIRST', names, combined.origins)).toEqual(gold.options_limit5.map((o: Json) => ({
      rank: o.rank, id: o.id, origin: o.origin, pareto: o.pareto, groups: o.groups, groupNames: o.group_names, score: o.score,
      vector: { syncCross: o.vector.sync_cross, dataSplit: o.vector.data_split, asyncShared: o.vector.async_shared,
        characteristicSpread: o.vector.characteristic_spread, characteristicMix: o.vector.characteristic_mix },
      rationale: o.rationale, tradeoff: o.tradeoff,
    })));
  });

  it('drops an LLM partition that misses a component, with a finding', () => {
    const bad = combine(problem, prefs, 'SYNC_FIRST', analyze(problem, prefs), [{ id: 'LLM-02', groups: [['C1'], ['C2']], title: null, rationale: null, tradeoff: null }]);
    expect(bad.summary.llmValid).toBe(0);
    expect(bad.analysis.findings).toEqual([expect.objectContaining({ ruleId: RULES.PARTITION_DROPPED, recordId: 'LLM-02' })]);
  });
});

// ---------------------------------------------------------------- above 8 components

const keyOf = (c: { vector: readonly number[]; k: number }, prefs: Preferences, ranking: Ranking) => rankPrefix(c.vector, c.k, prefs, ranking);
const sortedJson = (items: unknown[]) => items.map((x) => JSON.stringify(x)).sort();

function expectExactBlocks(a: Analysis, gold: Json, problem: QuantumProblem, prefs: Preferences, ranking: Ranking, bestKey: string) {
  expect(a.search).toMatchObject({ backend: 'EXHAUSTIVE_BLOCKS', status: 'OPTIMAL', completeFeasibleSet: true, frontierScope: 'GLOBAL', optimalityProven: true });
  expect(a.feasibleCount).toBe(gold.feasible_count);
  expect(a.search.frontierTiesCapped).toBe(false);
  // the global frontier: same partitions with the same vectors (groups in canonical form)
  expect(sortedJson(a.frontier.map((c) => [canonicalGroups(c.groups), c.vector, c.score])))
    .toEqual(sortedJson(gold.frontier.map((c: Json) => [canonicalGroups(c.groups), c.vector, c.score])));
  // ranked: the same order of keys (ids only break ties among equal keys)
  const goldById = new Map(gold.frontier.map((c: Json) => [c.id, c]));
  const goldRanked = (gold.ranked_ids ?? gold.ranked_ids_SYNC_FIRST).map((id: string) => goldById.get(id));
  expect(a.ranked.map((c) => keyOf(c, prefs, ranking))).toEqual(goldRanked.map((c: Json) => keyOf(c, prefs, ranking)));
  // best per k: the same key and vector; the partition is feasible and really has that vector
  const best = bestByCount(problem, prefs, ranking);
  const rules = hardConstraints(problem);
  for (const [k, row] of Object.entries(gold[bestKey] as Record<string, Json>)) {
    const { candidate, status } = best(Number(k));
    expect(status).toBe('EXHAUSTIVE_OPTIMAL');
    expect(candidate!.vector).toEqual(row.vector);
    expect(candidate!.score).toBe(row.score);
    expect(candidate!.k).toBe(Number(k));
    expect(vectorOf(costDrivers(problem, candidate!.groups))).toEqual(row.vector);
    expect(isFeasible(rules, candidate!.groups)).toBe(true);
  }
}

describe('parity above 8 components: exact enumeration over must-link blocks', () => {
  it('chain10_async4: global frontier, ranking and best per k equal the exhaustive gold', () => {
    const f = fixture('chain10_async4_cpsat');
    const problem = toProblem(f.input.architecture);
    const prefs = toPrefs(f.preferences);
    const started = performance.now();
    const a = analyze(problem, prefs, 'SYNC_FIRST');
    const ms = performance.now() - started;
    expectExactBlocks(a, f.expected.exact_by_enumeration, problem, prefs, 'SYNC_FIRST', 'best_per_k_SYNC_FIRST');
    expect(a.ranked[0]!.groups).toEqual(canonicalGroups(f.expected.exact_by_enumeration.frontier[0].groups));
    console.log(`chain10 (B10 = ${a.enumerated} partitions): ${ms.toFixed(0)} ms (Studio enumeration ${f.expected.exact_by_enumeration.python_seconds} s)`);
  });

  it.each(RANKINGS)('ticket10_all_axes under %s: global frontier, ranking and best per k equal the exhaustive gold', (ranking) => {
    const f = fixture('ticket10_all_axes');
    const problem = toProblem(f.input.architecture);
    const prefs = toPrefs(f.preferences);
    const gold = f.expected[`exact_by_enumeration_${ranking}`];
    const a = analyze(problem, prefs, ranking);
    expect(a.search.blocks).toBe(9);
    expectExactBlocks(a, gold, problem, prefs, ranking, 'best_per_k');
    expect(signals(problem)).toEqual(toSignals(f.expected.count_signals));
  });

  it('keeps the top 5 by ranking key in the pool, so the top-5 options match the exhaustive order', () => {
    const f = fixture('ticket10_all_axes');
    const problem = toProblem(f.input.architecture);
    const prefs = toPrefs(f.preferences);
    const a = analyze(problem, prefs, 'WEIGHTED');
    const options = topOptions(a, prefs, 'WEIGHTED');
    expect(options).toHaveLength(5);
    expect(options.every((o) => o.pareto)).toBe(true);
    expect(options.map((o) => o.score)).toEqual(a.ranked.slice(0, 5).map((c) => c.score));
  });
});

describe('ids above 8 components', () => {
  it('FNV-1a 64 matches the reference value', () => {
    const h = new Fnv64();
    h.bytes(new TextEncoder().encode('a'));
    expect(h.hex()).toBe('af63dc4c8601ec8c');
  });

  it('the streaming id of the engine equals candidateId of the canonical groups', () => {
    const problem = toProblem(fixture('ticket10_all_axes').input.architecture);
    const { blocks } = closure(problem);
    const engine = new Engine(problem, blocks, []);
    for (const labels of [[0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6, 7, 8], [0, 1, 0, 2, 1, 0, 3, 3, 2]]) {
      const groups = engine.groupsOf(labels);
      expect(engine.idOf(labels)).toBe(candidateId(groups));
      expect(groups).toEqual(canonicalGroups(groups));
    }
    expect(candidateId([['B', 'A'], ['C']])).toBe(candidateId([['C'], ['A', 'B']]));
  });
});

// ---------------------------------------------------------------- bounded search above the exact limit

const chain = (size: number, asyncs: number[] = []): QuantumProblem => {
  const ids = Array.from({ length: size }, (_, i) => `C${i + 1}`);
  return {
    components: ids.map((id) => ({ id, name: id })),
    edges: ids.slice(1).map((t, i) => ({ id: `E${i + 1}`, source: ids[i]!, target: t, mode: asyncs.includes(i) ? 'ASYNC' as const : 'SYNC' as const, weight: 1, localTransaction: false, basis: '' })),
    stores: [], keepApart: [], labels: {},
  };
};

describe('bounded search (above the exact block limit)', () => {
  it('reaches the exact optimum on ticket10 and proves it when the budget allows', () => {
    const f = fixture('ticket10_all_axes');
    const problem = toProblem(f.input.architecture);
    const prefs = toPrefs(f.preferences);
    for (const ranking of RANKINGS) {
      const a = analyze(problem, prefs, ranking, { exactBlockLimit: 0 });
      expect(a.search).toMatchObject({ backend: 'BOUNDED_SEARCH', status: 'OPTIMAL', optimalityProven: true, completeFeasibleSet: false, frontierScope: 'FOUND_POOL' });
      const gold = f.expected[`exact_by_enumeration_${ranking}`];
      const goldLeader = gold.frontier.find((c: Json) => c.id === gold.ranked_ids[0]);
      expect(keyOf(a.ranked[0]!, prefs, ranking)).toEqual(keyOf(goldLeader, prefs, ranking));
      const rules = hardConstraints(problem);
      expect(a.feasible.every((c) => isFeasible(rules, c.groups))).toBe(true);
      expect(a.findings).toEqual([]);
    }
  });

  it('respects the node budget: FEASIBLE, not proved, never INFEASIBLE, constraints kept', () => {
    const f = fixture('ticket10_all_axes');
    const problem = toProblem(f.input.architecture);
    const a = analyze(problem, DEFAULT_PREFERENCES, 'SYNC_FIRST', { exactBlockLimit: 0, budget: { nodes: 40, ms: 10_000 } });
    expect(a.search).toMatchObject({ backend: 'BOUNDED_SEARCH', status: 'FEASIBLE', optimalityProven: false, budgetExhausted: true });
    expect(a.search.nodes).toBeLessThanOrEqual(40 + 7);
    expect(a.ranked.length).toBeGreaterThan(0);
    expect(a.feasible.every((c) => isFeasible(hardConstraints(problem), c.groups))).toBe(true);
    expect(a.findings).toEqual([expect.objectContaining({ ruleId: RULES.NOT_PROVED, severity: 'warning' })]);
  });

  it('runs a 24-component problem (24 blocks) within its time budget and keeps every KEEP_APART pair', () => {
    const problem = chain(24, [5, 11, 17]);
    problem.keepApart = [{ left: 'C1', right: 'C24', basis: 'test' }, { left: 'C3', right: 'C4', basis: 'test' }];
    problem.labels = Object.fromEntries(problem.components.map((c, i) => [c.id, [`L${i % 3}`]]));
    problem.stores = [{ id: 'S1', name: 'S1', members: ['C2', 'C9', 'C15'], policy: 'SPLITTABLE', weight: 1, basis: '' }];
    const started = performance.now();
    const a = analyze(problem, DEFAULT_PREFERENCES, 'SYNC_FIRST', { budget: { nodes: 5_000_000, ms: 600 } });
    const ms = performance.now() - started;
    expect(a.search.backend).toBe('BOUNDED_SEARCH');
    expect(a.search.status).not.toBe('INFEASIBLE');
    expect(ms).toBeLessThan(2_000);
    for (const c of a.feasible) {
      const where = new Map(c.groups.flatMap((g, i) => g.map((id) => [id, i] as const)));
      expect(where.get('C1')).not.toBe(where.get('C24'));
      expect(where.get('C3')).not.toBe(where.get('C4'));
      expect(c.vector).toEqual(vectorOf(costDrivers(problem, c.groups)));
    }
    // C3|C4 must be cut (KEEP_APART on a SYNC edge): the leader cuts exactly that SYNC edge
    expect(a.ranked[0]!.vector[0]).toBe(1);
    console.log(`24 blocks bounded: ${ms.toFixed(0)} ms, ${a.search.nodes} nodes, status ${a.search.status}, pool ${a.feasible.length}`);
  });

  it('bestWithCount above the limit: optimal per k when the tree is small, budget-limited otherwise', () => {
    const problem = chain(10, [4]);
    const exact = bestByCount(problem, DEFAULT_PREFERENCES, 'SYNC_FIRST');
    const bounded = bestByCount(problem, DEFAULT_PREFERENCES, 'SYNC_FIRST', { exactBlockLimit: 0 });
    for (const k of [1, 2, 3, 5]) {
      const b = bounded(k);
      expect(b.status).toBe('SEARCH_OPTIMAL');
      expect(b.candidate!.vector).toEqual(exact(k).candidate!.vector);
      expect(b.candidate!.k).toBe(k);
    }
    expect(bounded(11).status).toBe('INFEASIBLE');
    const tight = bestByCount(chain(24), DEFAULT_PREFERENCES, 'SYNC_FIRST', { countBudget: { nodes: 10, ms: 1000 } })(12);
    expect(['SEARCH_FEASIBLE', 'NOT_FOUND_IN_BUDGET']).toContain(tight.status);
  });
});

describe('must-link closure', () => {
  it('reports INFEASIBLE above 8 components when a KEEP_APART pair is closed into one block, with the shortest chain', () => {
    const problem = chain(10);
    problem.edges[1]!.localTransaction = true; // C2–C3
    problem.stores = [{ id: 'DB', name: 'Shared DB', members: ['C1', 'C2'], policy: 'KEEP_SHARED', weight: 1, basis: 'one store' }];
    problem.keepApart = [{ left: 'C1', right: 'C3', basis: 'isolate' }, { left: 'C5', right: 'C9', basis: 'fine' }];
    const a = analyze(problem);
    expect(a.search).toMatchObject({ status: 'INFEASIBLE', infeasibilityProof: 'MUST_LINK_CLOSURE_CONFLICTS_WITH_KEEP_APART' });
    expect(a.ranked).toEqual([]);
    expect(a.conflicts).toEqual(conflictWitnesses(hardConstraints(problem)));
    expect(a.conflicts).toHaveLength(1);
    expect(a.conflicts[0]!.path.map((s) => `${s.from}-${s.to}:${s.rule.kind}`)).toEqual(['C1-C2:KEEP_SHARED', 'C2-C3:LOCAL_TRANSACTION']);
    expect(a.findings[0]).toMatchObject({ ruleId: RULES.INFEASIBLE, severity: 'blocking' });
    expect(a.findings[0]!.message).toBe('KEEP_APART #0 separates C1 and C3, but C1–C2 (KEEP_SHARED #0) and C2–C3 (LOCAL_TRANSACTION #1) force them together.');
    expect(bestByCount(problem)(2)).toEqual({ candidate: null, status: 'INFEASIBLE' });
  });

  it('groups must-link components into blocks in input order', () => {
    const problem = chain(5);
    problem.stores = [{ id: 'DB', name: 'DB', members: ['C4', 'C2'], policy: 'KEEP_SHARED', weight: 1, basis: '' }];
    expect(closure(problem)).toEqual({ blocks: [['C1'], ['C2', 'C4'], ['C3'], ['C5']], conflict: false });
  });
});

describe('problem clean-up', () => {
  it('drops records with bad references, each with a finding, and keeps the rest', () => {
    const { problem, findings } = normalizeProblem({
      components: [{ id: 'A', name: 'A' }, { id: 'B', name: 'B' }, { id: 'A', name: 'again' }],
      edges: [
        { id: 'E1', source: 'A', target: 'B', mode: 'SYNC' },
        { id: 'E2', source: 'A', target: 'Z', mode: 'SYNC' },
        { id: 'E3', source: 'A', target: 'B', mode: 'ASYNC' },
        { id: 'E4', source: 'B', target: 'A', mode: 'ASYNC', localTransaction: true },
      ],
      stores: [{ id: 'S', name: 'S', members: ['A', 'Q'], policy: 'SPLITTABLE' }],
      keepApart: [{ left: 'A', right: 'A' }],
      labels: { A: ['x', 'x'], Z: ['y'] },
    });
    expect(problem.components.map((c) => c.id)).toEqual(['A', 'B']);
    expect(problem.edges.map((e) => [e.id, e.localTransaction])).toEqual([['E1', false], ['E4', false]]);
    expect(problem.stores[0]!.members).toEqual(['A']);
    expect(problem.keepApart).toEqual([]);
    expect(problem.labels).toEqual({ A: ['x'] });
    expect(findings).toHaveLength(7);
    expect(findings.every((f) => f.ruleId === RULES.PROBLEM_REFERENCE)).toBe(true);
  });
});

describe('timing', () => {
  it('enumerates B11 (678 570 partitions) exactly, well under the interactive limit', () => {
    const problem = chain(11, [2]);
    const started = performance.now();
    const a = analyze(problem, DEFAULT_PREFERENCES, 'SYNC_FIRST');
    const ms = performance.now() - started;
    expect(a.enumerated).toBe(678_570);
    expect(a.search.backend).toBe('EXHAUSTIVE_BLOCKS');
    expect(ms).toBeLessThan(5_000);
    console.log(`B11 exact over blocks: ${ms.toFixed(0)} ms (Studio enumeration 5.246 s)`);
  });
});

describe('spread and mix compare characteristics, not labels (ADR 0019; Studio compares whole labels)', () => {
  const edge = (id: string, source: string, target: string, mode: 'SYNC' | 'ASYNC' | 'UNKNOWN') => ({ id, source, target, mode, weight: 1, localTransaction: false, basis: '' });
  /** Three needs on Security and one on Reliability: two characteristics. */
  const problem: QuantumProblem = {
    components: ['A', 'B', 'C'].map((id) => ({ id, name: id })), edges: [], stores: [], keepApart: [],
    labels: { A: ['Security · CH1', 'Security · CH2'], B: ['Security · CH3'], C: ['Reliability · CH4'] },
  };
  const vector = (groups: string[][]) => vectorOf(costDrivers(problem, groups));

  it('two needs of one characteristic are no mix, and one characteristic on two quanta is spread once', () => {
    expect(vector([['A'], ['B'], ['C']])).toEqual([0, 0, 0, 1, 0]); // was: spread 0, mix 1
    expect(vector([['A', 'B'], ['C']])).toEqual([0, 0, 0, 0, 0]); // was: mix 2
    expect(vector([['A', 'B', 'C']])).toEqual([0, 0, 0, 0, 1]); // was: mix 3
    // The drivers still name the needs behind it.
    expect(costDrivers(problem, [['A'], ['B', 'C']])).toEqual([
      { axis: 3, subject: 'Security · CH1, Security · CH2, Security · CH3', components: ['A', 'B'], quanta: [1, 2], units: 1 },
      { axis: 4, subject: 'Reliability · CH4, Security · CH3', components: ['B', 'C'], quanta: [2], units: 1 },
    ]);
  });

  it('the leader joins components that carry one characteristic through different needs', () => {
    // As cmp-opus55-biking2-r2, where two needs of Security counted as a mix and made a third quantum.
    const result = optimalOptions(problem, analyze(problem), DEFAULT_PREFERENCES, 'SYNC_FIRST');
    expect(result.top[0]!.groups).toEqual([['A', 'B'], ['C']]);
    expect(result.top[0]!.score).toBe(0);
  });

  it('the incremental vector of the engine is the one of the whole partition, on every partition of random problems', () => {
    let seed = 20_261_228;
    const upTo = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const traits = ['Security', 'Reliability', 'Flexibility'];
    let several = 0;
    for (let round = 0; round < 40; round++) {
      const components = Array.from({ length: 3 + upTo(3) }, (_, i) => ({ id: `C${i}`, name: `N${i}` }));
      const any = () => components[upTo(components.length)]!.id;
      const labels = Object.fromEntries(components.map((c) => [c.id, traits.flatMap((t) => Array.from({ length: upTo(3) }, (_, i) => `${t} · CH${i}`))]));
      const edges = Array.from({ length: upTo(4) }, (_, i) => edge(`E${i}`, any(), any(), (['SYNC', 'ASYNC', 'UNKNOWN'] as const)[upTo(3)]!)).filter((e) => e.source !== e.target);
      const p: QuantumProblem = { components, edges, stores: [{ id: 'S', name: 'S', members: [...new Set([any(), any()])], policy: 'SPLITTABLE', weight: 1, basis: '' }], keepApart: [], labels };
      const ids = components.map((c) => c.id);
      const engine = new Engine(p, ids.map((id) => [id]), []);
      for (const c of analyze(p).feasible) {
        expect(engine.evaluate(ids.map((id) => c.groups.findIndex((g) => g.includes(id)))), JSON.stringify([p, c.groups])).toEqual(c.vector);
      }
      several += Number(Object.values(labels).some((l) => l.length > new Set(l.map((x) => x.split(' · ')[0])).size));
    }
    expect(several).toBeGreaterThan(20);
  });
});

// ---------------------------------------------------------------- the two LLM calls (step.ts), fake callStructured

/** A → B SYNC, B → C ASYNC, C → D UNKNOWN; store S1 on A and B is KEEP_SHARED. */
const LLM_PROBLEM: QuantumProblem = {
  components: [{ id: 'A', name: 'Orders' }, { id: 'B', name: 'Billing' }, { id: 'C', name: 'Reports' }, { id: 'D', name: 'Audit' }],
  edges: [
    { id: 'E1', source: 'A', target: 'B', mode: 'SYNC', weight: 1, localTransaction: false, basis: 'R1 needs the price before confirming.' },
    { id: 'E2', source: 'B', target: 'C', mode: 'ASYNC', weight: 1, localTransaction: false, basis: '' },
    { id: 'E3', source: 'C', target: 'D', mode: 'UNKNOWN', weight: 1, localTransaction: false, basis: '' },
  ],
  stores: [{ id: 'S1', name: 'Order data', members: ['A', 'B'], policy: 'KEEP_SHARED', weight: 1, basis: 'One transaction.' }],
  keepApart: [],
  labels: { A: ['Security · CH1'], B: ['Security · CH1'], C: ['Performance efficiency · CH2'] },
};
const llmContext = (problem: QuantumProblem = LLM_PROBLEM): QuantumContext => ({
  problem,
  requirements: [
    { id: 'R1', kind: 'FR', text: 'Đơn hàng được xác nhận sau khi tính giá.', componentIds: ['A', 'B'] },
    { id: 'R2', kind: 'NFR', text: 'Báo cáo chạy trong 5 giây.', componentIds: ['C'] },
  ],
  preferences: DEFAULT_PREFERENCES,
  ranking: 'SYNC_FIRST',
  previousRound: null,
});
const LLM_USAGE = { promptTokens: 100, completionTokens: 40, totalTokens: 140, reasoningTokens: 25, cachedTokens: null };
const assign = (groups: string[][]) => groups.flatMap((g, i) => g.map((componentId) => ({ componentId, quantum: `Q${i + 1}` })));
const candidate = (groups: string[][], extra: Record<string, unknown> = {}) =>
  ({ title: 'T', rationale: 'Vì E1 là SYNC.', tradeoff: 'Ít cắt SYNC.', assignments: assign(groups), evidenceIds: ['E1'], ...extra });

type Answer = Record<string, unknown> | 'fail';
/** Fake callStructured answering the calls in order; 'fail' is a timeout. */
function fakeLlm(answers: Answer[]) {
  const calls: StructuredCall[] = [];
  /** The call budget each call was given, in order. */
  const budgets: unknown[] = [];
  const callStructured = async (call: StructuredCall, deps?: Partial<StructuredDeps>): Promise<StructuredResult> => {
    calls.push(call);
    budgets.push(deps?.budget);
    const answer = answers[calls.length - 1] ?? { candidates: [] };
    if (answer === 'fail') {
      return { ok: false, findings: [{ ruleId: 'LLM-TIMEOUT', severity: 'blocking', path: '', message: 'Timed out.' }], usage: LLM_USAGE, latencyMs: 5, attempts: 2, cached: false };
    }
    return { ok: true, data: answer, findings: [], usage: LLM_USAGE, latencyMs: 5, attempts: 1, cached: false };
  };
  return { calls, budgets, deps: { callStructured } };
}

let llmDir: string;
beforeEach(() => {
  llmDir = mkdtempSync(join(tmpdir(), 'quantum-llm-'));
});
const readLlm = (path: string) => JSON.parse(readFileSync(join(llmDir, path), 'utf8'));
const llmByRule = (findings: Finding[], ruleId: string) => findings.filter((f) => f.ruleId === ruleId);

describe('LLM schemas', () => {
  const ids = evidenceIds(llmContext());
  const FORBIDDEN = ['minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
    'pattern', 'format', 'const', 'oneOf', 'anyOf', 'allOf', 'not', '$ref', '$defs', 'default'];
  /** Every keyword used anywhere in a JSON schema (property names excluded). */
  function keywords(node: unknown, out = new Set<string>()): Set<string> {
    if (Array.isArray(node)) node.forEach((n) => keywords(n, out));
    else if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        out.add(key);
        if (key === 'properties') Object.values(value as object).forEach((v) => keywords(v, out));
        else if (key !== 'enum' && key !== 'required') keywords(value, out);
      }
    }
    return out;
  }
  const schemas = {
    partition: buildPartitionSchema(['S1', 'S2', 'S3'], quantumLabels(3), ids),
    count: buildCountSchema(4, ids),
    surfaces: buildSurfacesSchema(['A', 'B', 'C', 'D'], ['S1'], ['Customer'], ids),
  };

  it.each(Object.entries(schemas))('%s: inside the provider subset, no bound, no union, no nested array', (_name, schema) => {
    const provider = toProviderSchema(schema);
    const raw = z.toJSONSchema(schema) as Record<string, unknown>;
    expect(provider.type).toBe('object');
    for (const keyword of keywords(raw)) expect(FORBIDDEN, keyword).not.toContain(keyword);
    const nested = (node: any): boolean => node?.type === 'array' && (node.items?.type === 'array' || nested(node.items))
      || Object.values(node?.properties ?? {}).some(nested) || (node?.type === 'array' && nested(node.items));
    expect(nested(provider)).toBe(false);
  });

  it('offers SYNC cluster ids, Q1..Qn and the evidence ids (components, edges, stores, requirements) as enums', () => {
    const item = (toProviderSchema(schemas.partition) as any).properties.candidates.items;
    expect(item.properties.assignments.items.properties.clusterId.enum).toEqual(['S1', 'S2', 'S3']);
    expect(item.properties.assignments.items.properties.quantum.enum).toEqual(['Q1', 'Q2', 'Q3']);
    expect(item.properties.evidenceIds.items.enum).toEqual(['A', 'B', 'C', 'D', 'E1', 'E2', 'E3', 'S1', 'R1', 'R2']);
  });

  it('offers the count as a string enum "1".."n" and the 9 Chapter 4 rule ids', () => {
    const item = (toProviderSchema(schemas.count) as any).properties.proposals.items;
    expect(item.properties.quantumCount).toEqual({ type: 'string', enum: ['1', '2', '3', '4'] });
    expect(item.properties.criteria.items.properties.ruleId.enum).toEqual(SLIDE_RULES.map((r) => r.id));
  });

  it('repeats no evidence id when a store and a requirement share an id', () => {
    const ctx = { ...llmContext(), requirements: [{ id: 'S1', kind: 'FR' as const, text: 't', componentIds: [] }] };
    expect(evidenceIds(ctx)).toEqual(['A', 'B', 'C', 'D', 'E1', 'E2', 'E3', 'S1']);
    expect(() => toProviderSchema(buildCountSchema(4, evidenceIds(ctx)))).not.toThrow();
  });
});

describe('normalizePartitionCandidate', () => {
  const known = { componentIds: ['A', 'B', 'C', 'D'], evidenceIds: evidenceIds(llmContext()) };

  it('rebuilds the groups from the assignments, by quantum number, members in assignment order', () => {
    const p = normalizePartitionCandidate({ title: ' T ', rationale: '', tradeoff: 'x', evidenceIds: 'e1', assignments: [
      { componentId: 'C', quantum: 'Q2' }, { componentId: 'a', quantum: 'q1' }, { componentId: 'B', quantum: 'Quantum 1' }, { componentId: 'D', quantum: '3' },
      { componentId: 'A', quantum: 'Q1' },
    ] }, known);
    expect(p).toEqual({ groups: [['A', 'B'], ['C'], ['D']], title: 'T', rationale: null, tradeoff: 'x', evidenceIds: ['E1'], droppedEvidence: [], issues: [] });
  });

  it('keeps an unknown or repeated component for the shape check, and reports an unreadable quantum', () => {
    const p = normalizePartitionCandidate({ assignments: [
      { componentId: 'A', quantum: 'Q1' }, { componentId: 'A', quantum: 'Q2' }, { componentId: 'X', quantum: 'Q2' }, { componentId: 'C', quantum: 'first' },
      { componentId: 'D', quantum: 'Q9' }, { quantum: 'Q1' },
    ], evidenceIds: ['E1', 'R9'] }, known);
    expect(p.groups).toEqual([['A'], ['A', 'X'], ['D']]);
    expect(p.issues).toEqual(['Assignment of C names no quantum ("first").', 'Assignment 6 names no component.']);
    expect(p.droppedEvidence).toEqual(['R9']);
    expect(partitionIssues(LLM_PROBLEM, p.groups)).toEqual(['Missing components: B, C', 'Unknown components: X', 'Components in more than one quantum: A']);
  });

  it('expands each SYNC cluster to its components; an unknown cluster is an issue', () => {
    const clusters = { S1: ['A', 'B'], S2: ['C'], S3: ['D'] };
    const p = normalizePartitionCandidate({ assignments: [
      { clusterId: 's1', quantum: 'Q1' }, { clusterId: 'S2', quantum: 'Q2' }, { clusterId: 'S3', quantum: 'Q2' }, { clusterId: 'S9', quantum: 'Q1' },
    ] }, { ...known, clusters });
    expect(p.groups).toEqual([['A', 'B'], ['C', 'D']]);
    expect(p.issues).toEqual(['Assignment 4 names an unknown SYNC cluster "S9".']);
  });

  it('reads nested groups from a model that ignores the schema; anything else is an issue', () => {
    expect(normalizePartitionCandidate({ groups: [['A', 'b'], ['C', 'D']] }, known).groups).toEqual([['A', 'B'], ['C', 'D']]);
    expect(normalizePartitionCandidate('A,B', known).issues).toEqual(['The candidate is not an object.']);
    expect(normalizePartitionCandidate({ title: 'x' }, known).issues).toEqual(['The candidate has no assignments.']);
  });

  it('reads quantum labels', () => {
    expect(['Q1', ' q12 ', 'Quantum-3', 'quantum 4', '5', 2].map(quantumNumber)).toEqual([1, 12, 3, 4, 5, 2]);
    expect(['Q0', 'Q1.5', 'QA', '', null, 0, 1.5].map(quantumNumber)).toEqual([null, null, null, null, null, null, null]);
  });
});

describe('normalizeCountAnswer', () => {
  const known = { evidenceIds: ['A', 'B', 'E1', 'R1'] };
  it('turns count strings into numbers and leaves odd ones for the validator to drop', () => {
    const counts = ['2', ' 3 ', 'k=2', '2 quanta', 'two', '2.5', '1-2', '', 4, null].map((quantumCount) =>
      (normalizeCountAnswer({ proposals: [{ quantumCount, criteria: [], rationale: '' }] }, known).proposals[0] as any).quantumCount);
    expect(counts).toEqual([2, 3, 2, 2, 'two', '2.5', '1-2', '', 4, null]);
  });

  it('reads snake_case keys, folds rule ids and evidence spelling, defaults missing lists and texts', () => {
    expect(normalizeCountAnswer({ proposals: [
      { quantum_count: '1', criteria: [{ rule_id: ' s69_definition ', assessment: ' One cluster. ', evidence_ids: 'e1' }], rationale: ' Simple. ' },
      { quantumCount: '2' }, 'junk',
    ] }, known)).toEqual({ proposals: [
      { quantumCount: 1, criteria: [{ ruleId: 'S69-DEFINITION', assessment: 'One cluster.', evidenceIds: ['E1'] }], rationale: 'Simple.' },
      { quantumCount: 2, criteria: [], rationale: '' }, 'junk',
    ] });
    expect(normalizeCountAnswer({ other: [] }, known)).toEqual({ proposals: [] });
  });
});

describe('prompts', () => {
  it('both calls list the dependencies with the same E<n> ids, the stores and the requirements, and end with the output language', () => {
    const partition = buildPartitionMessages(llmContext(), FOCI[0], [[['A', 'B'], ['C', 'D']]])[1]!.content;
    const count = buildCountMessages({ ...llmContext(), leaderCount: 2 })[1]!.content;
    for (const user of [partition, count]) {
      expect(user).toContain('[E1] Orders (A) depends on Billing (B): SYNC');
      expect(user).toContain('[E3] Reports (C) depends on Audit (D): UNKNOWN');
      expect(user).toContain('[S1] Order data: used by Orders (A), Billing (B); KEEP_SHARED');
      expect(user).toContain('[R2] (NFR) Báo cáo chạy trong 5 giây.');
      expect(user.match(/^## .*/gm)!.at(-1)).toBe('## Output language');
      expect(user).toContain('"Đơn hàng được xác nhận sau khi tính giá."');
    }
    expect(partition).toContain('## Partitions to avoid\n1. {A, B} {C, D}');
    expect(partition).toContain('- KEEP_SHARED: Orders (A), Billing (B) · One transaction.');
    expect(partition).toContain(`## Exploration focus\n${FOCI[0]}`);
    expect(count).toContain('[S75-ASYNC-SPLIT] (slide 75)');
    expect(count).toContain('- Most quanta without cutting a SYNC dependency: 3');
    expect(count).toContain('- Most quanta if UNKNOWN dependencies are SYNC: 2');
    expect(count).toContain('characteristics: Security\n');
    expect(count).not.toContain('Previous round');
  });

  it('shows the previous round when there is one', () => {
    const ctx = { ...llmContext(), previousRound: { round: 1, feedback: 'Tách Reports.', leaderGroups: [['A', 'B', 'C', 'D']] } };
    const user = buildPartitionMessages(ctx, FOCI[1], [])[1]!.content;
    expect(user).toContain('## Previous round (1)\nReviewer feedback: Tách Reports.\nLeading partition of that round: Q1 = Orders (A), Billing (B), Reports (C), Audit (D)');
    expect(user).toContain('## Partitions to avoid\n(none)');
  });

  it('gives the partition call the SYNC clusters, their characteristic sets and an acceptable baseline', () => {
    const [system, user] = buildPartitionMessages(llmContext(), FOCI[0], []).map((m) => m.content);
    expect(user).toContain('  S1 = Orders (A), Billing (B): {Security}\n  S2 = Reports (C): {Performance efficiency}\n  S3 = Audit (D): no characteristic');
    expect(user).toContain('- Acceptable baseline computed by code (one quantum per characteristic set): Q1 = Orders (A), Billing (B); Q2 = Reports (C), Audit (D)');
    expect(system).toContain('assign every SYNC cluster (S1, S2, …');
    expect(system).toContain('The application REJECTS a quantum that joins SYNC clusters with different characteristic sets');
  });
});

describe('the call budget of an action', () => {
  it('is its own, and its calls share it: a server that stays up never uses LLM_MAX_CALLS up', async () => {
    const fake = fakeLlm([]);
    for (let round = 0; round < 2; round++) await proposePartitions(llmContext(), { artefactDir: llmDir }, fake.deps);
    await proposeCounts({ ...llmContext(), leaderCount: 1 }, { artefactDir: llmDir }, fake.deps);
    const n = PARTITION_FOCI.length;
    expect(fake.budgets).toHaveLength(2 * n + 1);
    expect(fake.budgets[0]).toEqual({ used: 0 });
    expect([0, n, 2 * n].map((first) => fake.budgets.lastIndexOf(fake.budgets[first]) - first + 1)).toEqual([n, n, 1]);
  });
});

describe('proposePartitions', () => {
  it('one call per focus for the first 3 foci, each told to avoid the partitions kept so far', async () => {
    const fake = fakeLlm([{ candidates: [candidate([['A', 'B'], ['C', 'D']])] }, { candidates: [candidate([['A', 'B'], ['C'], ['D']])] }, { candidates: [] }]);
    const { proposals, findings, usage } = await proposePartitions(llmContext(), { artefactDir: llmDir, sample: 2 }, fake.deps);
    expect(fake.calls.map((c) => c.name)).toEqual(['partitions-focus-1', 'partitions-focus-2', 'partitions-focus-3']);
    expect(fake.calls.map((c) => c.messages[1]!.content.includes(FOCI[fake.calls.indexOf(c)]!))).toEqual([true, true, true]);
    expect(fake.calls[0]!.messages[1]!.content).toContain('## Partitions to avoid\n(none)');
    expect(fake.calls[2]!.messages[1]!.content).toContain('## Partitions to avoid\n1. {A, B} {C, D}\n2. {A, B} {C} {D}');
    expect(fake.calls.every((c) => c.sample === 2 && c.step === '11-quantum')).toBe(true);
    expect(proposals).toEqual([
      { id: 'LLM-01', groups: [['A', 'B'], ['C', 'D']], title: 'T', rationale: 'Vì E1 là SYNC.', tradeoff: 'Ít cắt SYNC.', evidenceIds: ['E1'] },
      { id: 'LLM-02', groups: [['A', 'B'], ['C'], ['D']], title: 'T', rationale: 'Vì E1 là SYNC.', tradeoff: 'Ít cắt SYNC.', evidenceIds: ['E1'] },
    ]);
    expect(findings).toEqual([]);
    expect(usage.map((u) => [u.name, u.ok, u.usage.totalTokens])).toEqual([['partitions-focus-1', true, 140], ['partitions-focus-2', true, 140], ['partitions-focus-3', true, 140]]);
  });

  it('keeps the first proposal when the second call fails, and still makes the third call', async () => {
    const fake = fakeLlm([{ candidates: [candidate([['A', 'B'], ['C', 'D']])] }, 'fail', { candidates: [candidate([['A', 'B', 'C', 'D']])] }]);
    const { proposals, findings } = await proposePartitions(llmContext(), { artefactDir: llmDir }, fake.deps);
    expect(proposals.map((p) => [p.id, p.groups])).toEqual([['LLM-01', [['A', 'B'], ['C', 'D']]], ['LLM-02', [['A', 'B', 'C', 'D']]]]);
    expect(findings).toEqual([
      { ruleId: 'LLM-TIMEOUT', severity: 'blocking', path: '', message: 'Timed out.' },
      {
        ruleId: RULES.PARTITION_UNACCEPTABLE, severity: 'warning', path: '/partitions/focus-3/candidates/0', recordId: 'LLM-02',
        message: 'LLM partition LLM-02 is kept but unacceptable: AVOIDABLE_MIX {Security} + {Performance efficiency}.',
      },
    ]);
    expect(readLlm('partitions/focus-2/output.json')).toEqual({ focus: FOCI[1], proposals: [] });
  });

  it('drops a candidate that breaks a hard constraint, misses or repeats a component, or repeats an earlier proposal', async () => {
    const fake = fakeLlm([
      { candidates: [candidate([['A'], ['B', 'C', 'D']]), candidate([['A', 'B', 'C']]), candidate([['A', 'B'], ['C', 'D']])] },
      { candidates: [candidate([['B', 'A'], ['D', 'C']]), candidate([['A', 'B'], ['C', 'D', 'A']])] },
      { candidates: [candidate([['A', 'B', 'C', 'D']], { evidenceIds: ['E1', 'E9'] })] },
    ]);
    const { proposals, findings } = await proposePartitions(llmContext(), { artefactDir: llmDir }, fake.deps);
    expect(proposals.map((p) => p.id)).toEqual(['LLM-03', 'LLM-06']);
    expect(llmByRule(findings, RULES.PARTITION_DROPPED).map((f) => [f.recordId, f.path, f.message])).toEqual([
      ['LLM-01', '/partitions/focus-1/candidates/0', 'LLM partition LLM-01 is not kept: Breaks hard constraint KEEP_SHARED: A, B · One transaction.'],
      ['LLM-02', '/partitions/focus-1/candidates/1', 'LLM partition LLM-02 is not kept: Missing components: D'],
      ['LLM-04', '/partitions/focus-2/candidates/0', 'LLM partition LLM-04 is not kept: Repeats the partition of an earlier proposal.'],
      ['LLM-05', '/partitions/focus-2/candidates/1', 'LLM partition LLM-05 is not kept: Components in more than one quantum: A'],
    ]);
    // The structured-output enum normally prevents it; normalize still drops the unknown id with a finding.
    expect(llmByRule(findings, RULES.PARTITION_EVIDENCE_DROPPED).map((f) => f.recordId)).toEqual(['LLM-06']);
    expect(proposals[1]!.evidenceIds).toEqual(['E1']);
    // combine() finds nothing more to drop.
    const combined = combine(LLM_PROBLEM, DEFAULT_PREFERENCES, 'SYNC_FIRST', analyze(LLM_PROBLEM), proposals);
    expect(combined.summary.llmValid).toBe(2);
    expect(llmByRule(combined.analysis.findings, RULES.PARTITION_DROPPED)).toEqual([]);
  });

  it('a component that is not in the input is a dropped proposal', async () => {
    const fake = fakeLlm([{ candidates: [{ ...candidate([]), assignments: [...assign([['A', 'B'], ['C', 'D']]), { componentId: 'Z', quantum: 'Q3' }] }] }]);
    const { proposals, findings } = await proposePartitions(llmContext(), { artefactDir: llmDir }, fake.deps);
    expect(proposals).toEqual([]);
    expect(llmByRule(findings, RULES.PARTITION_DROPPED)[0]!.message).toBe('LLM partition LLM-01 is not kept: Unknown components: Z');
  });

  it('reads SYNC cluster assignments: clusters move whole, an acceptable one raises nothing', async () => {
    const byCluster = { ...candidate([]), assignments: [{ clusterId: 'S1', quantum: 'Q1' }, { clusterId: 'S2', quantum: 'Q2' }, { clusterId: 'S3', quantum: 'Q2' }] };
    const fake = fakeLlm([{ candidates: [byCluster] }, { candidates: [] }, { candidates: [] }]);
    const { proposals, findings } = await proposePartitions(llmContext(), { artefactDir: llmDir }, fake.deps);
    expect(proposals.map((p) => p.groups)).toEqual([[['A', 'B'], ['C', 'D']]]);
    expect(findings.filter((f) => f.severity !== 'info')).toEqual([]);
  });

  it('an answer without a candidates list loses only that call', async () => {
    const fake = fakeLlm([{ other: 1 }, { candidates: [candidate([['A', 'B', 'C', 'D']])] }]);
    const { proposals, findings } = await proposePartitions(llmContext(), { artefactDir: llmDir }, fake.deps);
    expect(proposals.map((p) => p.id)).toEqual(['LLM-01']);
    expect(findings.map((f) => [f.ruleId, f.path])).toEqual([
      [RULES.PARTITION_DROPPED, '/partitions/focus-1/candidates'], [RULES.PARTITION_UNACCEPTABLE, '/partitions/focus-2/candidates/0'],
    ]);
  });

  it('makes no call for one component or an infeasible problem, and stops when every partition of 2 components is proposed', async () => {
    const one = fakeLlm([]);
    const single = await proposePartitions(llmContext({ ...LLM_PROBLEM, components: [{ id: 'A', name: 'Orders' }], edges: [], stores: [], labels: {} }), { artefactDir: llmDir }, one.deps);
    expect(one.calls).toEqual([]);
    expect(single.findings.map((f) => [f.ruleId, f.severity])).toEqual([[RULES.LLM_SKIPPED, 'info']]);

    const infeasible = fakeLlm([]);
    const conflict = await proposePartitions(llmContext({ ...LLM_PROBLEM, keepApart: [{ left: 'A', right: 'B', basis: 'x' }] }), { artefactDir: llmDir }, infeasible.deps);
    expect(infeasible.calls).toEqual([]);
    expect(conflict.findings.map((f) => f.ruleId)).toEqual([RULES.LLM_SKIPPED]);

    const pair: QuantumProblem = { components: [{ id: 'A', name: 'Orders' }, { id: 'B', name: 'Billing' }], edges: [], stores: [], keepApart: [], labels: {} };
    const two = fakeLlm([{ candidates: [candidate([['A', 'B']], { evidenceIds: ['A'] })] }, { candidates: [candidate([['A'], ['B']], { evidenceIds: ['A'] })] }]);
    const both = await proposePartitions(llmContext(pair), { artefactDir: llmDir }, two.deps);
    expect(two.calls).toHaveLength(2);
    expect(both.proposals).toHaveLength(2);
    expect(both.findings.map((f) => [f.ruleId, f.path])).toEqual([[RULES.LLM_SKIPPED, '/partitions/focus-3']]);

    const oneCluster = fakeLlm([]);
    const allSync = await proposePartitions(llmContext({ ...pair, edges: [{ id: 'E1', source: 'A', target: 'B', mode: 'SYNC', weight: 1, localTransaction: false, basis: '' }] }), { artefactDir: llmDir }, oneCluster.deps);
    expect(oneCluster.calls).toEqual([]);
    expect(allSync.findings[0]!.message).toMatch(/one SYNC cluster/);

    const torn = fakeLlm([]);
    const tornResult = await proposePartitions(llmContext({ ...LLM_PROBLEM, stores: [], keepApart: [{ left: 'A', right: 'B', basis: 'x' }] }), { artefactDir: llmDir }, torn.deps);
    expect(torn.calls).toEqual([]);
    expect(tornResult.findings[0]!.message).toMatch(/KEEP_APART A–B lies inside one SYNC cluster/);
  });

  it('writes input, per-call normalized/output/findings and the summary under partitions/', async () => {
    const fake = fakeLlm([{ candidates: [candidate([['A', 'B'], ['C', 'D']])] }, 'fail', { candidates: [candidate([['A']])] }]);
    await proposePartitions(llmContext(), { artefactDir: llmDir }, fake.deps);
    expect(fake.calls.map((c) => c.artefactDir)).toEqual(['focus-1', 'focus-2', 'focus-3'].map((n) => join(llmDir, 'partitions', n)));
    expect(readLlm('partitions/input.json').problem.components).toHaveLength(4);
    for (const n of [1, 2, 3]) for (const f of ['normalized.json', 'output.json', 'findings.json']) expect(existsSync(join(llmDir, `partitions/focus-${n}/${f}`)), `focus-${n}/${f}`).toBe(true);
    expect(readLlm('partitions/focus-1/normalized.json').candidates[0]).toMatchObject({ id: 'LLM-01', groups: [['A', 'B'], ['C', 'D']], issues: [] });
    expect(readLlm('partitions/focus-3/findings.json').map((f: Finding) => f.ruleId)).toEqual([RULES.PARTITION_DROPPED]);
    expect(readLlm('partitions/output.json')).toMatchObject({ calls: 3, proposals: [{ id: 'LLM-01' }] });
    expect(readLlm('partitions/findings.json').map((f: Finding) => f.ruleId)).toEqual(['LLM-TIMEOUT', RULES.PARTITION_DROPPED]);
  });
});

describe('proposeCounts', () => {
  const ctx = { ...llmContext(), leaderCount: 2 };
  const criterion = (ruleId: string, evidenceIds: string[] = ['E1']) => ({ ruleId, assessment: 'Một câu.', evidenceIds });

  it('one call; string counts become numbers and go through the validator and the guard', async () => {
    const fake = fakeLlm([{ proposals: [
      { quantumCount: '2', criteria: [criterion('S69-DEFINITION'), criterion('S75-ASYNC-SPLIT', ['E2'])], rationale: 'Tách ở E2.' },
      { quantumCount: '3', criteria: [criterion('S69-DIFFERING', ['C', 'D'])], rationale: 'Cắt cả E3.' },
      { quantumCount: '1', criteria: [criterion('S19-KEEP-SIMPLE', [])], rationale: 'Đơn giản.' },
    ] }]);
    const { record, findings, usage } = await proposeCounts(ctx, { artefactDir: llmDir, reasoningEffort: 'low', useCache: false }, fake.deps);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({ step: '11-quantum', name: 'count', artefactDir: join(llmDir, 'count'), reasoningEffort: 'low', useCache: false });
    expect(record!.proposals.map((p) => [p.llmCount, p.guardedCount])).toEqual([[2, 2], [3, 2], [1, 1]]);
    expect(record!.signals.maxQuantaIfUnknownEdgesAreSync).toBe(2);
    expect(llmByRule(findings, RULES.COUNT_GUARDED).map((f) => f.path)).toEqual(['/proposals/1']);
    expect(usage).toEqual([{ name: 'count', ok: true, usage: LLM_USAGE, latencyMs: 5, attempts: 1, cached: false }]);
    expect(readLlm('count/normalized.json').proposals[0].quantumCount).toBe(2);
    expect(readLlm('count/output.json').proposals).toHaveLength(3);
    expect(readLlm('count/findings.json')).toEqual(findings);
    expect(readLlm('count/input.json').leaderCount).toBe(2);
  });

  it('drops odd counts and bad criteria record by record', async () => {
    const fake = fakeLlm([{ proposals: [
      { quantumCount: 'two', criteria: [criterion('S69-DEFINITION')], rationale: 'r' },
      { quantumCount: '9', criteria: [criterion('S69-DEFINITION')], rationale: 'r' },
      { quantumCount: '2', criteria: [criterion('S99-MADE-UP'), criterion('S73-SHARED-DB', ['S1', 'Z9'])], rationale: 'r' },
    ] }]);
    const { record, findings } = await proposeCounts(ctx, { artefactDir: llmDir }, fake.deps);
    expect(record!.proposals.map((p) => [p.llmCount, p.criteria.map((c) => [c.ruleId, c.evidenceIds])])).toEqual([[2, [['S73-SHARED-DB', ['S1']]]]]);
    // k=2 covers the 2 characteristic sets (Security, Performance efficiency; Audit has none and adds no set); the one raise
    // is that the answer has no characteristic analysis.
    expect(findings.map((f) => f.ruleId)).toEqual([RULES.COUNT_PROPOSAL_DROPPED, RULES.COUNT_PROPOSAL_DROPPED, RULES.COUNT_CRITERION_DROPPED, RULES.COUNT_EVIDENCE_DROPPED, RULES.COUNT_RAISED]);
  });

  it('a failed call gives a null record and the call findings, without throwing', async () => {
    const fake = fakeLlm(['fail']);
    const { record, findings, usage } = await proposeCounts(ctx, { artefactDir: llmDir }, fake.deps);
    expect(record).toBeNull();
    expect(findings).toEqual([{ ruleId: 'LLM-TIMEOUT', severity: 'blocking', path: '', message: 'Timed out.' }]);
    expect(usage.map((u) => u.ok)).toEqual([false]);
    expect(readLlm('count/output.json')).toBeNull();
  });

  it('makes no call for one component: the record has the signals and no proposal', async () => {
    const fake = fakeLlm([]);
    const single = { ...ctx, problem: { ...LLM_PROBLEM, components: [{ id: 'A', name: 'Orders' }], edges: [], stores: [], labels: {} } };
    const { record, findings } = await proposeCounts(single, { artefactDir: llmDir }, fake.deps);
    expect(fake.calls).toEqual([]);
    expect(record).toMatchObject({ proposals: [], signals: { maxQuantaWithoutCuttingSync: 1 } });
    expect(findings.map((f) => f.ruleId)).toEqual([RULES.LLM_SKIPPED]);
  });
});

describe('proposeSurfaces', () => {
  const ctx = { ...llmContext(), actors: ['Customer', 'Accountant'], purposes: { A: 'Takes orders.', C: 'Builds reports.' } };
  const ui = (over: Record<string, unknown> = {}) => ({
    kind: 'web', name: 'Shop web app', basis: 'explicit', actors: ['Customer'], purpose: 'Order online.',
    manages: ['place orders', 'see invoices'], calls: [{ componentId: 'A', mode: 'SYNC' }], evidenceIds: ['R1'], ...over,
  });
  const store = (over: Record<string, unknown> = {}) => ({
    storeId: 'S1', manages: 'Orders and their prices.', entities: ['Order', 'Price'], ownerComponentId: 'A', writerIds: ['A'], readerIds: ['B'], evidenceIds: ['R1'], ...over,
  });

  it('one call; interfaces get ids and the characteristics, SYNC calls and separability of what they call', async () => {
    const fake = fakeLlm([{
      interfaces: [ui(), ui({ kind: 'Mobile App', name: 'Accounting app', basis: 'inferred', actors: ['Accountant'], calls: [{ componentId: 'C', mode: 'ASYNC' }], evidenceIds: [] })],
      stores: [store()],
    }]);
    const { record, findings, usage } = await proposeSurfaces(ctx, { artefactDir: llmDir }, fake.deps);
    expect(fake.calls[0]).toMatchObject({ step: '11-quantum', name: 'surfaces', artefactDir: join(llmDir, 'surfaces') });
    expect(record!.interfaces.map((i) => [i.id, i.kind, i.basis, i.characteristics, i.syncCalls, i.separable])).toEqual([
      ['UI-1', 'web', 'explicit', ['Security · CH1'], 1, false],
      ['UI-2', 'mobile', 'inferred', ['Performance efficiency · CH2'], 0, true],
    ]);
    expect(record!.stores).toEqual([{ ...store(), name: 'Order data', issues: [] }]);
    expect(record!.undescribedStores).toEqual([]);
    expect(findings).toEqual([]);
    expect(usage.map((u) => u.name)).toEqual(['surfaces']);
    expect(readLlm('surfaces/output.json').interfaces).toHaveLength(2);
    const user = fake.calls[0]!.messages[1]!.content as string;
    expect(user).toContain('## Actors\n- Customer\n- Accountant');
    expect(user).toContain('[A] Orders: Takes orders.');
  });

  it('drops bad records and references with findings, and downgrades an unsupported explicit interface', async () => {
    const fake = fakeLlm([{
      interfaces: [
        ui({ actors: ['Customer', 'Robot'], calls: [{ componentId: 'Z', mode: 'SYNC' }, { componentId: 'B', mode: 'later' }] }),
        ui({ name: ' shop WEB app ' }),
        ui({ name: 'Admin console', kind: 'backoffice', actors: [], evidenceIds: ['A'] }),
        { kind: 'web' },
      ],
      stores: [store({ ownerComponentId: 'C', readerIds: ['D'] }), store(), store({ storeId: 'S9' })],
    }]);
    const { record, findings } = await proposeSurfaces(ctx, { artefactDir: llmDir }, fake.deps);
    expect(record!.interfaces.map((i) => [i.id, i.kind, i.basis, i.actors, i.calls])).toEqual([
      ['UI-1', 'web', 'explicit', ['Customer'], [{ componentId: 'B', mode: 'UNKNOWN' }]],
      ['UI-2', 'admin', 'inferred', [], [{ componentId: 'A', mode: 'SYNC' }]],
    ]);
    expect(record!.stores[0]!.issues).toEqual(['Owner C does not use this store in the model.', 'D do not use this store in the model.']);
    expect(findings.map((f) => [f.ruleId, f.path])).toEqual([
      [RULES.SURFACE_REFERENCE_DROPPED, '/surfaces/interfaces/0'],
      [RULES.SURFACE_UNKNOWN_VALUE, '/surfaces/interfaces/0/calls'],
      [RULES.SURFACE_DROPPED, '/surfaces/interfaces/1'],
      [RULES.SURFACE_INFERRED, '/surfaces/interfaces/2'],
      [RULES.SURFACE_DROPPED, '/surfaces/interfaces/3'],
      [RULES.SURFACE_STORE_CHECK, '/surfaces/stores/0'],
      [RULES.SURFACE_DROPPED, '/surfaces/stores/1'],
      [RULES.SURFACE_DROPPED, '/surfaces/stores/2'],
    ]);
  });

  it('explicit stands only when the evidence cites a requirement id; an actor, a dependency, a component or a store is no proof', async () => {
    const fake = fakeLlm([{
      interfaces: [
        ui({ name: 'Mobile app', kind: 'mobile', actors: ['Customer'], evidenceIds: ['E3'] }),
        ui({ name: 'Admin console', kind: 'admin', actors: ['Accountant'], evidenceIds: ['A', 'S1'] }),
        ui({ name: 'Shop web app', actors: [], evidenceIds: ['E1', ' r1 '] }),
      ],
      stores: [store()],
    }]);
    const { record, findings } = await proposeSurfaces(ctx, { artefactDir: llmDir }, fake.deps);
    expect(record!.interfaces.map((i) => [i.name, i.basis, i.evidenceIds])).toEqual([
      ['Mobile app', 'inferred', ['E3']], ['Admin console', 'inferred', ['A', 'S1']], ['Shop web app', 'explicit', ['E1', 'R1']],
    ]);
    expect(findings.map((f) => [f.ruleId, f.severity, f.path, f.recordId])).toEqual([
      [RULES.SURFACE_INFERRED, 'info', '/surfaces/interfaces/0', 'UI-1'],
      [RULES.SURFACE_INFERRED, 'info', '/surfaces/interfaces/1', 'UI-2'],
    ]);
    expect(fake.calls[0]!.messages[0]!.content).toContain('`explicit` only when a requirement states this interface');
    // A requirement whose id is also a dependency, component or store id is ambiguous evidence: no proof either.
    const clash = { ...ctx, requirements: [...ctx.requirements, { id: 'E3', kind: 'FR' as const, text: 'Có ứng dụng di động.', componentIds: [] }] };
    const again = await proposeSurfaces(clash, { artefactDir: llmDir }, fakeLlm([{ interfaces: [ui({ evidenceIds: ['E3'] }), ui({ name: 'Other', evidenceIds: ['E3', 'R2'] })], stores: [store()] }]).deps);
    expect(again.record!.interfaces.map((i) => i.basis)).toEqual(['inferred', 'explicit']);
  });

  it('separable is true with calls of known mode and none SYNC, false with a SYNC call, null when nothing is known', async () => {
    const calls = (...modes: [string, string][]) => modes.map(([componentId, mode]) => ({ componentId, mode }));
    const fake = fakeLlm([{
      interfaces: [
        ui({ name: 'async only', calls: calls(['C', 'ASYNC'], ['D', 'async']) }),
        ui({ name: 'sync and odd', calls: calls(['A', 'SYNC'], ['C', 'later']) }),
        ui({ name: 'async and odd', calls: calls(['C', 'ASYNC'], ['B', 'later']) }),
        ui({ name: 'no call', calls: [] }),
        ui({ name: 'calls dropped', calls: calls(['Z', 'SYNC']) }),
      ],
      stores: [store()],
    }]);
    const { record } = await proposeSurfaces(ctx, { artefactDir: llmDir }, fake.deps);
    expect(record!.interfaces.map((i) => [i.name, i.syncCalls, i.separable])).toEqual([
      ['async only', 0, true], ['sync and odd', 1, false], ['async and odd', 0, null], ['no call', 0, null], ['calls dropped', 0, null],
    ]);
  });

  it('an odd basis, kind or call mode becomes unknown with a warning; the record is kept', async () => {
    const fake = fakeLlm([{
      interfaces: [
        ui({ name: 'Kiosk', kind: 'hologram', basis: 'probably', calls: [{ componentId: 'A', mode: 'later' }, { componentId: 'B' }] }),
        ui({ name: 'Portal', kind: ' Web-App ', basis: ' Explicit ', calls: [{ componentId: 'A', mode: ' sync ' }] }),
      ],
      stores: [store()],
    }]);
    const { record, findings } = await proposeSurfaces(ctx, { artefactDir: llmDir }, fake.deps);
    expect(record!.interfaces.map((i) => [i.name, i.kind, i.basis, i.calls.map((c) => c.mode)])).toEqual([
      ['Kiosk', 'unknown', 'unknown', ['UNKNOWN', 'UNKNOWN']], ['Portal', 'web', 'explicit', ['SYNC']],
    ]);
    expect(findings.map((f) => [f.ruleId, f.severity, f.path, f.recordId])).toEqual([
      [RULES.SURFACE_UNKNOWN_VALUE, 'warning', '/surfaces/interfaces/0/kind', 'UI-1'],
      [RULES.SURFACE_UNKNOWN_VALUE, 'warning', '/surfaces/interfaces/0/basis', 'UI-1'],
      [RULES.SURFACE_UNKNOWN_VALUE, 'warning', '/surfaces/interfaces/0/calls', 'UI-1'],
    ]);
    expect(SurfaceBasis.options).toContain('unknown');
  });

  it('a store owner answered as unknown is no owner and no finding; an owner outside the input is a dropped reference', async () => {
    const honest = await proposeSurfaces(ctx, { artefactDir: llmDir }, fakeLlm([{ interfaces: [], stores: [store({ ownerComponentId: ' Unknown ' })] }]).deps);
    expect(honest.record!.stores.map((s) => [s.storeId, s.ownerComponentId, s.writerIds, s.issues])).toEqual([['S1', null, ['A'], []]]);
    expect(honest.findings).toEqual([]);
    const invented = await proposeSurfaces(ctx, { artefactDir: llmDir }, fakeLlm([{ interfaces: [], stores: [store({ ownerComponentId: 'Z9' })] }]).deps);
    expect(invented.record!.stores[0]!.ownerComponentId).toBeNull();
    expect(invented.findings.map((f) => [f.ruleId, f.path])).toEqual([[RULES.SURFACE_REFERENCE_DROPPED, '/surfaces/stores/0']]);
    const system = buildSurfacesMessages(ctx)[0]!.content;
    expect(system).toContain('`unknown` when the listed facts do not show which component owns it');
  });

  it('names stores the answer leaves out; a failed call gives a null record', async () => {
    const empty = await proposeSurfaces(ctx, { artefactDir: llmDir }, fakeLlm([{ interfaces: [], stores: [] }]).deps);
    expect(empty.record!.undescribedStores).toEqual(['S1']);
    expect(empty.findings.map((f) => [f.ruleId, f.severity])).toEqual([[RULES.SURFACE_STORE_CHECK, 'info']]);
    const failed = await proposeSurfaces(ctx, { artefactDir: llmDir }, fakeLlm(['fail']).deps);
    expect(failed.record).toBeNull();
    expect(failed.findings.map((f) => f.ruleId)).toEqual(['LLM-TIMEOUT']);
  });

  it('the schema offers no unknown kind and only the input ids', () => {
    const schema = toProviderSchema(buildSurfacesSchema(['A', 'B'], ['S1'], ['Customer'], ['A', 'R1'])) as Json;
    const item = schema.properties.interfaces.items.properties;
    expect(item.kind.enum).not.toContain('unknown');
    expect(item.basis.enum).toEqual(['explicit', 'inferred']);
    expect(item.calls.items.properties.componentId.enum).toEqual(['A', 'B']);
    const storeItem = schema.properties.stores.items.properties;
    expect(storeItem.storeId.enum).toEqual(['S1']);
    expect(storeItem.ownerComponentId).toEqual({ type: 'string', enum: ['A', 'B', 'unknown'] });
    expect(storeItem.writerIds.items.enum).toEqual(['A', 'B']);
    expect(storeItem.readerIds.items.enum).toEqual(['A', 'B']);
  });
});

describe('acceptability, tax and the revised Pareto', () => {
  // A–B SYNC (Security); C (Performance) ASYNC from B; D (Performance) ASYNC from C; F (none) UNKNOWN to C.
  const edge = (id: string, source: string, target: string, mode: 'SYNC' | 'ASYNC' | 'UNKNOWN') => ({ id, source, target, mode, weight: 1, localTransaction: false, basis: '' });
  const problem: QuantumProblem = {
    components: ['A', 'B', 'C', 'D', 'F'].map((id) => ({ id, name: id })),
    edges: [edge('E1', 'A', 'B', 'SYNC'), edge('E2', 'B', 'C', 'ASYNC'), edge('E3', 'C', 'D', 'ASYNC'), edge('E4', 'F', 'C', 'UNKNOWN')],
    stores: [], keepApart: [],
    labels: { A: ['Security · CH1'], B: ['Security · CH1'], C: ['Performance efficiency · CH2'], D: ['Performance efficiency · CH2'] },
  };
  const prefs = DEFAULT_PREFERENCES;
  const kinds = (groups: string[][]) => acceptability(problem, groups, prefs).violations.map((v) => `${v.kind}${v.unacceptable ? '!' : ''}:${v.subject}`);

  it('one quantum for differing sets of separate SYNC clusters is unacceptable (AVOIDABLE_MIX)', () => {
    const a = acceptability(problem, [['A', 'B', 'C', 'D', 'F']], prefs);
    expect(a.acceptable).toBe(false);
    expect(kinds([['A', 'B', 'C', 'D', 'F']])).toEqual(['ASYNC_KEPT:E2', 'ASYNC_KEPT:E3', 'AVOIDABLE_MIX!:{Security} + {Performance efficiency}']);
    expect(a.tax).toBe(1000);
  });

  it('a cut SYNC dependency is unacceptable; a cut UNKNOWN one is taxed as SYNC', () => {
    expect(kinds([['A'], ['B'], ['C', 'D', 'F']])).toEqual(['SYNC_CUT!:E1', 'ASYNC_KEPT:E3']);
    const unknownCut = acceptability(problem, [['A', 'B'], ['C', 'D'], ['F']], prefs);
    expect(unknownCut).toMatchObject({ acceptable: true, tax: prefs.sync });
    expect(unknownCut.taxedScore).toBe(unknownCut.tax + 1 * prefs.asyncSeam);
  });

  it('a mix SYNC forces is a note, not a rejection', () => {
    const forced = { ...problem, edges: [...problem.edges, edge('E5', 'A', 'C', 'SYNC')] };
    const a = acceptability(forced, [['A', 'B', 'C'], ['D'], ['F']], prefs);
    expect(a.acceptable).toBe(true);
    expect(a.violations.map((v) => v.kind)).toEqual(['UNKNOWN_CUT', 'FORCED_MIX']);
  });

  it('anchors: every SYNC cluster alone, every cautious cluster alone, and one quantum per characteristic set', () => {
    const anchors = acceptableAnchors(problem);
    expect(anchors).toEqual([[['A', 'B'], ['C'], ['D'], ['F']], [['A', 'B'], ['C', 'F'], ['D']], [['A', 'B'], ['C', 'D', 'F']]]);
    expect(anchors.map((groups) => acceptability(problem, groups, prefs).acceptable)).toEqual([true, true, true]);
  });

  it('offers only acceptable partitions and lists the unacceptable ones the LLM or Studio offered', () => {
    const proposal = { id: 'LLM-01', groups: [['A', 'B', 'C', 'D', 'F']], title: 'All in one', rationale: 'r', tradeoff: 't' };
    const combined = combine(problem, prefs, 'SYNC_FIRST', analyze(problem, prefs, 'SYNC_FIRST'), [proposal]);
    const result = optimalOptions(problem, combined.analysis, prefs, 'SYNC_FIRST', {}, combined.origins);
    expect(result.top.length).toBeGreaterThan(0);
    expect(result.top.every((o) => o.acceptability!.acceptable)).toBe(true);
    expect(result.top[0]!.pareto).toBe(true);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]).toMatchObject({ origin: 'BOTH', acceptability: { acceptable: false } });
    expect(result.acceptableCount).toBeLessThan(result.candidateCount);
    expect(canonicalGroups(result.top[0]!.groups)).toEqual([['A', 'B'], ['C', 'F'], ['D']]);
  });

  it('when nothing is acceptable it still ranks every candidate, flagged', () => {
    const apart = { ...problem, keepApart: [{ left: 'A', right: 'B', basis: 'audit' }] };
    const result = optimalOptions(apart, analyze(apart, prefs, 'SYNC_FIRST'), prefs, 'SYNC_FIRST');
    expect(result.acceptableCount).toBe(0);
    expect(result.top[0]!.acceptability!.acceptable).toBe(false);
    expect(result.rejected).toEqual([]);
  });
});

describe('acceptability and the count guard agree on dependencies of UNKNOWN mode', () => {
  const edge = (id: string, source: string, target: string, mode: 'SYNC' | 'ASYNC' | 'UNKNOWN') => ({ id, source, target, mode, weight: 1, localTransaction: false, basis: '' });
  const prefs = DEFAULT_PREFERENCES;
  // Two SYNC clusters with different characteristic sets, joined only by a dependency of UNKNOWN mode (a clinic-like round).
  const problem: QuantumProblem = {
    components: ['A', 'B', 'C', 'D'].map((id) => ({ id, name: id })),
    edges: [edge('E1', 'A', 'B', 'SYNC'), edge('E2', 'C', 'D', 'SYNC'), edge('E3', 'B', 'C', 'UNKNOWN')],
    stores: [], keepApart: [],
    labels: { A: ['Security · CH1'], B: ['Security · CH1'], C: ['Performance efficiency · CH2'], D: ['Performance efficiency · CH2'] },
  };

  it('the one quantum the guard forces is acceptable; its mix is a note that names the UNKNOWN dependency as the reason', () => {
    expect(reconcile(2, signals(problem)).guardedCount).toBe(1);
    expect(acceptability(problem, [['A', 'B', 'C', 'D']], prefs)).toEqual({
      acceptable: true, tax: 0, taxedScore: prefs.characteristics,
      violations: [{ kind: 'UNKNOWN_MIX', unacceptable: false, subject: '{Security} + {Performance efficiency}', components: ['A', 'B', 'C', 'D'], quanta: [1], units: 1, tax: 0 }],
    });
    expect(acceptability(problem, [['A', 'B'], ['C', 'D']], prefs)).toMatchObject({ acceptable: true, tax: prefs.sync, violations: [{ kind: 'UNKNOWN_CUT' }] });
  });

  it('the candidates lead with a partition the guard allows, and it is an anchor', () => {
    const result = optimalOptions(problem, analyze(problem, prefs, 'SYNC_FIRST'), prefs, 'SYNC_FIRST');
    expect(result.top[0]).toMatchObject({ groups: [['A', 'B', 'C', 'D']], acceptability: { acceptable: true, tax: 0 } });
    expect(result.rejected.map((o) => o.groups)).not.toContainEqual([['A', 'B', 'C', 'D']]);
    expect(acceptableAnchors(problem)).toContainEqual([['A', 'B', 'C', 'D']]);
  });

  it('a mix stays avoidable when no dependency of UNKNOWN mode kept inside the quantum joins the two sets', () => {
    // A (Security) – B (none) – C (Performance), both UNKNOWN: with B elsewhere nothing holds A and C together.
    const chain: QuantumProblem = {
      components: ['A', 'B', 'C'].map((id) => ({ id, name: id })), stores: [], keepApart: [],
      edges: [edge('E1', 'A', 'B', 'UNKNOWN'), edge('E2', 'B', 'C', 'UNKNOWN')],
      labels: { A: ['Security · CH1'], C: ['Performance efficiency · CH2'] },
    };
    const kinds = (groups: string[][]) => acceptability(chain, groups, prefs).violations.map((v) => `${v.kind}${v.unacceptable ? '!' : ''}`);
    expect(kinds([['A', 'C'], ['B']])).toEqual(['UNKNOWN_CUT', 'UNKNOWN_CUT', 'AVOIDABLE_MIX!']);
    expect(kinds([['A', 'B', 'C']])).toEqual(['UNKNOWN_MIX']);
    expect(acceptableAnchors(chain).every((groups) => acceptability(chain, groups, prefs).acceptable)).toBe(true);
  });
});

describe('the revised ranking: leader ties, kept LLM partitions and what it is proven over', () => {
  const edge = (id: string, source: string, target: string, mode: 'SYNC' | 'ASYNC' | 'UNKNOWN') => ({ id, source, target, mode, weight: 1, localTransaction: false, basis: '' });
  const prefs = DEFAULT_PREFERENCES;
  const note = { title: 't', rationale: 'r', tradeoff: 'x' };
  // A–B SYNC (Security); C (Performance) ASYNC from B; D (Performance) ASYNC from C; F (none) UNKNOWN to C.
  const problem: QuantumProblem = {
    components: ['A', 'B', 'C', 'D', 'F'].map((id) => ({ id, name: id })),
    edges: [edge('E1', 'A', 'B', 'SYNC'), edge('E2', 'B', 'C', 'ASYNC'), edge('E3', 'C', 'D', 'ASYNC'), edge('E4', 'F', 'C', 'UNKNOWN')],
    stores: [], keepApart: [],
    labels: { A: ['Security · CH1'], B: ['Security · CH1'], C: ['Performance efficiency · CH2'], D: ['Performance efficiency · CH2'] },
  };
  const revised = (p: QuantumProblem, proposals: { id: string; groups: string[][] }[] = [], options = {}) => {
    const combined = combine(p, prefs, 'SYNC_FIRST', analyze(p, prefs, 'SYNC_FIRST', options), proposals.map((x) => ({ ...x, ...note })));
    return { combined, result: optimalOptions(p, combined.analysis, prefs, 'SYNC_FIRST', {}, combined.origins) };
  };

  it('counts the ties of the leader it shows, on the five axes and the tax (not of Studio\'s leader)', () => {
    const { combined, result } = revised(problem);
    // Studio: four frontier partitions share the leader's vector; three of them cut the UNKNOWN dependency E4.
    expect(tiedWithLeader(combined.analysis)).toBe(4);
    expect(canonicalGroups(result.top[0]!.groups)).toEqual([['A', 'B'], ['C', 'F'], ['D']]);
    expect(result.tiedWithLeader).toBe(1);
    const free: QuantumProblem = { components: [{ id: 'A', name: 'A' }, { id: 'B', name: 'B' }], edges: [], stores: [], keepApart: [], labels: {} };
    expect(revised(free).result.tiedWithLeader).toBe(2);
    const none = { ...free, keepApart: [{ left: 'A', right: 'B', basis: '' }], stores: [{ id: 'S1', name: 's', members: ['A', 'B'], policy: 'KEEP_SHARED' as const, weight: 1, basis: '' }] };
    expect(revised(none).result).toMatchObject({ top: [], tiedWithLeader: 0 });
  });

  it('keeps an acceptable LLM partition in the list with its true rank, beyond the five rows', () => {
    const { result } = revised(problem, [{ id: 'LLM-01', groups: [['A', 'B'], ['C', 'D'], ['F']] }]);
    expect(result.top.map((o) => o.rank)).toEqual([1, 2, 3, 4, 5, 7]);
    expect(result.top.at(-1)).toMatchObject({ origin: 'BOTH', pareto: false, groups: [['A', 'B'], ['C', 'D'], ['F']], acceptability: { acceptable: true, tax: prefs.sync } });
    expect(result.top.slice(0, 5).every((o) => o.origin === 'SOLVER')).toBe(true);
  });

  it('lists every unacceptable LLM partition first among the rejected; the limit of three is for solver-only rows', () => {
    // Three components with three different characteristic sets and a splittable store on each pair:
    // every merge saves a data split and mixes two sets, so Studio's frontier holds four unacceptable partitions.
    const store = (id: string, members: string[]) => ({ id, name: id, members, policy: 'SPLITTABLE' as const, weight: 1, basis: '' });
    const mixed: QuantumProblem = {
      components: ['A', 'B', 'C'].map((id) => ({ id, name: id })), edges: [], keepApart: [],
      stores: [store('S1', ['A', 'B']), store('S2', ['B', 'C']), store('S3', ['A', 'C'])],
      labels: { A: ['Security · CH1'], B: ['Performance efficiency · CH2'], C: ['Reliability · CH3'] },
    };
    const solverOnly = revised(mixed).result;
    expect(solverOnly.rejected.map((o) => o.groups)).toEqual([[['A', 'B', 'C']], [['A', 'B'], ['C']], [['A', 'C'], ['B']]]);
    const { result } = revised(mixed, [{ id: 'LLM-01', groups: [['A'], ['B', 'C']] }, { id: 'LLM-02', groups: [['A', 'B', 'C']] }]);
    expect(result.rejected.map((o) => [o.origin, o.groups])).toEqual([
      ['BOTH', [['A'], ['B', 'C']]], ['BOTH', [['A', 'B', 'C']]], ['SOLVER', [['A', 'B'], ['C']]], ['SOLVER', [['A', 'C'], ['B']]],
    ]);
    expect(result.rejected.every((o) => o.acceptability!.acceptable === false && o.acceptability!.violations.some((v) => v.kind === 'AVOIDABLE_MIX'))).toBe(true);
    expect(result.top.map((o) => o.groups)).toEqual([[['A'], ['B'], ['C']]]);
  });

  it('when nothing is acceptable every LLM partition is still listed', () => {
    const apart = { ...problem, keepApart: [{ left: 'A', right: 'B', basis: 'audit' }] };
    const { result } = revised(apart, [{ id: 'LLM-01', groups: [['A'], ['B'], ['C'], ['D'], ['F']] }]);
    expect(result.acceptableCount).toBe(0);
    expect(result.top.filter((o) => o.origin !== 'SOLVER').map((o) => o.groups)).toEqual([[['A'], ['B'], ['C'], ['D'], ['F']]]);
  });

  // Ten components, ten must-link blocks, four SYNC clusters: W1–W3–W4–W5 and W2–W6–W7–W8 (SYNC chains, W1 and W2 kept
  // apart), U (Security) and V (Performance) joined by a dependency of UNKNOWN mode. Cutting U–V costs nothing on the
  // five axes and removes a mix, so every partition that keeps U and V together is dominated and the block enumeration
  // drops it; with the tax it is the cheapest acceptable one.
  const ids = ['U', 'V', 'W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8'];
  const big: QuantumProblem = {
    components: ids.map((id) => ({ id, name: id })),
    edges: [
      edge('E1', 'W1', 'W3', 'SYNC'), edge('E2', 'W3', 'W4', 'SYNC'), edge('E3', 'W4', 'W5', 'SYNC'),
      edge('E4', 'W2', 'W6', 'SYNC'), edge('E5', 'W6', 'W7', 'SYNC'), edge('E6', 'W7', 'W8', 'SYNC'), edge('E7', 'U', 'V', 'UNKNOWN'),
    ],
    stores: [], keepApart: [{ left: 'W1', right: 'W2', basis: 'regulation' }],
    labels: { U: ['Security · CH1'], V: ['Performance efficiency · CH2'] },
  };

  it('above 8 components it ranks every acceptable partition when the SYNC clusters are few enough to enumerate', () => {
    const analysis = analyze(big, prefs, 'SYNC_FIRST');
    expect(analysis.search.backend).toBe('EXHAUSTIVE_BLOCKS');
    expect(analysis.feasible.length).toBeLessThan(analysis.feasibleCount!);
    // The pool of the five axes has no partition that keeps U and V together with the two chains.
    expect(analysis.feasible.some((c) => c.k === 2 && c.groups.some((g) => g.includes('U') && g.includes('V')))).toBe(false);
    const result = optimalOptions(big, analysis, prefs, 'SYNC_FIRST');
    expect(result.scope).toBe('ALL');
    expect(result.top[0]).toMatchObject({ pareto: true, acceptability: { acceptable: true, tax: 0, taxedScore: prefs.characteristics } });
    expect(result.top[0]!.groups).toHaveLength(2);
    expect(result.top[0]!.groups.some((g) => g.includes('U') && g.includes('V'))).toBe(true);
    // 3 acceptable partitions keep U with V, 7 cut E7; the other candidates cut a SYNC chain.
    expect(result.acceptableCount).toBe(10);
    expect(result.candidateCount).toBe(analysis.feasibleCount);
    // Studio's own ranking is untouched.
    expect(analysis.ranked[0]!.groups.some((g) => g.includes('U') && g.includes('V'))).toBe(false);
  });

  it('every acceptable partition is a partition of the SYNC clusters (what ALL rests on above 8 components)', () => {
    const store = { id: 'S1', name: 's', members: ['D', 'F'], policy: 'KEEP_SHARED' as const, weight: 1, basis: '' };
    for (const p of [problem, { ...problem, stores: [store], keepApart: [{ left: 'B', right: 'C', basis: '' }] }]) {
      const keys = (list: { groups: string[][] }[]) => list.filter((c) => acceptability(p, c.groups, prefs).acceptable).map((c) => groupKey(c.groups)).sort();
      const rules = hardConstraints(p);
      const overClusters = enumerateUnits(p, syncClusters(p), [['B', 'C']], prefs).filter((c) => isFeasible(rules, c.groups));
      expect(keys(overClusters)).toEqual(keys(analyze(p, prefs, 'SYNC_FIRST').feasible));
      expect(keys(overClusters).length).toBeGreaterThan(0);
    }
  });

  it('says so when it ranks only the pool the search kept (FOUND_POOL), and ALL when every partition is in it', () => {
    expect(revised(problem).result.scope).toBe('ALL');
    // Ten unrelated components: ten SYNC clusters, too many to enumerate again, and the pool is not every partition.
    const loose: QuantumProblem = { components: ids.map((id) => ({ id, name: id })), edges: [edge('E1', 'U', 'V', 'UNKNOWN')], stores: [], keepApart: [], labels: big.labels };
    const analysis = analyze(loose, prefs, 'SYNC_FIRST');
    expect(analysis.search.backend).toBe('EXHAUSTIVE_BLOCKS');
    const result = optimalOptions(loose, analysis, prefs, 'SYNC_FIRST');
    expect(result.scope).toBe('FOUND_POOL');
    expect(result.candidateCount).toBeLessThan(analysis.feasibleCount!);
    const bounded = optimalOptions(big, analyze(big, prefs, 'SYNC_FIRST', { exactBlockLimit: 8, budget: { nodes: 20_000, ms: 1_000 } }), prefs, 'SYNC_FIRST');
    expect(bounded.scope).toBe('ALL');
    expect(bounded.top[0]).toMatchObject({ acceptability: { tax: 0, taxedScore: prefs.characteristics } });
  });
});

describe('which labels the count of the leader rests on (labelSensitivity, ADR 0017)', () => {
  const prefs = DEFAULT_PREFERENCES;
  const edge = (id: string, source: string, target: string, mode: 'SYNC' | 'ASYNC' | 'UNKNOWN') => ({ id, source, target, mode, weight: 1, localTransaction: false, basis: '' });
  const named = (names: string[]) => names.map((name, i) => ({ id: `C${i + 1}`, name }));
  const rank = (p: QuantumProblem, ranking: Ranking = 'SYNC_FIRST') => optimalOptions(p, analyze(p, prefs, ranking), prefs, ranking);
  const sensitivity = (p: QuantumProblem, ranking: Ranking = 'SYNC_FIRST') => labelSensitivity(p, rank(p, ranking), prefs, ranking);

  // Two stored biking2 rounds without their stores (one component uses each, so they cost nothing).
  /** cmp-sonnet56-biking2-r2: Security everywhere, Performance efficiency on Location Tracking only. */
  const tracking: QuantumProblem = {
    components: named(['Bicycle Mileage', 'Track Library', 'Activity Gallery', 'Location Tracking']),
    edges: [edge('REL4', 'C3', 'C2', 'UNKNOWN')], stores: [], keepApart: [],
    labels: {
      C1: ['Security · CH10', 'Security · CH11'], C2: ['Security · CH10', 'Security · CH11'], C3: ['Security · CH10', 'Security · CH11'],
      C4: ['Security · CH10', 'Security · CH11', 'Performance efficiency · CH12'],
    },
  };
  /** cmp-opus55-biking2-r1: Compatibility and Security everywhere, Reliability on Activity Gallery only; no dependency. */
  const gallery: QuantumProblem = {
    components: named(['Bicycle and Mileage Management', 'Track Library', 'Activity Gallery', 'Live Location Tracking']),
    edges: [], stores: [], keepApart: [],
    labels: {
      C1: ['Compatibility · CH5', 'Security · CH6'], C2: ['Compatibility · CH5', 'Security · CH6'],
      C3: ['Compatibility · CH5', 'Security · CH6', 'Reliability · CH7'], C4: ['Compatibility · CH5', 'Security · CH6'],
    },
  };

  it('names the one label that makes the split', () => {
    expect(rank(tracking).top[0]!.groups).toEqual([['C1', 'C2', 'C3'], ['C4']]);
    expect(sensitivity(tracking)).toEqual({
      checked: 5, changes: [{ componentId: 'C4', characteristic: 'Performance efficiency', labelIds: ['CH12'], k: 1 }],
    });
  });

  it('also names the labels that hold the count down, after those that make it (lowest count first)', () => {
    expect(rank(gallery).top[0]!.groups).toEqual([['C1', 'C2', 'C4'], ['C3']]);
    const { checked, changes } = sensitivity(gallery)!;
    expect(checked).toBe(9);
    expect(changes[0]).toEqual({ componentId: 'C3', characteristic: 'Reliability', labelIds: ['CH7'], k: 1 });
    // Without one of the shared labels a component no longer has the set of its quantum.
    expect(changes.slice(1).map((c) => [c.componentId, c.characteristic, c.k])).toEqual([
      ['C1', 'Compatibility', 3], ['C1', 'Security', 3], ['C2', 'Compatibility', 3], ['C2', 'Security', 3], ['C4', 'Compatibility', 3], ['C4', 'Security', 3],
    ]);
  });

  it('has no change when no single label matters: the sets still differ without any one of them', () => {
    const apart: QuantumProblem = {
      components: named(['Orders', 'Reports']), edges: [], stores: [], keepApart: [],
      labels: { C1: ['Security · CH1', 'Reliability · CH2'], C2: ['Performance efficiency · CH3', 'Flexibility · CH4'] },
    };
    expect(rank(apart).top[0]!.groups).toHaveLength(2);
    expect(sensitivity(apart)).toEqual({ checked: 4, changes: [] });
  });

  it('one SYNC cluster is one quantum whatever its labels say', () => {
    const joined = { ...gallery, edges: [edge('E1', 'C1', 'C2', 'SYNC'), edge('E2', 'C2', 'C3', 'SYNC'), edge('E3', 'C3', 'C4', 'SYNC')] };
    expect(rank(joined).top[0]!.groups).toHaveLength(1);
    expect(sensitivity(joined)).toEqual({ checked: 9, changes: [] });
  });

  it('takes every label of one characteristic off a component at once and counts them as one pair', () => {
    const twice: QuantumProblem = {
      components: named(['Orders', 'Reports']), edges: [], stores: [], keepApart: [],
      labels: { C1: ['Security · CH1', 'Security · CH2'], C2: ['Reliability · CH3'] },
    };
    expect(sensitivity(twice)).toEqual({
      checked: 2,
      changes: [
        { componentId: 'C1', characteristic: 'Security', labelIds: ['CH1', 'CH2'], k: 1 },
        { componentId: 'C2', characteristic: 'Reliability', labelIds: ['CH3'], k: 1 },
      ],
    });
    // A label without an id (typed by hand in Studio) is named by its text.
    expect(sensitivity({ ...twice, labels: { C1: ['fast'], C2: ['safe'] } })!.changes.map((c) => c.labelIds)).toEqual([['fast'], ['safe']]);
  });

  /** The definition word for word: take the labels off one pair at a time, analyse and rank again as the pipeline does. */
  const again = (p: QuantumProblem, ranking: Ranking) => {
    const count = (x: QuantumProblem) => rank(x, ranking).top[0]?.groups.length;
    const trait = (label: string) => label.split(' · ')[0]!;
    const pairs = p.components.flatMap((c) => [...new Set((p.labels[c.id] ?? []).map(trait))].map((t) => [c.id, t] as const));
    const counts = pairs.map(([id, t]) => [id, t, count({ ...p, labels: { ...p.labels, [id]: p.labels[id]!.filter((l) => trait(l) !== t) } })] as const);
    return { checked: pairs.length, changes: counts.filter(([, , k]) => k !== count(p)).map((row) => row.join('/')).sort() };
  };
  const shape = (p: QuantumProblem, ranking: Ranking) => {
    const result = sensitivity(p, ranking);
    return result && { checked: result.checked, changes: result.changes.map((c) => [c.componentId, c.characteristic, c.k].join('/')).sort() };
  };

  it('gives the same answer as analysing and ranking again without the label', () => {
    let seed = 20_261_227;
    const upTo = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const seen = { changed: 0, unchanged: 0, nothingAcceptable: 0 };
    for (let round = 0; round < 150; round++) {
      const components = named(Array.from({ length: 2 + upTo(4) }, (_, i) => `N${i}`));
      const any = () => components[upTo(components.length)]!.id;
      const pair = () => { const a = any(); const b = any(); return a === b ? [] : [[a, b] as const]; };
      const problem: QuantumProblem = {
        components,
        edges: Array.from({ length: upTo(5) }, pair).flat().map(([a, b], i) => edge(`E${i}`, a, b, (['SYNC', 'SYNC', 'ASYNC', 'UNKNOWN'] as const)[upTo(4)]!)),
        stores: Array.from({ length: upTo(3) }, pair).flat().map((members, i) => ({ id: `S${i}`, name: `S${i}`, members: [...members], policy: upTo(3) ? 'SPLITTABLE' as const : 'KEEP_SHARED' as const, weight: 1, basis: '' })),
        keepApart: (upTo(3) ? pair() : []).map(([left, right]) => ({ left, right, basis: '' })),
        labels: Object.fromEntries(components.map((c) => [c.id, ['Security', 'Reliability', 'Flexibility'].flatMap((t) => [[], [`${t} · CH1`], [`${t} · CH1`, `${t} · CH2`]][upTo(3)]!)])),
      };
      const ranking = RANKINGS[round % 3]!;
      const full = rank(problem, ranking);
      if (!full.top.length) continue; // infeasible: null, tested below
      const expected = again(problem, ranking);
      expect(shape(problem, ranking), JSON.stringify(problem)).toEqual(expected);
      seen[expected.changes.length ? 'changed' : 'unchanged']++;
      if (!full.acceptableCount) seen.nothingAcceptable++;
    }
    // The sample holds every kind of problem: a KEEP_APART pair inside a SYNC cluster leaves nothing acceptable.
    expect(Math.min(...Object.values(seen)), JSON.stringify(seen)).toBeGreaterThan(5);
  });

  // Ten components in four SYNC clusters, two of them kept apart: U {Security}, V {Performance efficiency} and two chains.
  const chains: QuantumProblem = {
    components: ['U', 'V', 'W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8'].map((id) => ({ id, name: id })),
    edges: [
      edge('E1', 'W1', 'W3', 'SYNC'), edge('E2', 'W3', 'W4', 'SYNC'), edge('E3', 'W4', 'W5', 'SYNC'),
      edge('E4', 'W2', 'W6', 'SYNC'), edge('E5', 'W6', 'W7', 'SYNC'), edge('E6', 'W7', 'W8', 'SYNC'),
    ],
    stores: [], keepApart: [{ left: 'W1', right: 'W2', basis: 'regulation' }],
    labels: { U: ['Security · CH1'], V: ['Performance efficiency · CH2'], W1: ['Reliability · CH3'], W6: ['Security · CH1'] },
  };

  it('above 8 components it answers for every partition of the SYNC clusters, and an LLM partition that joins cannot change the count', () => {
    expect(rank(chains)).toMatchObject({ scope: 'ALL' });
    expect(shape(chains, 'SYNC_FIRST')).toEqual(again(chains, 'SYNC_FIRST'));
    expect(sensitivity(chains)!.changes.length).toBeGreaterThan(0);
    const k = rank(chains).top[0]!.groups.length;
    const rules = hardConstraints(chains);
    const proposals = enumerateUnits(chains, syncClusters(chains), [['W1', 'W2']], prefs).filter((c) => isFeasible(rules, c.groups));
    for (const { groups } of proposals) {
      const { analysis, origins } = combine(chains, prefs, 'SYNC_FIRST', analyze(chains), [{ id: 'LLM-01', groups, title: 't', rationale: 'r', tradeoff: 'x' }]);
      expect(optimalOptions(chains, analysis, prefs, 'SYNC_FIRST', {}, origins).top[0]!.groups).toHaveLength(k);
    }
  });

  it('is null when there is no leader, or the leader is only the best found: an LLM partition may still change that count', () => {
    const infeasible = { ...tracking, keepApart: [{ left: 'C1', right: 'C2', basis: '' }], stores: [{ id: 'S1', name: 's', members: ['C1', 'C2'], policy: 'KEEP_SHARED' as const, weight: 1, basis: '' }] };
    expect(sensitivity(infeasible)).toBeNull();
    // Ten components without SYNC are ten clusters: too many to rank every partition (FOUND_POOL). The search drops the
    // partitions that keep U and V together, so the leader leaves the other eight alone until the LLM proposes to join them.
    const loose: QuantumProblem = {
      ...chains, edges: [edge('E1', 'U', 'V', 'UNKNOWN'), edge('E2', 'W1', 'W2', 'ASYNC')], keepApart: [], labels: { U: chains.labels.U!, V: chains.labels.V! },
    };
    expect(rank(loose).scope).toBe('FOUND_POOL');
    expect(rank(loose).top[0]!.groups).toHaveLength(9);
    expect(sensitivity(loose)).toBeNull();
    const groups = [loose.components.map((c) => c.id).filter((id) => id !== 'W2'), ['W2']];
    const { analysis, origins } = combine(loose, prefs, 'SYNC_FIRST', analyze(loose), [{ id: 'LLM-01', groups, title: 't', rationale: 'r', tradeoff: 'x' }]);
    expect(optimalOptions(loose, analysis, prefs, 'SYNC_FIRST', {}, origins).top[0]!.groups).toHaveLength(2);
  });

  it('stays cheap at its limit: 12 components in 8 SYNC clusters, 36 pairs', () => {
    const traits = ['Security', 'Reliability', 'Flexibility', 'Compatibility', 'Maintainability'];
    const wide: QuantumProblem = {
      components: named(Array.from({ length: 12 }, (_, i) => `N${i}`)),
      edges: [9, 10, 11, 12].map((n) => edge(`E${n}`, `C${n}`, `C${n - 8}`, 'SYNC')), stores: [], keepApart: [],
      labels: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`C${i + 1}`, [0, 1, 2].map((d) => `${traits[(i + d) % 5]} · CH${d}`)])),
    };
    const timed = <T>(run: () => T) => { const started = performance.now(); const result = run(); return { result, ms: performance.now() - started }; };
    // Against one ranking on the same machine, because a limit in ms measures the machine: CI took 1.2 s once and 2.4 s the next time.
    // Ranking again without each label costs 36 rankings, this about two.
    const rankings = [timed(() => rank(wide)), timed(() => rank(wide))];
    const one = Math.min(...rankings.map(({ ms }) => ms));
    const { result, ms } = timed(() => labelSensitivity(wide, rankings[0]!.result, prefs, 'SYNC_FIRST'));
    expect(result!.checked).toBe(36);
    expect(ms / one).toBeLessThan(12);
    console.log(`label sensitivity, 8 SYNC clusters and 36 pairs: ${ms.toFixed(0)} ms, ${(ms / one).toFixed(1)} rankings`);
  });

  it('joins the changes that say the same into one warning: a need on the whole system is a label on every component', () => {
    const on = (characteristic: string, labelId: string, k: number, ...ids: string[]) => ids.map((componentId) => ({ componentId, characteristic, labelIds: [labelId], k }));
    const changes = [...on('Performance efficiency', 'CH12', 1, 'C4'), ...on('Flexibility', 'CH2', 3, 'C1', 'C4'), ...on('Maintainability', 'CH5', 3, 'C1', 'C4'), ...on('Security', 'CH6', 3, 'C1', 'C2')];
    const name = (id: string) => tracking.components.find((c) => c.id === id)!.name;
    expect(labelGroups(changes).map((g) => [g.k, g.characteristics.map((c) => c.name), g.componentIds])).toEqual([
      [1, ['Performance efficiency'], ['C4']], [3, ['Flexibility', 'Maintainability'], ['C1', 'C4']], [3, ['Security'], ['C1', 'C2']],
    ]);
    const [, both, one] = labelFindings(tracking, 2, { checked: 12, changes });
    expect(both).toEqual({
      ruleId: 'STEP11-COUNT-RESTS-ON-LABEL', severity: 'warning', path: '/labels/C1',
      message: `The number of quanta rests on the labels Flexibility (CH2), Maintainability (CH5) of ${name('C1')}, ${name('C4')}: without any one of them on any one of these components the leading partition has 3 quanta instead of 2.`,
    });
    expect(one!.message).toBe(`The number of quanta rests on the label Security (CH6) of ${name('C1')}, ${name('C2')}: without it on any one of these components the leading partition has 3 quanta instead of 2.`);
  });

  it('reports what the count rests on, with the names and both counts', () => {
    expect(labelFindings(tracking, 2, sensitivity(tracking))).toEqual([{
      ruleId: 'STEP11-COUNT-RESTS-ON-LABEL', severity: 'warning', path: '/labels/C4', recordId: 'C4',
      message: 'The number of quanta rests on the label Performance efficiency (CH12) of Location Tracking: without it the leading partition has 1 quantum instead of 2.',
    }]);
    expect(labelFindings(gallery, 2, sensitivity(gallery)).map((f) => f.message).at(-1)).toBe(
      'The number of quanta rests on the labels Compatibility (CH5), Security (CH6) of Bicycle and Mileage Management, Track Library, Live Location Tracking: without any one of them on any one of these components the leading partition has 3 quanta instead of 2.');
    expect(labelFindings(gallery, 2, { checked: 9, changes: [] })).toEqual([]);
    expect(labelFindings(gallery, 2, null)).toEqual([]);
  });
});
