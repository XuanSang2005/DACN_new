import {
  DISTRIBUTED_L1, L2_STYLES, STYLES, type Bundle, type L1Row, type L2Candidate, type QuantumChoice, type S2Row, type Style, type ThinEvidence,
} from './contract.js';
import { cellScore, type BuiltPool, type CharRow, type ScopeContext } from './evidence.js';
import { BOOK_ROWS, lambda, normName, pairKey, type Knowledge } from './knowledge.js';

// S1 hard gate, S2 book filter, L1 rank, L2 per quantum and the bundle score (report 3.2–3.6).
// Everything here is a pure function of the prepared scopes and the datasets. The L1 score has no
// structural fit term: stage 4.5 already grouped the components on edges, stores and must-links.

/** One quantum that gets an L2 recommendation. */
export interface PreparedQuantum {
  id: string;
  /** Weights by characteristic name, summing to 1. */
  weights: Record<string, number>;
  ctx: ScopeContext;
  /** S1.2: styles removed by an APPROVED deployment-unit constraint. */
  gateExcluded: Set<Style>;
  /** Internal ASYNC edge and a KEEP_SHARED store: the structure real EDA needs (report 3.2). */
  edaStructure: boolean;
  /** A local-transaction must-link with both ends inside the quantum. */
  atomic: boolean;
  pool: BuiltPool;
}

export interface Prepared {
  k: Knowledge;
  systemWeights: Record<string, number>;
  systemCtx: ScopeContext;
  systemPool: BuiltPool;
  l1Candidates: Style[];
  /** U_char per L1 candidate, ranked. */
  charRows: CharRow[];
  quanta: PreparedQuantum[];
  /** N_q = 1: L2 = L1 for the only quantum. */
  single: boolean;
  syncCrossing: number;
}

/** Project overrides from the L2-V review, keyed by `${l1}|${quantumId}`. */
export type Overrides = Map<string, { l2: Style; c: number; alternative: Style | null }>;

/** C overrides for one card, as scoreL2 takes them. */
export function overrideFor(overrides: Overrides, S: Style, quantumId: string): Map<Style, number> {
  const o = overrides.get(`${S}|${quantumId}`);
  return o ? new Map([[o.l2, o.c]]) : new Map();
}

export interface Settings { piRaw: number; mu: number }

// S1 ---------------------------------------------------------------------------------------------

/**
 * S1.1, the system styles to choose from. N_q > 1: the distributed styles that can hold several quanta. N_q = 1: one
 * quantum is one unit to deploy, so the styles that run on one node, by the distribution in style_features.csv; with
 * `distributed` every style (ADR 0021).
 */
export const l1Range = (nq: number, k: Pick<Knowledge, 'distributedStyles'>, distributed = false): Style[] =>
  nq > 1 ? [...DISTRIBUTED_L1] : STYLES.filter((s) => distributed || !k.distributedStyles.has(s));

// S2 ---------------------------------------------------------------------------------------------

/**
 * S2: F(s) = Σ w_c·cov_c·v_c / Σ w_c·cov_c over characteristics mapped to book rows (E10), where v_c
 * is the strength-weighted mean of (stars − 1)/4 over c's rows and cov_c = min(1, Σ strength).
 * Veto: 1★ on the strongest row of a must-have characteristic. Keep F ≥ F_max − δ, at least k_min;
 * advisory (vetoes only) when the weighted coverage is below cov_min.
 */
export function bookFilter(k: Knowledge, chars: { name: string; weight: number; mandatory: boolean }[], candidates: Style[]) {
  const mapped = chars
    .map((c) => ({ ...c, rows: k.charMap.get(normName(c.name)) ?? [] }))
    .filter((c) => c.rows.length > 0 && c.rows.every((r) => (BOOK_ROWS as readonly string[]).includes(r.row)));
  const covOf = (rows: { strength: number }[]) => Math.min(1, rows.reduce((s, r) => s + r.strength, 0));
  const coverage = mapped.reduce((s, c) => s + c.weight * covOf(c.rows), 0);
  const advisory = coverage < k.params.covMin;

  const rows: S2Row[] = candidates.map((style) => {
    const stars = k.book[style];
    let num = 0;
    let den = 0;
    let vetoedBy: string | null = null;
    for (const c of mapped) {
      const total = c.rows.reduce((s, r) => s + r.strength, 0);
      const v = c.rows.reduce((s, r) => s + r.strength * ((stars[r.row] ?? 3) - 1) / 4, 0) / total;
      const cov = covOf(c.rows);
      num += c.weight * cov * v;
      den += c.weight * cov;
      const strongest = [...c.rows].sort((a, b) => b.strength - a.strength)[0]!;
      if (c.mandatory && stars[strongest.row] === 1 && vetoedBy === null) vetoedBy = c.name;
    }
    return { style, fit: den > 0 ? num / den : 0.5, vetoedBy, kept: vetoedBy === null };
  });

  if (!advisory) {
    const alive = rows.filter((r) => r.kept).sort((a, b) => b.fit - a.fit || a.style.localeCompare(b.style));
    const best = alive[0]?.fit ?? 0;
    alive.forEach((r, i) => {
      r.kept = r.fit >= best - k.params.delta - 1e-12 || i < k.params.kMin;
    });
  }
  return { coverage, advisory, rows };
}

