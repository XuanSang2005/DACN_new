import {
  type Acceptability, AXIS_KEYS, type AxisVector, type Candidate, type CostDriver, type HardConstraint, type Preferences, type QuantumProblem,
  type Ranking, type ScoreBounds, type Vector, type Violation,
} from './contract.js';

// The five cost axes of a fixed partition, hard constraints, ranking and Pareto order
// (Studio `quantum_tradeoff.py`). Everything here works on whole partitions; the incremental
// version used by the enumeration lives in engine.ts and must agree with `evaluate`.

/** Plain code-unit order, as Python's `sorted` on str for BMP text (never `localeCompare`). */
export const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const weightsOf = (p: Preferences): Vector => [p.sync, p.data, p.asyncSeam, p.characteristics, p.characteristics];
export const scoreOf = (v: readonly number[], p: Preferences): number => {
  const w = weightsOf(p);
  return v[0]! * w[0] + v[1]! * w[1] + v[2]! * w[2] + v[3]! * w[3] + v[4]! * w[4];
};

/** Studio `hard_constraints`: KEEP_APART pairs, then local-transaction edges, then KEEP_SHARED stores with ≥ 2 members. */
export function hardConstraints(problem: QuantumProblem): HardConstraint[] {
  return [
    ...problem.keepApart.map((r, index) => ({ kind: 'KEEP_APART' as const, index, components: [r.left, r.right], basis: r.basis })),
    ...problem.edges.flatMap((e, index) => e.localTransaction
      ? [{ kind: 'LOCAL_TRANSACTION' as const, index, components: [e.source, e.target], basis: e.basis }] : []),
    ...problem.stores.flatMap((s, index) => s.policy === 'KEEP_SHARED' && s.members.length > 1
      ? [{ kind: 'KEEP_SHARED' as const, index, components: [...s.members], basis: s.basis }] : []),
  ];
}

export const violatedBy = (rule: HardConstraint, where: ReadonlyMap<string, number>): boolean => {
  const together = new Set(rule.components.map((c) => where.get(c))).size === 1;
  return rule.kind === 'KEEP_APART' ? together : !together;
};

/** component → 1-based group number in `groups` order (Studio `group_index`). */
export function groupIndex(groups: readonly (readonly string[])[]): Map<string, number> {
  const where = new Map<string, number>();
  groups.forEach((g, i) => g.forEach((c) => where.set(c, i + 1)));
  return where;
}

/** The characteristic a label names: `"<characteristic> · <id>"` without its id; a label without one is its own characteristic. */
export const characteristicOf = (label: string): string => label.split(' · ')[0]!;

/** Component → characteristic names: distinct labels with the `" · <id>"` suffix dropped, sorted (Studio `characteristics_of`). */
export function characteristicsOf(problem: QuantumProblem): Map<string, string[]> {
  return new Map(problem.components.map((c) => [c.id, [...new Set((problem.labels[c.id] ?? []).map(characteristicOf))].sort(cmp)]));
}

/**
 * Studio `_cost_drivers`, in its order: edges, stores, spread characteristics (sorted), mixed groups (by number). Spread
 * and mix count characteristics, where Studio counts whole labels: two needs of Security are one characteristic
 * (ADR 0019). The subject of those drivers names the labels behind them.
 */
