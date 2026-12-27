import type { Preferences, QuantumProblem, Ranking } from './contract.js';
import { DEFAULT_PREFERENCES } from './contract.js';
import { characteristicsOf, compareNumbers, scoreOf } from './costs.js';
import { Engine } from './engine.js';

// Bounded search above the exact limit (ADR 0006 point 4). Never proves infeasibility: the closure test
// in solver.ts is the only INFEASIBLE, and "every block its own group" is always feasible after it.
// Pool = Studio's seven seeds, then per objective (Studio's order) a local search and a depth-first
// branch-and-bound on the partial vector, within a node and time budget.

export interface Budget { nodes: number; ms: number }
export const DEFAULT_BUDGET: Budget = { nodes: 2_000_000, ms: 4_000 };

export type Objective = (v: readonly number[], k: number) => number[];

/** Studio's objective list: REQUESTED, DEFAULT_WEIGHTED, AXIS_0..AXIS_4 (lexicographic terms). */
export function objectives(prefs: Preferences, ranking: Ranking): { name: string; f: Objective }[] {
  const j = (v: readonly number[]) => scoreOf(v, prefs);
  const requested: Objective = ranking === 'SYNC_FIRST' ? (v, k) => [v[0]!, v[2]!, j(v), k]
    : ranking === 'CHARACTERISTIC_FIRST' ? (v, k) => [v[3]!, v[4]!, j(v), k] : (v, k) => [j(v), k];
  return [
    { name: 'REQUESTED', f: requested },
    { name: 'DEFAULT_WEIGHTED', f: (v, k) => [scoreOf(v, DEFAULT_PREFERENCES), k] },
    ...[0, 1, 2, 3, 4].map((i) => ({ name: `AXIS_${i}`, f: ((v, k) => [v[i]!, j(v), k]) as Objective })),
  ];
}

export interface Clock { nodes: number; deadlineNodes: number; deadlineMs: number; exhausted: boolean }
export const clock = (b: Budget): Clock => ({ nodes: 0, deadlineNodes: b.nodes, deadlineMs: Date.now() + b.ms, exhausted: false });
const tick = (c: Clock): boolean => {
  c.nodes += 1;
  if (c.nodes > c.deadlineNodes || ((c.nodes & 1023) === 0 && Date.now() > c.deadlineMs)) c.exhausted = true;
  return c.exhausted;
};

const groupsUsed = (labels: ArrayLike<number>): number => new Set(Array.from(labels)).size;

/** Relabel to restricted-growth form (first unit in group 0, next new group 1, …). */
export function normalizeLabels(labels: ArrayLike<number>): Int32Array {
  const map = new Map<number, number>();
  return Int32Array.from(Array.from(labels, (g) => {
    if (!map.has(g)) map.set(g, map.size);
    return map.get(g)!;
  }));
}

export interface Found { labels: Int32Array; v: number[]; k: number; value: number[] }

/**
 * Depth-first branch-and-bound over restricted-growth labels. Prunes when the objective of the partial
 * vector (a component-wise lower bound of any completion) is not lexicographically below the incumbent.
 * `exactK` keeps only partitions with that many groups. Returns the best found and whether the tree was
 * exhausted (then the result is optimal for `f`).
 */
export function branchAndBound(engine: Engine, f: Objective, incumbent: Found | null, c: Clock, exactK?: number): { best: Found | null; complete: boolean } {
  const m = engine.m;
  let best = incumbent;
  const visit = (u: number, k: number): void => {
    if (tick(c)) return;
    if (exactK !== undefined && (k > exactK || k + (m - u) < exactK)) return;
    const value = f(engine.v, k);
    if (best && compareNumbers(value, best.value) >= 0) return;
    if (u === m) {
      best = { labels: Int32Array.from(engine.group), v: [...engine.v], k, value };
      return;
    }
    for (let g = 0; g <= k; g++) {
      if (g < k && !engine.canPlace(u, g)) continue;
      engine.place(u, g);
      visit(u + 1, g === k ? k + 1 : k);
      engine.unplace(u, g);
      if (c.exhausted) return;
    }
  };
  visit(0, 0);
  return { best, complete: !c.exhausted };
}

/** First-improvement local search: move one unit to another or a new group, or merge two groups; KEEP_APART respected. */
export function localSearch(engine: Engine, f: Objective, start: Int32Array, c: Clock): Found {
  const m = engine.m;
  const score = (labels: Int32Array): Found => {
    const v = engine.evaluate(labels);
    const k = groupsUsed(labels);
    return { labels, v, k, value: f(v, k) };
  };
  const apartOk = (labels: Int32Array, u: number, g: number): boolean => engine.canJoin(u, g, labels);
  let current = score(normalizeLabels(start));
  let improved = true;
  while (improved && !c.exhausted) {
    improved = false;
    const k = current.k;
    for (let u = 0; u < m && !improved; u++) {
      for (let g = 0; g <= k && !improved; g++) {
        if (g === current.labels[u] || g >= m) continue;
        if (tick(c)) return current;
        if (g < k && !apartOk(current.labels, u, g)) continue;
        const trial = Int32Array.from(current.labels);
        trial[u] = g;
        const next = score(normalizeLabels(trial));
        if (compareNumbers(next.value, current.value) < 0) { current = next; improved = true; }
      }
    }
    for (let a = 0; a < k && !improved; a++) {
      for (let b = a + 1; b < k && !improved; b++) {
        if (tick(c)) return current;
        const members = [...current.labels.keys()].filter((u) => current.labels[u] === b);
        if (!members.every((u) => apartOk(current.labels, u, a))) continue;
        const trial = Int32Array.from(current.labels, (g) => (g === b ? a : g));
        const next = score(normalizeLabels(trial));
        if (compareNumbers(next.value, current.value) < 0) { current = next; improved = true; }
      }
    }
  }
  return current;
}

