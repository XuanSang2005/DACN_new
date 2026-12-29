import { L2_STYLES, STYLES, type CombinationPlan, type LevelNode, type LevelScope, type Style, type StyleCombination } from './contract.js';
import { cellScore, type Pool } from './evidence.js';
import { lambda, pairKey, type Knowledge } from './knowledge.js';

// Style combinations per level (ADR 0011). Each level picks a combination of 1..K_max styles that are
// used together (e.g. microservices + event_driven), not one style. The search starts at the system
// (level 1), goes down to each quantum (level 2) and, while the chosen combination is distributed,
// into the deployment units below it, until a level is atomic (single-node styles only) or the
// deepest level E24 is reached. One combination never mixes the two tiers, and a lower combination
// must also fit the one above it.
//
// How member scores, pair affinities and cross-level values become one number is not settled yet
// (items 5 and 7 of the 06/12 review): it sits behind CombinationScorer so a sourced formula and
// table replace the defaults without touching the search.

/** The formula pieces of the combination score. Every value is in [0, 1]. */
export interface CombinationScorer {
  /** Score of the combination on one characteristic, from the scores of its members. */
  aggregate(memberScores: number[]): number;
  /** Intra-level fit of two styles used together at one level; undefined when there is no data. */
  pairAffinity(a: Style, b: Style): number | undefined;
  /** Intra-level fit of the whole combination from its pair affinities (none for one style). */
  cohesion(pairs: number[]): number;
  /** Inter-level fit of one style above and one style below; undefined when there is no data. */
  crossPair(upper: Style, lower: Style): number | undefined;
  /** Inter-level fit of the two combinations from their pair values. */
  cross(pairs: number[]): number;
}

/**
 * OWA aggregation (Yager 1988) with orness α ∈ [0, 1], as the convex mix of the max, mean and min OWA
 * operators: α ≥ 0.5 gives (2α − 1)·max + (2 − 2α)·mean, α < 0.5 gives (1 − 2α)·min + 2α·mean. A convex
 * mix of OWA weight vectors is an OWA weight vector, and orness is linear in the weights, so the
 * operator's orness is exactly α: 1 = max, 0.5 = mean, 0 = min.
 */
export function owa(xs: readonly number[], alpha: number): number {
  if (xs.length === 0) return 0.5;
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  return alpha >= 0.5
    ? (2 * alpha - 1) * Math.max(...xs) + (2 - 2 * alpha) * mean
    : (1 - 2 * alpha) * Math.min(...xs) + 2 * alpha * mean;
}

/**
 * Defaults: design choices, not validated by any study yet (formulas §12). Aggregate = OWA with orness
 * E24 `combo_orness`: 1 means each characteristic is carried by the member best at it, 0.5 the mean of
 * the members; the value is to be calibrated on real systems. Cohesion and cross = min: one mismatched
 * pair is enough to cause the trouble (Abd-Allah 1996). Pair affinity reads style_pair_affinity.csv;
 * without it, min(C(a,b), C(b,a)) of the nesting table stands in.
 */
export function defaultScorer(k: Knowledge): CombinationScorer {
  const min = (xs: number[]) => (xs.length ? Math.min(...xs) : 1);
  return {
    aggregate: (xs) => owa(xs, k.params.comboOrness),
    pairAffinity: (a, b) => {
      if (k.pairAffinity) return k.pairAffinity.get(pairKey(a, b));
      const both = [k.compat.get(pairKey(a, b)), k.compat.get(pairKey(b, a))].filter((x): x is number => x !== undefined);
      return both.length ? Math.min(...both) : undefined;
    },
    cohesion: min,
    crossPair: (upper, lower) => k.compat.get(pairKey(upper, lower)),
    cross: min,
  };
}

/** One scope a level is chosen for: its weights and pooled evidence. */
export interface CombinationScope {
  id: string;
  weights: Record<string, number>;
  pooled: Pool;
  /** Styles S1 removes from this scope: by an approved constraint (S1.2), or for the system of one quantum the distributed ones. */
  excluded: ReadonlySet<Style>;
}

export interface CombinationInput {
  system: CombinationScope;
  quanta: CombinationScope[];
  /** Styles vetoed for the system (S2 veto); never used at any level. */
  vetoed: ReadonlySet<Style>;
}