export function costDrivers(problem: QuantumProblem, groups: readonly (readonly string[])[]): CostDriver[] {
  const where = groupIndex(groups);
  const at = (c: string) => where.get(c)!;
  const out: CostDriver[] = [];
  for (const e of problem.edges) {
    const quanta = [...new Set([at(e.source), at(e.target)])];
    const crosses = quanta.length > 1;
    if (!e.weight) continue;
    const subject = `${e.source} → ${e.target}`;
    if (e.mode === 'SYNC' && crosses) out.push({ axis: 0, subject, components: [e.source, e.target], quanta, units: e.weight });
    if (e.mode === 'ASYNC' && !crosses) out.push({ axis: 2, subject, components: [e.source, e.target], quanta, units: e.weight });
  }
  for (const s of problem.stores) {
    const quanta = [...new Set(s.members.map(at))].sort((a, b) => a - b);
    if (quanta.length > 1 && s.weight) out.push({ axis: 1, subject: s.name, components: [...s.members], quanta, units: s.weight * (quanta.length - 1) });
  }
  const traits = characteristicsOf(problem);
  const locations = new Map<string, Set<number>>();
  const byGroup = new Map<number, Set<string>>();
  for (const [c, names] of traits) {
    for (const name of names) {
      if (!locations.has(name)) locations.set(name, new Set());
      locations.get(name)!.add(at(c));
      if (!byGroup.has(at(c))) byGroup.set(at(c), new Set());
      byGroup.get(at(c))!.add(name);
    }
  }
  const labelsOf = (members: readonly string[], names: ReadonlySet<string>) =>
    [...new Set(members.flatMap((c) => (problem.labels[c] ?? []).filter((l) => names.has(characteristicOf(l)))))].sort(cmp).join(', ');
  for (const name of [...locations.keys()].sort(cmp)) {
    const quanta = [...locations.get(name)!].sort((a, b) => a - b);
    if (quanta.length > 1) {
      const members = [...traits].filter(([, names]) => names.includes(name)).map(([c]) => c);
      out.push({ axis: 3, subject: labelsOf(members, new Set([name])), components: members, quanta, units: quanta.length - 1 });
    }
  }
  for (const g of [...byGroup.keys()].sort((a, b) => a - b)) {
    const names = byGroup.get(g)!;
    if (names.size > 1) out.push({ axis: 4, subject: labelsOf(groups[g - 1]!, names), components: [...groups[g - 1]!], quanta: [g], units: names.size - 1 });
  }
  return out;
}

export function vectorOf(drivers: readonly CostDriver[]): Vector {
  const v: Vector = [0, 0, 0, 0, 0];
  for (const d of drivers) v[d.axis] = v[d.axis]! + d.units;
  return v;
}

export const isFeasible = (rules: readonly HardConstraint[], groups: readonly (readonly string[])[]): boolean => {
  const where = groupIndex(groups);
  return !rules.some((r) => violatedBy(r, where));
};

export function makeCandidate(problem: QuantumProblem, id: string, groups: string[][], prefs: Preferences): Candidate {
  const drivers = costDrivers(problem, groups);
  const vector = vectorOf(drivers);
  return { id, groups, vector, score: scoreOf(vector, prefs), k: groups.length, drivers };
}

/** Studio `score_bounds`: each UNKNOWN edge adds `[0, weight·sync]` when cut and `[0, weight·asyncSeam]` when kept together. */
export function scoreBounds(problem: QuantumProblem, groups: readonly (readonly string[])[], prefs: Preferences): ScoreBounds {
  const where = groupIndex(groups);
  const score = scoreOf(vectorOf(costDrivers(problem, groups)), prefs);
  let lower = score;
  let upper = score;
  let unresolved = 0;
  for (const e of problem.edges) {
    if (e.mode !== 'UNKNOWN') continue;
    unresolved += 1;
    const crosses = where.get(e.source) !== where.get(e.target);
    const costs = [e.weight * (crosses ? prefs.sync : 0), e.weight * (crosses ? 0 : prefs.asyncSeam)];
    lower += Math.min(...costs);
    upper += Math.max(...costs);
  }
  return { lower, upper, unresolvedEdges: unresolved, conditionalEdges: 0 };
}

/** Studio `ranking_key` without the id: SYNC_FIRST (f0, f2, J, k), CHARACTERISTIC_FIRST (f3, f4, J, k), WEIGHTED (J, k). */
export function rankPrefix(v: readonly number[], k: number, prefs: Preferences, ranking: Ranking): number[] {
  const j = scoreOf(v, prefs);
  if (ranking === 'SYNC_FIRST') return [v[0]!, v[2]!, j, k];
  if (ranking === 'CHARACTERISTIC_FIRST') return [v[3]!, v[4]!, j, k];
  return [j, k];
}