/** Blocks ordered for branch-and-bound: most constrained first (edge weight, store and KEEP_APART degree), ties by input order. */
export function constrainedOrder(problem: QuantumProblem, blocks: readonly (readonly string[])[], apartPairs: readonly (readonly [string, string])[]): string[][] {
  const unitOf = new Map<string, number>();
  blocks.forEach((b, i) => b.forEach((c) => unitOf.set(c, i)));
  const degree = blocks.map(() => 0);
  const bump = (a: string, b: string, w: number) => {
    const ua = unitOf.get(a)!;
    const ub = unitOf.get(b)!;
    if (ua !== ub) { degree[ua]! += w; degree[ub]! += w; }
  };
  for (const e of problem.edges) if (e.mode !== 'UNKNOWN') bump(e.source, e.target, e.weight);
  for (const s of problem.stores) for (const m of s.members.slice(1)) bump(s.members[0]!, m, s.weight);
  for (const [a, b] of apartPairs) bump(a, b, 1);
  return blocks.map((b, i) => ({ b, i })).sort((x, y) => degree[y.i]! - degree[x.i]! || x.i - y.i).map(({ b }) => [...b]);
}

/** Studio `seed_partitions` over blocks, as labellings of `blocks` (feasible by construction). */
export function seeds(problem: QuantumProblem, blocks: readonly (readonly string[])[], apartPairs: readonly (readonly [string, string])[]): Int32Array[] {
  const forbidden = new Set(apartPairs.map(([a, b]) => JSON.stringify([a, b].sort())));
  const compatible = (left: readonly string[], right: readonly string[]) =>
    left.every((a) => right.every((b) => !forbidden.has(JSON.stringify([a, b].sort()))));
  const n = blocks.length;
  const out: Int32Array[] = [Int32Array.from(blocks.keys())];
  let pairs = 0;
  for (let a = 0; a < n && pairs < 2; a++) {
    for (let b = a + 1; b < n && pairs < 2; b++) {
      if (!compatible(blocks[a]!, blocks[b]!)) continue;
      out.push(Int32Array.from(blocks.keys(), (i) => (i === b ? a : i)));
      pairs += 1;
    }
  }
  const firstFit = (sameKey: (i: number) => string) => {
    const clusters: { members: string[]; key: string; label: number }[] = [];
    const labels = new Int32Array(n);
    blocks.forEach((block, i) => {
      const target = clusters.find((c) => c.key === sameKey(i) && compatible(c.members, block));
      if (target) { target.members.push(...block); labels[i] = target.label; } else {
        clusters.push({ members: [...block], key: sameKey(i), label: i });
        labels[i] = i;
      }
    });
    return labels;
  };
  out.push(firstFit(() => ''));
  const traits = characteristicsOf(problem);
  out.push(firstFit((i) => JSON.stringify([...new Set(blocks[i]!.flatMap((c) => traits.get(c)!))].sort())));
  const unitOf = new Map<string, number>();
  blocks.forEach((b, i) => b.forEach((c) => unitOf.set(c, i)));
  const merge = (pairsToMerge: [string, string][]) => {
    const clusters = new Map(blocks.map((b, i) => [i, [...b]]));
    const owner = new Map(unitOf);
    for (const [left, right] of pairsToMerge) {
      const a = owner.get(left)!;
      const b = owner.get(right)!;
      if (a === b || !compatible(clusters.get(a)!, clusters.get(b)!)) continue;
      for (const item of clusters.get(b)!) owner.set(item, a);
      clusters.get(a)!.push(...clusters.get(b)!);
      clusters.delete(b);
    }
    return Int32Array.from(blocks, (b) => owner.get(b[0]!)!);
  };
  const byWeight = <T extends { weight: number }>(items: readonly T[]) => [...items].sort((x, y) => y.weight - x.weight);
  out.push(merge(byWeight(problem.edges).filter((e) => e.mode === 'SYNC' && e.weight).map((e) => [e.source, e.target])));
  out.push(merge(byWeight(problem.stores).filter((s) => s.weight).flatMap((s) => s.members.slice(1).map((m) => [s.members[0]!, m] as [string, string]))));
  return out.map(normalizeLabels);
}