// L1 -------------------------------------------------------------------------------------------

/** U_L1 = U_char, ranked (ties: N, then id); flags LOW_EVIDENCE and TOSS_UP. */
export function rankL1(p: Prepared): L1Row[] {
  const P = p.k.params;
  const rows: L1Row[] = p.charRows.map((r) => ({
    style: r.style, rank: 0, uL1: r.u, n: r.n,
    flags: r.n < P.nMin - EPS ? ['LOW_EVIDENCE'] : [], contributions: r.contributions,
  }));
  rows.sort((a, b) => b.uL1 - a.uL1 || b.n - a.n || a.style.localeCompare(b.style));
  rows.forEach((r, i) => (r.rank = i + 1));
  const third = rows[2];
  const fourth = rows[3];
  if (third && fourth && third.uL1 - fourth.uL1 < lambda(P) * P.tossUpRaw) {
    third.flags.push('TOSS_UP');
    fourth.flags.push('TOSS_UP');
  }
  return rows;
}

/**
 * Level thresholds compare with this margin, so a value that is exactly on the threshold in theory
 * does not flip with float rounding: book-only evidence gives N = 2 exactly, but summing the weights
 * can give 1.9999999999999998 (the Python engine then raises LOW_EVIDENCE; see eval/style-parity.ts).
 */
const EPS = 1e-9;

// L2 -------------------------------------------------------------------------------------------

const roundKey = (x: number) => Math.round(x * 1e9) / 1e9;

const byFinal = (a: L2Candidate, b: L2Candidate) =>
  roundKey(b.final) - roundKey(a.final) || roundKey(b.fit) - roundKey(a.fit) || b.c - a.c || a.style.localeCompare(b.style);

/**
 * Scores every admissible L2 style for one quantum under system style S (report 3.5):
 * Fit = Σ_{c∉I} w·score(s,c) + Σ_{c∈I} w·max(score(S,c), score(s,c)); Final = Fit − π_β·(1 − C).
 * C < c_min excludes the style. `cFor` replaces C per style (L2-V project override, what-if on a card).
 */
export function scoreL2(p: Prepared, S: Style, q: PreparedQuantum, piRaw: number, cFor: ReadonlyMap<Style, number> = new Map()) {
  const P = p.k.params;
  const piBeta = lambda(P) * piRaw;
  const candidates: L2Candidate[] = [];
  const excluded: Style[] = [];
  for (const s of L2_STYLES) {
    if (q.gateExcluded.has(s)) {
      excluded.push(s);
      continue;
    }
    const overridden = cFor.has(s);
    const c = overridden ? cFor.get(s) : p.k.compat.get(pairKey(S, s));
    if (c === undefined || c < P.cMin) {
      excluded.push(s);
      continue;
    }
    let fit = 0;
    for (const [char, w] of Object.entries(q.pool.weights)) {
      let sc = cellScore(q.pool.pooled, s, char);
      // A distributed L1 already deploys, scales and isolates each quantum on its own.
      if (P.inherited.has(char)) sc = Math.max(sc, cellScore(p.systemPool.pooled, S, char));
      fit += w * sc;
    }
    candidates.push({ style: s, fit, c, final: fit - piBeta * (1 - c), cOverridden: overridden });
  }
  candidates.sort(byFinal);
  return { candidates, excluded };
}

export function chooseL2(p: Prepared, S: Style, q: PreparedQuantum, piRaw: number, overrides: Overrides): QuantumChoice {
  const P = p.k.params;
  const o = overrides.get(`${S}|${q.id}`);
  const { candidates, excluded } = scoreL2(p, S, q, piRaw, overrideFor(overrides, S, q.id));
  let best = candidates[0] ?? null;
  let forced = false;
  if (o?.alternative) {
    const alt = candidates.find((c) => c.style === o.alternative);
    if (alt) {
      best = alt;
      forced = true;
    }
  }
  const runnerUp = candidates.find((c) => c !== best) ?? null;
  const tied = best !== null && runnerUp !== null && !forced && best.final - runnerUp.final < lambda(P) * P.l2TossUpRaw;
  const flags = best ? [...(tied ? ['L2_TOSS_UP'] : []), ...choiceFlags(p, q, best)] : [];
  return { quantumId: q.id, best, runnerUp, candidates, excluded, forced, flags };
}