/** Every subset of `styles` with 1..maxSize members, each sorted by id. */
export function subsets(styles: readonly Style[], maxSize: number): Style[][] {
  const sorted = [...styles].sort();
  const out: Style[][] = [];
  const walk = (start: number, acc: Style[]) => {
    if (acc.length > 0) out.push([...acc]);
    if (acc.length === maxSize) return;
    for (let i = start; i < sorted.length; i++) walk(i + 1, [...acc, sorted[i]!]);
  };
  walk(0, []);
  return out;
}

const pairsOf = <T>(xs: readonly T[]): [T, T][] => xs.flatMap((a, i) => xs.slice(i + 1).map((b) => [a, b] as [T, T]));

interface Upper { styles: Style[]; scope: CombinationScope }

/**
 * Scores one combination for one scope. Null when it is not admissible: a pair without data, a pair or
 * the cross value below c_min. Characteristics in E11 (inherited) keep the upper level's score when it
 * is higher, as in L2.
 */
export function scoreCombination(k: Knowledge, scorer: CombinationScorer, styles: Style[], scope: CombinationScope, upper: Upper | null): StyleCombination | null {
  const P = k.params;
  const piBeta = lambda(P) * P.piRaw;
  const affinities: number[] = [];
  for (const [a, b] of pairsOf(styles)) {
    const v = scorer.pairAffinity(a, b);
    if (v === undefined || v < P.cMin) return null;
    affinities.push(v);
  }
  const cohesion = scorer.cohesion(affinities);
  let cross = 1;
  if (upper) {
    const pairs: number[] = [];
    for (const u of upper.styles) {
      for (const l of styles) {
        const v = scorer.crossPair(u, l);
        if (v === undefined) return null;
        pairs.push(v);
      }
    }
    cross = scorer.cross(pairs);
    if (cross < P.cMin) return null;
  }
  let fit = 0;
  const servedBy: StyleCombination['servedBy'] = [];
  for (const [char, w] of Object.entries(scope.weights)) {
    const scores = styles.map((s) => cellScore(scope.pooled, s, char));
    let sc = scorer.aggregate(scores);
    let by = styles[scores.indexOf(Math.max(...scores))]!;
    if (upper && P.inherited.has(char)) {
      const up = upper.styles.map((s) => cellScore(upper.scope.pooled, s, char));
      const u = scorer.aggregate(up);
      if (u > sc) {
        sc = u;
        by = upper.styles[up.indexOf(Math.max(...up))]!;
      }
    }
    fit += w * sc;
    servedBy.push({ char, w, style: by, score: sc });
  }
  servedBy.sort((a, b) => b.w - a.w || a.char.localeCompare(b.char));
  const final = fit - piBeta * (1 - cohesion) - piBeta * (1 - cross) - P.comboSizePenalty * (styles.length - 1);
  return { styles, fit, cohesion, cross, final, servedBy };
}

const round = (x: number) => Math.round(x * 1e9) / 1e9;
const byFinal = (a: StyleCombination, b: StyleCombination) =>
  round(b.final) - round(a.final) || a.styles.length - b.styles.length || a.styles.join().localeCompare(b.styles.join());

/**
 * One combination mixes styles of one tier: all distributed (how units of this scope are split and
 * talk) or all atomic (how one unit is built inside). An atomic style next to a distributed one
 * describes the level below, so it is chosen there.
 */
export const oneTier = (k: Knowledge, styles: readonly Style[]): boolean =>
  styles.every((s) => k.distributedStyles.has(s)) || styles.every((s) => !k.distributedStyles.has(s));

/** All admissible combinations for a scope, best first. */
export function rankCombinations(k: Knowledge, scorer: CombinationScorer, candidates: readonly Style[], scope: CombinationScope, upper: Upper | null, distributedOnly: boolean): StyleCombination[] {
  return subsets(candidates, k.params.comboMaxSize)
    .filter((c) => oneTier(k, c) && (!distributedOnly || k.distributedStyles.has(c[0]!)))
    .flatMap((c) => scoreCombination(k, scorer, c, scope, upper) ?? [])
    .sort(byFinal);
}

const ALTERNATIVES = 3;

