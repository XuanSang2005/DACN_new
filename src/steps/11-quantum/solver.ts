import type { Finding } from '../../contracts/finding.js';
import {
  type Analysis, type BestWithCount, type Candidate, type Combined, type ConflictWitness, DEFAULT_PREFERENCES,
  type Acceptability, type HardConstraint, type LabelSensitivity, type LlmPartition, type Origin, type Preferences, type QuantumProblem, type Ranking,
  type SearchStatus, type TopOption,
} from './contract.js';
import {
  acceptability, axisVector, canonicalGroups, candidateId, cautiousClusters, characteristicOf, characteristicsOf, clusterSets, cmp, compareNumbers, dominates,
  dominatesTaxed, groupIndex, groupKey, hardConstraints, inputOrderGroups, isFeasible, makeCandidate, paretoFilter, rankingOrder, ruleText,
  shapeIssues, syncClusters, taxedKey, violatedBy,
} from './costs.js';
import { Engine } from './engine.js';
import { enumerateBlocks, enumerateComponents, enumerateUnits } from './enumerate.js';
import {
  branchAndBound, type Budget, clock, constrainedOrder, DEFAULT_BUDGET, type Found, localSearch, objectives, seeds,
} from './search.js';
import { finding, RULES } from './rules.js';

// Public solver API of stage 4.5 (ADR 0006 point 4). Up to 8 components: Studio's exhaustive search,
// same ids and order. Above: must-link closure into blocks, exact enumeration up to `exactBlockLimit`
// blocks (default 11), bounded search above it.

export const EXACT_COMPONENT_LIMIT = 8;
export const EXACT_BLOCK_LIMIT = 11;

export interface SolverOptions {
  /** Largest number of must-link blocks enumerated exactly (default 11). */
  exactBlockLimit?: number;
  /** Bounded search budget for `analyze` (default 2 M nodes, 4 s). */
  budget?: Budget;
  /** Bounded search budget per `bestWithCount` call (default 500 k nodes, 1 s). */
  countBudget?: Budget;
  /** EXHAUSTIVE_BLOCKS: partitions listed per tied frontier vector (default 50). */
  tieCap?: number;
}

type Pair = readonly [string, string];
const apartPairsOf = (rules: readonly HardConstraint[]): Pair[] =>
  rules.filter((r) => r.kind === 'KEEP_APART').map((r) => [r.components[0]!, r.components[1]!] as const);

/** Studio `hard_blocks`: union of every LOCAL_TRANSACTION and KEEP_SHARED rule; conflict when a KEEP_APART pair ends up in one block. */
export function closure(problem: QuantumProblem, rules = hardConstraints(problem)): { blocks: string[][]; conflict: boolean } {
  const parent = new Map(problem.components.map((c) => [c.id, c.id]));
  const root = (x: string): string => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)!)!);
      x = parent.get(x)!;
    }
    return x;
  };
  for (const r of rules) if (r.kind !== 'KEEP_APART') for (const c of r.components.slice(1)) parent.set(root(c), root(r.components[0]!));
  const groups = new Map<string, string[]>();
  for (const c of problem.components) {
    const r = root(c.id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(c.id);
  }
  const conflict = rules.some((r) => r.kind === 'KEEP_APART' && root(r.components[0]!) === root(r.components[1]!));
  return { blocks: [...groups.values()], conflict };
}

const ref = (r: HardConstraint) => ({ kind: r.kind, index: r.index, components: [...r.components] });

/** Studio `conflict_witnesses`: for each KEEP_APART pair, the shortest chain of co-location rules joining its ends (BFS). */
export function conflictWitnesses(rules: readonly HardConstraint[]): ConflictWitness[] {
  const links = new Map<string, [string, HardConstraint][]>();
  const link = (a: string, b: string, r: HardConstraint) => {
    if (!links.has(a)) links.set(a, []);
    links.get(a)!.push([b, r]);
  };
  for (const r of rules) {
    if (r.kind === 'KEEP_APART') continue;
    r.components.forEach((a, i) => r.components.slice(i + 1).forEach((b) => { link(a, b, r); link(b, a, r); }));
  }
  const out: ConflictWitness[] = [];
  for (const sep of rules) {
    if (sep.kind !== 'KEEP_APART') continue;
    const [start, end] = sep.components as [string, string];
    const seen = new Set([start]);
    const queue: [string, ConflictWitness['path']][] = [[start, []]];
    while (queue.length) {
      const [node, path] = queue.shift()!;
      if (node === end) { out.push({ separation: ref(sep), path }); break; }
      for (const [next, r] of links.get(node) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push([next, [...path, { from: node, to: next, rule: ref(r) }]]);
      }
    }
  }
  return out;
}