export function compareNumbers(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

/** Full `ranking_key` order; ids compare as plain strings (`"P1000" < "P999"`, `"LLM-…" < "P…"`, `"X-…"` last). */
export function rankingOrder(prefs: Preferences, ranking: Ranking) {
  return (a: Pick<Candidate, 'vector' | 'k' | 'id'>, b: Pick<Candidate, 'vector' | 'k' | 'id'>): number =>
    compareNumbers(rankPrefix(a.vector, a.k, prefs, ranking), rankPrefix(b.vector, b.k, prefs, ranking)) || cmp(a.id, b.id);
}

/** `a ≤ b` on every axis and `a ≠ b`. */
export const dominates = (a: readonly number[], b: readonly number[]): boolean => {
  let strict = false;
  for (let i = 0; i < 5; i++) {
    if (a[i]! > b[i]!) return false;
    if (a[i]! < b[i]!) strict = true;
  }
  return strict;
};

/** Candidates whose vector no other candidate strictly dominates, in input order (ties all stay). */
export function paretoFilter<T extends { vector: readonly number[] }>(items: readonly T[]): T[] {
  const vectors = [...new Map(items.map((i) => [i.vector.join(','), i.vector])).values()];
  const kept = new Set(vectors.filter((v) => !vectors.some((o) => dominates(o, v))).map((v) => v.join(',')));
  return items.filter((i) => kept.has(i.vector.join(',')));
}

/** Studio `quantum_count.canonical` / `group_key` / CP-SAT `partition()`: members string-sorted, groups sorted by first member. */
export const canonicalGroups = (groups: readonly (readonly string[])[]): string[][] =>
  groups.filter((g) => g.length).map((g) => [...g].sort(cmp)).sort((a, b) => cmp(a[0]!, b[0]!));

/** Studio `canonical_groups` (LLM partitions): members in component input order, groups by first member's input order. */
export function inputOrderGroups(problem: QuantumProblem, groups: readonly (readonly string[])[]): string[][] {
  const order = new Map(problem.components.map((c, i) => [c.id, i]));
  const at = (c: string) => order.get(c) ?? Number.MAX_SAFE_INTEGER;
  return groups.map((g) => [...g].sort((a, b) => at(a) - at(b))).sort((a, b) => at(a[0]!) - at(b[0]!));
}

export const groupKey = (groups: readonly (readonly string[])[]): string => JSON.stringify(canonicalGroups(groups));

export const axisVector = (v: readonly number[]): AxisVector =>
  Object.fromEntries(AXIS_KEYS.map((key, i) => [key, v[i]!])) as AxisVector;
export const axisTuple = (v: AxisVector): Vector => AXIS_KEYS.map((key) => v[key]) as Vector;

/** Shape problems of a partition (Studio `verify_partition` blocking order): missing, unknown, repeated components, an empty group. */
export function shapeIssues(problem: QuantumProblem, groups: readonly (readonly string[])[]): string[] {
  const ids = problem.components.map((c) => c.id);
  const flat = groups.flat();
  const present = new Set(flat);
  const known = new Set(ids);
  const issues: string[] = [];
  const missing = [...known].filter((c) => !present.has(c)).sort(cmp);
  if (missing.length) issues.push(`Missing components: ${missing.join(', ')}`);
  const unknown = [...present].filter((c) => !known.has(c)).sort(cmp);
  if (unknown.length) issues.push(`Unknown components: ${unknown.join(', ')}`);
  const counts = new Map<string, number>();
  for (const c of flat) counts.set(c, (counts.get(c) ?? 0) + 1);
  const repeated = [...counts].filter(([, n]) => n > 1).map(([c]) => c).sort(cmp);
  if (repeated.length) issues.push(`Components in more than one quantum: ${repeated.join(', ')}`);
  if (groups.some((g) => !g.length)) issues.push('A quantum is empty.');
  return issues;
}

export const ruleText = (rule: HardConstraint, basisLength = 160): string =>
  `Breaks hard constraint ${rule.kind}: ${rule.components.join(', ')} · ${rule.basis.slice(0, basisLength)}`;

// ---------------------------------------------------------------- ids above 8 components

/** Streaming FNV-1a 64-bit over bytes, in two 32-bit halves (no BigInt). */
export class Fnv64 {
  hi = 0xcbf29ce4;
  lo = 0x84222325;
  byte(b: number): void {
    const lo = (this.lo ^ b) >>> 0;
    const t = lo * 0x1b3;
    const carry = Math.floor(t / 4294967296);
    this.hi = (this.hi * 0x1b3 + carry + ((lo << 8) >>> 0)) >>> 0;
    this.lo = t >>> 0;
  }
  bytes(bs: Uint8Array): void { for (let i = 0; i < bs.length; i++) this.byte(bs[i]!); }
  hex(): string { return this.hi.toString(16).padStart(8, '0') + this.lo.toString(16).padStart(8, '0'); }
}

const utf8 = new TextEncoder();

/**
 * Id of a partition found above 8 components: `X-` + the 16 hex digits of FNV-1a 64 over the UTF-8 bytes
 * of `JSON.stringify(canonicalGroups(groups))` (no spaces, e.g. `[["A","B"],["C"]]`). Deterministic and
 * independent of the search, so ties under `ranking_key` break the same way in every run.
 */
export function candidateId(groups: readonly (readonly string[])[]): string {
  const h = new Fnv64();
  h.bytes(utf8.encode(JSON.stringify(canonicalGroups(groups))));
  return `X-${h.hex()}`;
}

// ---------------------------------------------------------------- acceptability and tax (revised Pareto)

/** Tax per unit of an UNACCEPTABLE violation: larger than any weighted score of a realistic problem, so it sorts last. */
export const UNACCEPTABLE_TAX = 1000;

/** Components joined by dependencies of the given modes, local transactions or KEEP_SHARED stores; members and groups in input order. */
function coupled(problem: QuantumProblem, modes: readonly string[]): string[][] {
  const parent = new Map(problem.components.map((c) => [c.id, c.id]));
  const root = (x: string): string => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)!)!);
      x = parent.get(x)!;
    }
    return x;
  };
  const join = (a: string, b: string) => { if (parent.has(a) && parent.has(b)) parent.set(root(b), root(a)); };
  for (const e of problem.edges) if (modes.includes(e.mode) || e.localTransaction) join(e.source, e.target);
  for (const r of hardConstraints(problem)) if (r.kind !== 'KEEP_APART') for (const c of r.components.slice(1)) join(r.components[0]!, c);
  const groups = new Map<string, string[]>();
  for (const c of problem.components) {
    const r = root(c.id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(c.id);
  }
  return [...groups.values()];
}