/** The flags of a quantum's style on its own, whatever it was chosen from: the same with one quantum as with several. */
function choiceFlags(p: Prepared, q: PreparedQuantum, best: L2Candidate): string[] {
  const P = p.k.params;
  const flags: string[] = [];
  if (best.c < P.weakCompat) flags.push('WEAK_COMPAT');
  if (best.fit < 0.5 + lambda(P) * (P.lowFitRaw - 0.5) - EPS) flags.push('LOW_FIT');
  if (best.style === 'event_driven' && !q.edaStructure) flags.push('L2_STYLE_UNSUPPORTED_BY_STRUCTURE');
  if (p.k.eventualStyles.has(best.style) && q.atomic) flags.push('EVENTUAL_ON_ATOMIC');
  return flags;
}

/** N_q = 1: the quantum takes the system style; Fit is that style's fit for the quantum, C = 1. No other L2 style to tie with. */
function singleChoice(p: Prepared, S: Style, q: PreparedQuantum): QuantumChoice {
  let fit = 0;
  for (const [char, w] of Object.entries(q.pool.weights)) fit += w * cellScore(q.pool.pooled, S, char);
  const best: L2Candidate = { style: S, fit, c: 1, final: fit, cOverridden: false };
  return { quantumId: q.id, best, runnerUp: null, candidates: [best], excluded: [], forced: false, flags: choiceFlags(p, q, best) };
}

// Bundles ----------------------------------------------------------------------------------------

/** Q = mean_q max Final; B = μ·U_L1 + (1 − μ)·Q; coherence = mean C; heterogeneity = distinct L2 styles. */
export function buildBundles(p: Prepared, settings: Settings, overrides: Overrides): { l1: L1Row[]; bundles: Bundle[] } {
  const l1 = rankL1(p);
  const bundles: Bundle[] = l1.slice(0, 3).map((row) => {
    const S = row.style;
    const quanta = p.quanta.map((q) => (p.single ? singleChoice(p, S, q) : chooseL2(p, S, q, settings.piRaw, overrides)));
    const chosen = quanta.flatMap((c) => (c.best ? [c.best] : []));
    const q = chosen.length ? chosen.reduce((s, c) => s + c.final, 0) / chosen.length : null;
    const flags: string[] = [];
    if (S === 'event_driven' && p.syncCrossing > 0) flags.push('SYNC_UNDER_EDA');
    return {
      id: '', rank: 0, l1: S, uL1: row.uL1, q,
      b: q === null ? row.uL1 : settings.mu * row.uL1 + (1 - settings.mu) * q,
      coherence: chosen.length ? chosen.reduce((s, c) => s + c.c, 0) / chosen.length : 1,
      distinctL2: new Set(chosen.map((c) => c.style)).size,
      quanta, flags,
    };
  });
  bundles.sort((a, b) => b.b - a.b || a.l1.localeCompare(b.l1));
  bundles.forEach((b, i) => {
    b.rank = i + 1;
    b.id = `B${i + 1}`;
  });
  return { l1, bundles };
}

/**
 * Below this gap in B the first bundle has no lead to recommend it by (STEP12-NO-CLEAR-WINNER). The 4.6 screen words
 * its headline by the same number, NO_WINNER in web/src/screens/12-style/lead.ts, which cannot import this one:
 * change both together.
 */
export const NO_WINNER = 0.01;

/** The bundles less than NO_WINNER below the first, the first included. `bundles` is ranked, as buildBundles returns it. */
export const closeToFirst = (bundles: readonly Bundle[]): Bundle[] => bundles.filter((b) => bundles[0]!.b - b.b < NO_WINNER - EPS);

/** The share of the system weight on characteristics the style itself is rated on: its own cell has evidence. */
export const ratedShare = (row: L1Row): number => row.contributions.reduce((sum, c) => (c.n > 0 ? sum + c.w : sum), 0);

/** Why the style of this row is no recommendation, when sources rate it on less than E25 of the weight (ADR 0021); null when they rate enough. */
export function thinEvidence(k: Knowledge, row: L1Row): ThinEvidence | null {
  const share = ratedShare(row);
  if (share >= k.params.ratedMin - EPS) return null;
  return { style: row.style, ratedShare: share, minShare: k.params.ratedMin, unrated: row.contributions.filter((c) => c.n === 0).map((c) => c.char) };
}

/** Share of the (π, μ) sweep (report 3.6) that keeps the bundle order. */
export function bundleOrderStability(p: Prepared, overrides: Overrides, order: Style[]): number | null {
  if (order.length < 2) return null;
  let same = 0;
  let total = 0;
  const { sweep } = p.k.params;
  for (const piRaw of sweep.piRaw) {
    for (const mu of sweep.mu) {
      const { bundles } = buildBundles(p, { piRaw, mu }, overrides);
      if (bundles.map((b) => b.l1).join() === order.join()) same++;
      total++;
    }
  }
  return Math.round((same / total) * 1000) / 1000;
}