/** "KEEP_APART #0 separates A and C, but A–B (KEEP_SHARED #0) and B–C (LOCAL_TRANSACTION #0) force them together." */
export const describeConflict = (w: ConflictWitness): string =>
  `KEEP_APART #${w.separation.index} separates ${w.separation.components.join(' and ')}, but ${
    w.path.map((s) => `${s.from}–${s.to} (${s.rule.kind} #${s.rule.index})`).join(' and ')} force them together.`;

const sortRanked = (items: readonly Candidate[], prefs: Preferences, ranking: Ranking) => [...items].sort(rankingOrder(prefs, ranking));

function infeasible(rules: readonly HardConstraint[], search: SearchStatus, enumerated: number | null): Analysis {
  const conflicts = conflictWitnesses(rules);
  const findings = conflicts.map((w) => finding(RULES.INFEASIBLE, 'blocking', `/keepApart/${w.separation.index}`, describeConflict(w)));
  if (!findings.length) findings.push(finding(RULES.INFEASIBLE, 'blocking', '', 'No partition satisfies the hard constraints.'));
  return { enumerated, feasibleCount: 0, feasible: [], frontier: [], ranked: [], search, conflicts, findings };
}

/** Candidates, frontier and ranking for a problem (Studio `analyze` + the search report `combine` adds). */
export function analyze(problem: QuantumProblem, prefs: Preferences = DEFAULT_PREFERENCES, ranking: Ranking = 'SYNC_FIRST', options: SolverOptions = {}): Analysis {
  const started = Date.now();
  const rules = hardConstraints(problem);
  const n = problem.components.length;
  if (n <= EXACT_COMPONENT_LIMIT) {
    const { enumerated, feasible } = enumerateComponents(problem, rules, prefs);
    const search: SearchStatus = {
      backend: 'EXHAUSTIVE', status: feasible.length ? 'OPTIMAL' : 'INFEASIBLE', completeFeasibleSet: true, frontierScope: 'GLOBAL',
      optimalityProven: feasible.length > 0, blocks: n, elapsedMs: Date.now() - started,
    };
    if (!feasible.length) return infeasible(rules, search, enumerated);
    const frontier = paretoFilter(feasible);
    return { enumerated, feasibleCount: feasible.length, feasible, frontier, ranked: sortRanked(frontier, prefs, ranking), search, conflicts: [], findings: [] };
  }
  const { blocks, conflict } = closure(problem, rules);
  if (conflict) {
    return infeasible(rules, {
      backend: 'EXHAUSTIVE_BLOCKS', status: 'INFEASIBLE', completeFeasibleSet: true, frontierScope: 'GLOBAL', optimalityProven: false,
      infeasibilityProof: 'MUST_LINK_CLOSURE_CONFLICTS_WITH_KEEP_APART', blocks: blocks.length, elapsedMs: Date.now() - started,
    }, null);
  }
  const apart = apartPairsOf(rules);
  if (blocks.length <= (options.exactBlockLimit ?? EXACT_BLOCK_LIMIT)) {
    const found = enumerateBlocks(problem, blocks, apart, prefs, ranking, { tieCap: options.tieCap });
    const pool = new Map<string, Candidate>();
    for (const c of [...found.top, ...found.bestPerK.values(), ...found.frontier]) pool.set(c.id, c);
    const findings: Finding[] = found.frontierTiesCapped
      ? [finding(RULES.FRONTIER_TIES_CAPPED, 'info', '', `Some frontier cost vectors have more tied partitions than the ${options.tieCap ?? 50} listed; the frontier vectors themselves are complete.`)]
      : [];
    return {
      enumerated: found.enumerated, feasibleCount: found.enumerated, feasible: sortRanked([...pool.values()], prefs, ranking),
      frontier: found.frontier, ranked: sortRanked(found.frontier, prefs, ranking),
      search: {
        backend: 'EXHAUSTIVE_BLOCKS', status: 'OPTIMAL', completeFeasibleSet: true, frontierScope: 'GLOBAL', optimalityProven: true,
        blocks: blocks.length, frontierTiesCapped: found.frontierTiesCapped, elapsedMs: Date.now() - started,
      },
      conflicts: [], findings,
    };
  }
  return boundedAnalysis(problem, blocks, apart, prefs, ranking, options.budget ?? DEFAULT_BUDGET, started);
}

/** Engine over blocks in branch-and-bound order, and the seeds mapped into that order. */
function boundedSetup(problem: QuantumProblem, blocks: string[][], apart: Pair[]) {
  const ordered = constrainedOrder(problem, blocks, apart);
  const engine = new Engine(problem, ordered, apart);
  const position = ordered.map((b) => blocks.findIndex((x) => x[0] === b[0]));
  const toEngine = (labels: Int32Array) => Int32Array.from(position, (i) => labels[i]!);
  return { engine, starts: seeds(problem, blocks, apart).map(toEngine) };
}

function boundedAnalysis(problem: QuantumProblem, blocks: string[][], apart: Pair[], prefs: Preferences, ranking: Ranking, budget: Budget, started: number): Analysis {
  const { engine, starts } = boundedSetup(problem, blocks, apart);
  const pool = new Map<string, Candidate>();
  const add = (labels: Int32Array) => {
    const id = engine.idOf(labels);
    if (!pool.has(id)) pool.set(id, makeCandidate(problem, id, engine.groupsOf(labels), prefs));
  };
  starts.forEach(add);
  const found: { labels: Int32Array; v: number[]; k: number }[] = starts.map((labels) => ({ labels, v: engine.evaluate(labels), k: new Set(labels).size }));
  const list = objectives(prefs, ranking);
  let nodes = 0;
  let exhausted = false;
  let proven = false;
  const deadline = started + budget.ms;
  list.forEach(({ f }, i) => {
    const left = { nodes: budget.nodes - nodes, ms: deadline - Date.now() };
    if (left.nodes <= 0 || left.ms <= 0) { exhausted = true; return; }
    const share = i === 0 ? 0.65 : 1 / (list.length - i);
    const c = clock({ nodes: Math.floor(left.nodes * share), ms: left.ms * share });
    const best = found.map((x) => ({ ...x, value: f(x.v, x.k) })).sort((a, b) => compareNumbers(a.value, b.value))[0]!;
    const improved: Found = localSearch(engine, f, best.labels, c);
    add(improved.labels);
    const result = branchAndBound(engine, f, improved, c);
    if (result.best) { add(result.best.labels); found.push(result.best); }
    nodes += c.nodes;
    if (c.exhausted) exhausted = true;
    if (i === 0) proven = result.complete;
  });
  const feasible = sortRanked([...pool.values()], prefs, ranking);
  const frontier = paretoFilter(feasible);
  const findings: Finding[] = proven ? [] : [finding(RULES.NOT_PROVED, 'warning', '',
    `${blocks.length} must-link blocks exceed the exact limit; the search stopped at its budget (${nodes} nodes), so the leading partition is the best found, not proved optimal.`)];
  return {
    enumerated: null, feasibleCount: null, feasible, frontier, ranked: sortRanked(frontier, prefs, ranking),
    search: {
      backend: 'BOUNDED_SEARCH', status: proven ? 'OPTIMAL' : 'FEASIBLE', completeFeasibleSet: false, frontierScope: 'FOUND_POOL',
      optimalityProven: proven, blocks: blocks.length, nodes, budgetExhausted: exhausted, elapsedMs: Date.now() - started,
    },
    conflicts: [], findings,
  };
}

/**
 * The best partition with exactly k quanta, as a memoised function of k (one enumeration serves every k).
 * Up to 8 components: Studio's `best_with_count` (`P###` ids, EXHAUSTIVE_OPTIMAL even when none exists).
 */
export function bestByCount(problem: QuantumProblem, prefs: Preferences = DEFAULT_PREFERENCES, ranking: Ranking = 'SYNC_FIRST', options: SolverOptions = {}): (k: number) => BestWithCount {
  const order = rankingOrder(prefs, ranking);
  const rules = hardConstraints(problem);
  if (problem.components.length <= EXACT_COMPONENT_LIMIT) {
    const { feasible } = enumerateComponents(problem, rules, prefs);
    return (k) => ({ candidate: feasible.filter((c) => c.k === k).sort(order)[0] ?? null, status: 'EXHAUSTIVE_OPTIMAL' });
  }
  const { blocks, conflict } = closure(problem, rules);
  if (conflict) return () => ({ candidate: null, status: 'INFEASIBLE' });
  const apart = apartPairsOf(rules);
  if (blocks.length <= (options.exactBlockLimit ?? EXACT_BLOCK_LIMIT)) {
    let best: Map<number, Candidate> | undefined;
    return (k) => {
      best ??= enumerateBlocks(problem, blocks, apart, prefs, ranking, { tieCap: 1 }).bestPerK;
      const candidate = best.get(k) ?? null;
      return { candidate, status: candidate ? 'EXHAUSTIVE_OPTIMAL' : 'INFEASIBLE' };
    };
  }
  const memo = new Map<number, BestWithCount>();
  const f = objectives(prefs, ranking)[0]!.f;
  return (k) => {
    if (k < 1 || k > blocks.length) return { candidate: null, status: 'INFEASIBLE' };
    if (memo.has(k)) return memo.get(k)!;
    const { engine, starts } = boundedSetup(problem, blocks, apart);
    const start = starts.map((labels) => {
      const v = engine.evaluate(labels);
      const kk = new Set(labels).size;
      return { labels, v, k: kk, value: f(v, kk) };
    }).filter((x) => x.k === k).sort((a, b) => compareNumbers(a.value, b.value))[0] ?? null;
    const c = clock(options.countBudget ?? { nodes: 500_000, ms: 1_000 });
    const { best, complete } = branchAndBound(engine, f, start, c, k);
    const result: BestWithCount = best
      ? { candidate: makeCandidate(problem, engine.idOf(best.labels), engine.groupsOf(best.labels), prefs), status: complete ? 'SEARCH_OPTIMAL' : 'SEARCH_FEASIBLE' }
      : { candidate: null, status: complete ? 'INFEASIBLE' : 'NOT_FOUND_IN_BUDGET' };
    memo.set(k, result);
    return result;
  };
}

export const bestWithCount = (problem: QuantumProblem, k: number, prefs: Preferences = DEFAULT_PREFERENCES, ranking: Ranking = 'SYNC_FIRST', options: SolverOptions = {}): BestWithCount =>
  bestByCount(problem, prefs, ranking, options)(k);

/** Studio `partition_issues` (groups part): shape problems, then every hard constraint broken. Empty when valid. */
export function partitionIssues(problem: QuantumProblem, groups: readonly (readonly string[])[]): string[] {
  const shape = shapeIssues(problem, groups);
  if (shape.length) return shape;
  const where = groupIndex(groups);
  return hardConstraints(problem).filter((r) => violatedBy(r, where)).map((r) => ruleText(r, 600));
}

/**
 * Studio `combine`: one pool from the solver and valid LLM partitions (deduplicated by group key; a
 * partition found by both is marked BOTH and carries the LLM's text), its frontier and ranking.
 */
export function combine(problem: QuantumProblem, prefs: Preferences, ranking: Ranking, solver: Analysis, proposals: readonly Omit<LlmPartition, 'evidenceIds'>[]): Combined {
  const pool = new Map<string, Candidate>();
  const origins: Record<string, Origin> = {};
  for (const c of solver.feasible) {
    const key = groupKey(c.groups);
    if (!pool.has(key)) pool.set(key, c);
    origins[pool.get(key)!.id] ??= { origin: 'SOLVER', llmIds: [] };
  }
  const findings: Finding[] = [...solver.findings];
  const agreements: string[] = [];
  const llmOnly: string[] = [];
  const seen = new Set<string>();
  let valid = 0;
  for (const [i, p] of proposals.entries()) {
    const issues = partitionIssues(problem, p.groups);
    const key = groupKey(p.groups);
    if (!issues.length && seen.has(key)) issues.push('Repeats the partition of another proposal.');
    if (issues.length) {
      findings.push(finding(RULES.PARTITION_DROPPED, 'warning', `/proposals/${i}`, `LLM partition ${p.id} is not scored: ${issues.join('; ')}`, p.id));
      continue;
    }
    seen.add(key);
    valid += 1;
    const note = { title: p.title, rationale: p.rationale, tradeoff: p.tradeoff };
    const existing = pool.get(key);
    if (existing) {
      Object.assign(origins[existing.id]!, { origin: 'BOTH', ...note });
      origins[existing.id]!.llmIds.push(p.id);
      agreements.push(p.id);
    } else {
      pool.set(key, makeCandidate(problem, p.id, inputOrderGroups(problem, p.groups), prefs));
      origins[p.id] = { origin: 'LLM', llmIds: [p.id], ...note };
      llmOnly.push(p.id);
    }
  }
  const feasible = [...pool.values()];
  const frontier = feasible.filter((c) => !feasible.some((o) => dominates(o.vector, c.vector)));
  const ranked = sortRanked(frontier, prefs, ranking);
  const complete = solver.search.completeFeasibleSet && solver.search.status !== 'INFEASIBLE';
  const leader = ranked[0];
  return {
    analysis: {
      ...solver, feasible, frontier, ranked, findings,
      search: { ...solver.search, frontierScope: complete ? 'GLOBAL' : 'FOUND_POOL' },
    },
    origins,
    summary: {
      solverCandidates: solver.feasible.length, llmProposed: proposals.length, llmValid: valid, agreements, llmOnly,
      llmAgreesWithLeader: Boolean(leader && origins[leader.id]?.origin === 'BOTH'),
    },
  };
}

/** Studio's tie count: how many of ITS ranked candidates have exactly its leader's vector. The reviewer's leader is the revised one: `optimalOptions(...).tiedWithLeader`. */
export function tiedWithLeader(analysis: Pick<Analysis, 'ranked'>): number {
  const lead = analysis.ranked[0];
  return lead ? analysis.ranked.filter((c) => c.vector.join() === lead.vector.join()).length : 0;
}

/** Studio `options`: the ranked frontier, then non-frontier LLM/BOTH partitions in pool order, then the rest by `ranking_key`. */
export function topOptions(
  analysis: Pick<Analysis, 'feasible' | 'frontier' | 'ranked'>, prefs: Preferences, ranking: Ranking, names: Record<string, string> = {},
  origins: Record<string, Origin> = {}, limit = 5,
): TopOption[] {
  const frontierIds = new Set(analysis.frontier.map((c) => c.id));
  const ordered = [...analysis.ranked, ...analysis.feasible.filter((c) => !frontierIds.has(c.id) && (origins[c.id]?.origin ?? 'SOLVER') !== 'SOLVER')];
  const seen = new Set(ordered.map((c) => c.id));
  ordered.push(...sortRanked(analysis.feasible.filter((c) => !seen.has(c.id)), prefs, ranking));
  return ordered.slice(0, limit).map((c, i) => optionRow(c, i + 1, frontierIds.has(c.id), names, origins));
}

function optionRow(c: Candidate, rank: number, pareto: boolean, names: Record<string, string>, origins: Record<string, Origin>, verdict?: Acceptability): TopOption {
  const origin = origins[c.id] ?? { origin: 'SOLVER' as const, llmIds: [] };
  return {
    rank, id: c.id, origin: origin.origin, pareto, groups: c.groups.map((g) => [...g]),
    groupNames: c.groups.map((g) => g.map((id) => names[id] ?? id)), score: c.score, vector: axisVector(c.vector),
    rationale: origin.rationale?.slice(0, 400) || null, tradeoff: origin.tradeoff?.slice(0, 400) || null,
    ...(verdict ? { acceptability: verdict } : {}),
  };
}

/**
 * Partitions that are acceptable whenever any partition is: every SYNC cluster as its own quantum, every cautious
 * cluster (UNKNOWN counted as SYNC: no tax) as its own quantum, and for each of the two the characteristic partition
 * (clusters with the same characteristic set merged, a cluster without characteristics joined to the group it shares
 * most dependency weight with). A merge that would break KEEP_APART is skipped; a repeated partition keeps its last
 * place, so the last anchor is the cheapest baseline that cuts no SYNC and, when feasible, no UNKNOWN dependency.
 */
export function acceptableAnchors(problem: QuantumProblem): string[][][] {
  const rules = hardConstraints(problem);
  const apart = apartPairsOf(rules);
  const traits = characteristicsOf(problem);
  const canJoin = (a: readonly string[], b: readonly string[]) =>
    !apart.some(([x, y]) => (a.includes(x) && b.includes(y)) || (a.includes(y) && b.includes(x)));
  const bySet = (clusters: readonly string[][]): string[][] => {
    const merged: { key: string; members: string[] }[] = [];
    const loose: string[][] = [];
    for (const cl of clusters) {
      const key = clusterSets(cl, traits).join(' | ');
      if (!key) { loose.push(cl); continue; }
      const into = merged.find((m) => m.key === key && canJoin(m.members, cl));
      if (into) into.members.push(...cl);
      else merged.push({ key, members: [...cl] });
    }
    const groups = merged.map((m) => m.members);
    for (const cl of loose) {
      const inside = new Set(cl);
      const weightTo = (g: readonly string[]) => problem.edges
        .filter((e) => (inside.has(e.source) && g.includes(e.target)) || (inside.has(e.target) && g.includes(e.source)))
        .reduce((sum, e) => sum + Math.max(e.weight, 1), 0);
      const best = groups.map((g, i) => ({ i, w: canJoin(g, cl) ? weightTo(g) : 0 })).sort((a, b) => b.w - a.w)[0];
      if (best && best.w > 0) groups[best.i]!.push(...cl);
      else groups.push([...cl]);
    }
    return groups;
  };
  const sync = syncClusters(problem);
  const cautious = cautiousClusters(problem);
  const anchors = new Map<string, string[][]>();
  for (const groups of [sync, cautious, bySet(sync), bySet(cautious)]) {
    if (!isFeasible(rules, groups)) continue;
    anchors.delete(groupKey(groups));
    anchors.set(groupKey(groups), inputOrderGroups(problem, groups));
  }
  return [...anchors.values()];
}

export interface OptimalOptions {
  /**
   * Acceptable partitions, the revised frontier first, ranked by the taxed key (unacceptable ones only when none is
   * acceptable): the first `limit` rows, then every further LLM-proposed partition with its true rank.
   */
  top: TopOption[];
  /**
   * Unacceptable partitions with their violations: every LLM-proposed one first, then up to three solver-only ones
   * from Studio's ranked frontier. Empty when no partition is acceptable (they are all in `top` then).
   */
  rejected: TopOption[];
  acceptableCount: number;
  /** Feasible partitions the count is out of: all of them when `scope` is ALL and the search counted them, else those examined. */
  candidateCount: number;
  /** Candidates with the leader's five axes and tax (1 = the leader stands alone, 0 = no leader). */
  tiedWithLeader: number;
  /**
   * ALL: every acceptable partition was ranked (the feasible set is complete, or every partition of the SYNC
   * clusters was enumerated), so the leader and the revised frontier hold over all partitions. FOUND_POOL: only the
   * partitions the search kept on its five axes plus the anchors; a better acceptable partition may exist.
   */
  scope: 'ALL' | 'FOUND_POOL';
}

/** A feasible partition with the verdict of the revised ranking. */
interface Rated { c: Candidate; a: Acceptability }

/** The revised ranking: acceptable first, then the ranking with the weighted score replaced by the taxed one, ties by id. */
const revisedOrder = (ranking: Ranking) => (x: Rated, y: Rated): number =>
  compareNumbers(taxedKey(x.c.vector, x.c.k, x.a, ranking), taxedKey(y.c.vector, y.c.k, y.a, ranking)) || cmp(x.c.id, y.c.id);

/**
 * Every partition the revised ranking looks at, rated. Above 8 components `analysis.feasible` is a pool chosen on the
 * five axes, which do not see the tax: an acceptable partition never cuts SYNC, so when the SYNC clusters are at most 8
 * every partition of them joins the pool (`enumerated`) and no acceptable one is missing; otherwise only the anchors do.
 * `complete`: the pool is every feasible partition.
 */
function rate(problem: QuantumProblem, analysis: Pick<Analysis, 'feasible' | 'feasibleCount'>, prefs: Preferences): { rows: Rated[]; complete: boolean; enumerated: boolean } {
  const pool = new Map<string, Candidate>();
  const put = (c: Candidate) => { if (!pool.has(groupKey(c.groups))) pool.set(groupKey(c.groups), c); };
  analysis.feasible.forEach(put);
  for (const groups of acceptableAnchors(problem)) put(makeCandidate(problem, candidateId(groups), groups, prefs));
  const complete = analysis.feasibleCount !== null && analysis.feasible.length >= analysis.feasibleCount;
  const clusters = complete ? [] : syncClusters(problem);
  const enumerated = !complete && clusters.length <= EXACT_COMPONENT_LIMIT;
  if (enumerated) {
    const rules = hardConstraints(problem);
    enumerateUnits(problem, clusters, apartPairsOf(rules), prefs).filter((c) => isFeasible(rules, c.groups)).forEach(put);
  }
  return { rows: [...pool.values()].map((c) => ({ c, a: acceptability(problem, c.groups, prefs, c.score) })), complete, enumerated };
}

/**
 * Revised Pareto (characteristics and SYNC first): every candidate gets its acceptability; the frontier is taken
 * over the acceptable ones only, on the five axes plus the tax; the ranking puts acceptable first and uses the
 * taxed score. `scope` says whether the acceptable set is complete (`rate`) or only what the search kept.
 */
export function optimalOptions(
  problem: QuantumProblem, analysis: Pick<Analysis, 'feasible' | 'ranked' | 'feasibleCount'>, prefs: Preferences, ranking: Ranking,
  names: Record<string, string> = {}, origins: Record<string, Origin> = {}, limit = 5,
): OptimalOptions {
  if (!analysis.feasible.length) return { top: [], rejected: [], acceptableCount: 0, candidateCount: 0, tiedWithLeader: 0, scope: 'ALL' };
  const { rows, complete, enumerated } = rate(problem, analysis, prefs);
  const order = revisedOrder(ranking);
  const acceptable = rows.filter((r) => r.a.acceptable);
  const offered = acceptable.length ? acceptable : rows;
  const point = (r: Rated) => `${r.c.vector.join()}|${r.a.tax}`;
  const points = [...new Map(offered.map((r) => [point(r), { vector: r.c.vector, tax: r.a.tax }])).values()];
  const kept = new Set(points.filter((p) => !points.some((o) => dominatesTaxed(o, p))).map((p) => `${p.vector.join()}|${p.tax}`));
  const onFrontier = (r: Rated) => kept.has(point(r));
  const proposed = (r: Rated) => (origins[r.c.id]?.origin ?? 'SOLVER') !== 'SOLVER';
  const ordered = [...offered.filter(onFrontier).sort(order), ...offered.filter((r) => !onFrontier(r)).sort(order)];
  const top = ordered.flatMap((r, i) => (i < limit || proposed(r) ? [optionRow(r.c, i + 1, onFrontier(r), names, origins, r.a)] : []));
  const byId = new Map(rows.map((r) => [r.c.id, r]));
  const refused = (r: Rated | undefined): r is Rated => Boolean(r && !r.a.acceptable);
  const rejected = acceptable.length
    ? [...rows.filter((r) => refused(r) && proposed(r)).sort(order),
      ...analysis.ranked.map((c) => byId.get(c.id)).filter((r): r is Rated => refused(r) && !proposed(r)).slice(0, 3)]
      .map((r, i) => optionRow(r.c, i + 1, false, names, origins, r.a))
    : [];
  const lead = ordered[0]!;
  const all = complete || (enumerated && acceptable.length > 0);
  return {
    top, rejected, acceptableCount: acceptable.length,
    candidateCount: all ? Math.max(analysis.feasibleCount ?? 0, rows.length) : rows.length,
    tiedWithLeader: offered.filter((r) => point(r) === point(lead)).length,
    scope: all ? 'ALL' : 'FOUND_POOL',
  };
}

/**
 * The best partition with exactly k quanta under the ranking that picks the leader (ADR 0019): an acceptable one
 * whenever one was found, and the leader itself for its own k. `bestByCount`, Studio's, compares the five axes only,
 * so between two partitions that differ in the tax it may take the one that cuts a dependency of unknown mode. Pass the
 * candidates the leader was chosen from. EXHAUSTIVE_OPTIMAL: no better partition with k quanta exists. SEARCH_FEASIBLE:
 * the best of the pool and of Studio's search for k, when the pool may lack a better one.
 */
export function revisedBestByCount(
  problem: QuantumProblem, analysis: Pick<Analysis, 'feasible' | 'feasibleCount'>, prefs: Preferences = DEFAULT_PREFERENCES,
  ranking: Ranking = 'SYNC_FIRST', options: SolverOptions = {},
): (k: number) => BestWithCount {
  const order = revisedOrder(ranking);
  const { rows, complete, enumerated } = rate(problem, analysis, prefs);
  const ordered = rows.sort(order);
  let studio: ((k: number) => BestWithCount) | undefined;
  return (k) => {
    const own = ordered.find((r) => r.c.k === k);
    if (own && (complete || (enumerated && own.a.acceptable))) return { candidate: own.c, status: 'EXHAUSTIVE_OPTIMAL' };
    const other = (studio ??= bestByCount(problem, prefs, ranking, options))(k);
    const found: Rated[] = own ? [own] : [];
    if (other.candidate) found.push({ c: other.candidate, a: acceptability(problem, other.candidate.groups, prefs, other.candidate.score) });
    return found.length ? { candidate: found.sort(order)[0]!.c, status: 'SEARCH_FEASIBLE' } : other;
  };
}

// ---------------------------------------------------------------- what the leader's count rests on (ADR 0017)

/**
 * The leader's number of quanta over every partition of `units`, without listing the partitions. Every part of the ranking
 * key (SYNC cut, ASYNC kept, score + tax, quanta) is a sum over the quanta, so the cheapest grouping of some units is one
 * quantum holding the first of them plus the cheapest grouping of the rest. Each possible quantum is rated once, in the
 * partition that joins its units and no others: 255 ratings for 8 units, where `optimalOptions` rates 4140 partitions. The
 * count is the same as its leader's while every weight is above 0 (nothing then dominates the partition with the lowest key).
 */
function leaderCount(problem: QuantumProblem, units: string[][], prefs: Preferences, ranking: Ranking): number {
  const rules = hardConstraints(problem);
  const rate = (groups: string[][]) => {
    const c = makeCandidate(problem, '', groups, prefs);
    const a = acceptability(problem, groups, prefs, c.score);
    return { acceptable: a.acceptable, key: taxedKey(c.vector, c.k, a, ranking) };
  };
  const alone = rate(units);
  const all = 2 ** units.length - 1; // a set of units is a number, one bit per unit
  // What joining the units of a set into one quantum adds to the key; null when that quantum may not be formed. When even
  // the units alone are not acceptable, no partition is, and every feasible one is ranked.
  const added: (number[] | null)[] = [null];
  for (let set = 1; set <= all; set++) {
    const groups = [units.flatMap((u, i) => (set & (1 << i) ? u : [])), ...units.filter((_, i) => !(set & (1 << i)))];
    const rated = isFeasible(rules, groups) ? rate(groups) : null;
    added.push(rated && (rated.acceptable || !alone.acceptable) ? rated.key.map((x, i) => x - alone.key[i]!) : null);
  }
  const cheapest = [alone.key];
  for (let set = 1; set <= all; set++) {
    const first = set & -set;
    let best: number[] | undefined;
    for (let quantum = set; quantum; quantum = (quantum - 1) & set) {
      const cost = quantum & first ? added[quantum] : null;
      if (!cost) continue;
      const key = cheapest[set ^ quantum]!.map((x, i) => x + cost[i]!);
      if (!best || compareNumbers(key, best) < 0) best = key;
    }
    cheapest.push(best!);
  }
  return cheapest[all]!.at(-1)!;
}

/**
 * Which labels the leader's number of quanta rests on: each (component, characteristic) pair is taken off alone, and the
 * count is the one that analysing and ranking the problem without it would give. `full` is the revised ranking of the whole
 * problem. Labels change neither the SYNC clusters nor the hard rules, so the partitions to compare stay the same: those of
 * the SYNC clusters, since an acceptable partition cuts no SYNC, or those of the must-link blocks when a KEEP_APART pair
 * inside a cluster leaves nothing acceptable. One unit is one quantum whatever the labels say.
 * Null, never an estimate, when there is no leader, when the leader is only the best of the pool the search kept
 * (FOUND_POOL), or with more than 8 units (2^m quanta to rate): in practice above 8 components with more than 8 SYNC
 * clusters, or with nothing acceptable.
 */
export function labelSensitivity(
  problem: QuantumProblem, full: Pick<OptimalOptions, 'top' | 'scope'>, prefs: Preferences = DEFAULT_PREFERENCES, ranking: Ranking = 'SYNC_FIRST',
): LabelSensitivity | null {
  const k = full.top[0]?.groups.length;
  if (!k || full.scope !== 'ALL') return null;
  const clusters = syncClusters(problem);
  const units = isFeasible(hardConstraints(problem), clusters) ? clusters : closure(problem).blocks;
  if (units.length > EXACT_COMPONENT_LIMIT) return null;
  const pairs = [...characteristicsOf(problem)].flatMap(([componentId, traits]) => traits.map((characteristic) => ({ componentId, characteristic })));
  if (units.length === 1) return { checked: pairs.length, changes: [] };
  const changes = pairs.flatMap(({ componentId, characteristic }) => {
    const labels = problem.labels[componentId]!;
    const removed = labels.filter((l) => characteristicOf(l) === characteristic);
    const without = { ...problem, labels: { ...problem.labels, [componentId]: labels.filter((l) => !removed.includes(l)) } };
    const count = leaderCount(without, units, prefs, ranking);
    return count === k ? [] : [{ componentId, characteristic, labelIds: removed.map((l) => l.split(' · ').slice(1).join(' · ') || l), k: count }];
  });
  return { checked: pairs.length, changes: changes.sort((a, b) => a.k - b.k) };
}

/** What the leader's count `k` rests on: one warning per group of labels that change it in the same way. */
export function labelFindings(problem: QuantumProblem, k: number, sensitivity: LabelSensitivity | null): Finding[] {
  const names = new Map(problem.components.map((c) => [c.id, c.name]));
  return labelGroups(sensitivity?.changes ?? []).map((g) => {
    const labels = g.characteristics.map((c) => `${c.name} (${c.labelIds.join(', ')})`).join(', ');
    const [first, ...others] = g.componentIds;
    const without = `${g.characteristics.length === 1 ? 'it' : 'any one of them'}${others.length === 0 ? '' : ' on any one of these components'}`;
    return finding(RULES.COUNT_RESTS_ON_LABEL, 'warning', `/labels/${first}`,
      `The number of quanta rests on the label${g.characteristics.length === 1 ? '' : 's'} ${labels} of ${g.componentIds.map((id) => names.get(id) ?? id).join(', ')}: `
      + `without ${without} the leading partition has ${g.k} ${g.k === 1 ? 'quantum' : 'quanta'} instead of ${k}.`, others.length === 0 ? first : undefined);
  });
}

/** Labels that change the count in the same way: any one of these characteristics taken off any one of these components gives `k`. */
export interface LabelGroup { k: number; characteristics: { name: string; labelIds: string[] }[]; componentIds: string[] }

/**
 * The changes, joined where they say the same: a need on the whole system is a label on every component (ADR 0019), and
 * one sentence for each of them would repeat it. Every pair of a group is a change of its own; no other pair is.
 */
export function labelGroups(changes: LabelSensitivity['changes']): LabelGroup[] {
  const byName = new Map<string, LabelGroup>();
  for (const c of changes) {
    const key = `${c.k}|${c.characteristic}`;
    const g = byName.get(key) ?? { k: c.k, characteristics: [{ name: c.characteristic, labelIds: [] }], componentIds: [] };
    g.componentIds.push(c.componentId);
    g.characteristics[0]!.labelIds = [...new Set([...g.characteristics[0]!.labelIds, ...c.labelIds])];
    byName.set(key, g);
  }
  const groups = new Map<string, LabelGroup>();
  for (const g of byName.values()) {
    const key = `${g.k}|${g.componentIds.join()}`;
    const same = groups.get(key);
    if (same) same.characteristics.push(...g.characteristics);
    else groups.set(key, g);
  }
  return [...groups.values()];
}

export { canonicalGroups, candidateId };