/** SYNC clusters: components joined by SYNC edges, local transactions or KEEP_SHARED stores; members and groups in input order. */
export const syncClusters = (problem: QuantumProblem): string[][] => coupled(problem, ['SYNC']);

/** Cautious clusters: SYNC clusters further joined by dependencies of UNKNOWN mode (the count guard's second cap, ADR 0006 point 5). */
export const cautiousClusters = (problem: QuantumProblem): string[][] => coupled(problem, ['SYNC', 'UNKNOWN']);

/** The characteristic sets a cluster carries (a component without characteristics adds none), as sorted keys. */
export function clusterSets(cluster: readonly string[], traits: ReadonlyMap<string, readonly string[]>): string[] {
  return [...new Set(cluster.map((c) => (traits.get(c) ?? []).join(', ')).filter(Boolean))].sort(cmp);
}

/**
 * Acceptability of one partition and its tax. UNACCEPTABLE: a SYNC dependency across quanta (SYNC_CUT), or one
 * quantum holding SYNC clusters with different characteristic sets that nothing inside it joins (AVOIDABLE_MIX:
 * putting them apart cuts no SYNC and no further UNKNOWN dependency). Each unit costs UNACCEPTABLE_TAX. Acceptable
 * but taxed: a dependency of UNKNOWN mode across quanta (UNKNOWN_CUT, weight × sync weight, as if it were SYNC).
 * Notes without tax (already in the score): FORCED_MIX (SYNC joins the sets), UNKNOWN_MIX (the sets are joined inside
 * the quantum only by dependencies of UNKNOWN mode: splitting them would cut one, which the count guard refuses as
 * a basis for a split, so the mix is not avoidable until the mode is known), ASYNC_KEPT.
 */