/** Candidates below level 1: no microservices inside a quantum (S1), nothing vetoed or excluded; atomic only at the deepest level. */
function lowerCandidates(k: Knowledge, input: CombinationInput, scope: CombinationScope, level: number): Style[] {
  return L2_STYLES.filter((s) => !input.vetoed.has(s) && !scope.excluded.has(s) && (level < k.params.comboMaxDepth || !k.distributedStyles.has(s)));
}

/** Chooses the best combination for `scope` under `upper` and descends while it is distributed. */
function descend(k: Knowledge, scorer: CombinationScorer, input: CombinationInput, scope: CombinationScope, level: number, kind: LevelScope, scopeId: string, upper: Upper): LevelNode {
  const ranked = rankCombinations(k, scorer, lowerCandidates(k, input, scope, level), scope, upper, false);
  const chosen = ranked[0] ?? null;
  const node: LevelNode = { level, scope: kind, scopeId, chosen, alternatives: ranked.slice(1, 1 + ALTERNATIVES), stop: null, children: [] };
  return expand(k, scorer, input, node, scope);
}

/** Adds the unit level under a node whose combination is distributed, or records why the descent stops. */
function expand(k: Knowledge, scorer: CombinationScorer, input: CombinationInput, node: LevelNode, scope: CombinationScope): LevelNode {
  if (!node.chosen) node.stop = 'no_combination';
  else if (!k.distributedStyles.has(node.chosen.styles[0]!)) node.stop = 'atomic';
  else if (node.level >= k.params.comboMaxDepth) node.stop = 'max_depth';
  else {
    const unitId = `${scope.id}/unit`;
    node.children.push(descend(k, scorer, input, scope, node.level + 1, 'unit', unitId, { styles: node.chosen.styles, scope }));
  }
  return node;
}

/** Mean Final along a quantum's path (the node and the single chain of unit levels below it). */
export function pathScore(node: LevelNode): number | null {
  const finals: number[] = [];
  for (let n: LevelNode | undefined = node; n; n = n.children[0]) if (n.chosen) finals.push(n.chosen.final);
  return finals.length ? finals.reduce((a, b) => a + b, 0) / finals.length : null;
}

/**
 * Searches the combination plans: the top `top` level-1 combinations, each with the best combination
 * per quantum and per unit level below it. With more than one quantum, level 1 needs a distributed
 * style (S1). With one quantum, the quantum is the system: its combination is level 1, and under a
 * distributed one, which S1 then leaves in only for a reason, the descent goes straight to the unit level.
 */
export function searchCombinations(k: Knowledge, input: CombinationInput, scorer: CombinationScorer = defaultScorer(k), top = 3): CombinationPlan[] {
  const multi = input.quanta.length > 1;
  const level1 = rankCombinations(k, scorer, STYLES.filter((s) => !input.vetoed.has(s) && !input.system.excluded.has(s)), input.system, null, multi);
  const mu = k.params.mu;
  const plans = level1.slice(0, top).map((chosen, i) => {
    const alternatives = level1.filter((c) => c !== chosen).slice(0, ALTERNATIVES);
    const root: LevelNode = { level: 1, scope: 'system', scopeId: 'system', chosen, alternatives, stop: null, children: [] };
    if (multi) {
      root.children = input.quanta.map((q) => descend(k, scorer, input, q, 2, 'quantum', q.id, { styles: chosen.styles, scope: input.system }));
    } else {
      expand(k, scorer, input, root, input.quanta[0] ?? input.system);
    }
    const paths = (multi ? root.children : root.children.slice(0, 1)).map(pathScore).filter((x): x is number => x !== null);
    const q = paths.length ? paths.reduce((a, b) => a + b, 0) / paths.length : null;
    return { id: '', rank: i + 1, b: q === null ? chosen.final : mu * chosen.final + (1 - mu) * q, root };
  });
  plans.sort((a, b) => round(b.b) - round(a.b) || a.rank - b.rank);
  plans.forEach((p, i) => {
    p.rank = i + 1;
    p.id = `P${i + 1}`;
  });
  return plans;
}

/** Every node of a plan, depth first. */
export function nodesOf(node: LevelNode): LevelNode[] {
  return [node, ...node.children.flatMap(nodesOf)];
}