export function acceptability(problem: QuantumProblem, groups: readonly (readonly string[])[], prefs: Preferences, score?: number): Acceptability {
  const where = groupIndex(groups);
  const traits = characteristicsOf(problem);
  const clusters = syncClusters(problem);
  const clusterOf = new Map(clusters.flatMap((cl, i) => cl.map((c) => [c, i] as const)));
  const out: Violation[] = [];
  const add = (v: Omit<Violation, 'unacceptable'>, unacceptable: boolean) => out.push({ ...v, unacceptable });
  const braces = (keys: Iterable<string>) => [...keys].map((k) => `{${k}}`).join(' + ');
  for (const e of problem.edges) {
    const a = where.get(e.source)!;
    const b = where.get(e.target)!;
    const units = Math.max(e.weight, 1);
    if (a !== b && e.mode === 'SYNC') add({ kind: 'SYNC_CUT', subject: e.id, components: [e.source, e.target], quanta: [a, b], units, tax: units * UNACCEPTABLE_TAX }, true);
    if (a !== b && e.mode === 'UNKNOWN') add({ kind: 'UNKNOWN_CUT', subject: e.id, components: [e.source, e.target], quanta: [a, b], units, tax: units * prefs.sync }, false);
    if (a === b && e.mode === 'ASYNC' && clusterOf.get(e.source) !== clusterOf.get(e.target)) {
      add({ kind: 'ASYNC_KEPT', subject: e.id, components: [e.source, e.target], quanta: [a], units: 1, tax: 0 }, false);
    }
  }
  groups.forEach((g, i) => {
    const quantum = i + 1;
    const present = [...new Set(g.map((c) => clusterOf.get(c)!))].sort((x, y) => x - y);
    // Islands: the SYNC clusters of this quantum joined by dependencies of UNKNOWN mode kept inside it.
    const island = new Map(present.map((ci) => [ci, ci]));
    const root = (ci: number): number => (island.get(ci) === ci ? ci : root(island.get(ci)!));
    for (const e of problem.edges) {
      if (e.mode !== 'UNKNOWN' || where.get(e.source) !== quantum || where.get(e.target) !== quantum) continue;
      const [first, second] = [root(clusterOf.get(e.source)!), root(clusterOf.get(e.target)!)].sort((x, y) => x - y) as [number, number];
      island.set(second, first);
    }
    const parts = new Map<number, string[][]>();
    for (const ci of present) {
      const inside = clusters[ci]!.filter((c) => where.get(c) === quantum);
      const sets = clusterSets(inside, traits);
      if (sets.length > 1) add({ kind: 'FORCED_MIX', subject: braces(sets), components: inside, quanta: [quantum], units: sets.length - 1, tax: 0 }, false);
      parts.set(root(ci), [...(parts.get(root(ci)) ?? []), inside]);
    }
    const keyed = new Map<string, string[]>();
    for (const inside of parts.values()) {
      const members = inside.flat();
      const key = clusterSets(members, traits).join(' | ');
      if (!key) continue;
      const own = new Set(inside.map((cl) => clusterSets(cl, traits).join(' | ')).filter(Boolean));
      if (own.size > 1) add({ kind: 'UNKNOWN_MIX', subject: braces(own), components: members, quanta: [quantum], units: own.size - 1, tax: 0 }, false);
      keyed.set(key, [...(keyed.get(key) ?? []), ...members]);
    }
    if (keyed.size > 1) {
      const units = keyed.size - 1;
      add({ kind: 'AVOIDABLE_MIX', subject: braces(keyed.keys()), components: [...keyed.values()].flat(), quanta: [quantum], units, tax: units * UNACCEPTABLE_TAX }, true);
    }
  });
  const tax = out.reduce((sum, v) => sum + v.tax, 0);
  const base = score ?? scoreOf(vectorOf(costDrivers(problem, groups)), prefs);
  return { acceptable: !out.some((v) => v.unacceptable), tax, taxedScore: base + tax, violations: out };
}

/**
 * Revised ranking key: acceptable first, then the ranking's prefix with the weighted score replaced by the taxed
 * score (SYNC_FIRST: f0, f2, J+tax, k; CHARACTERISTIC_FIRST: f3, f4, J+tax, k; WEIGHTED: J+tax, k).
 */
export function taxedKey(v: readonly number[], k: number, a: Acceptability, ranking: Ranking): number[] {
  const head = a.acceptable ? 0 : 1;
  if (ranking === 'SYNC_FIRST') return [head, v[0]!, v[2]!, a.taxedScore, k];
  if (ranking === 'CHARACTERISTIC_FIRST') return [head, v[3]!, v[4]!, a.taxedScore, k];
  return [head, a.taxedScore, k];
}

/** Revised Pareto dominance: the five axes plus the tax (an UNKNOWN cut is a cost the five axes do not see). */
export function dominatesTaxed(a: { vector: readonly number[]; tax: number }, b: { vector: readonly number[]; tax: number }): boolean {
  const x = [...a.vector, a.tax];
  const y = [...b.vector, b.tax];
  return x.every((n, i) => n <= y[i]!) && x.some((n, i) => n < y[i]!);
}
