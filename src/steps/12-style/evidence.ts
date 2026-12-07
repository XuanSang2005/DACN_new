import type { Contribution, Style } from './contract.js';
import { canon, type Item, type Knowledge } from './knowledge.js';

// S3: Beta pooling of the evidence per (style, characteristic), report 3.4.
//   score(s,c) = (Σ m·x + α) / (Σ m + 2α)       Beta Reputation System (Jøsang & Ismail 2002)
//   U(s) = Σ_c w_c·score(s,c),  N(s) = Σ_c w_c·Σ m
// Sources: book (m = 2), Model A (2/1/3), practice cases (≤ 0.5, scaled by similarity to the scope),
// practice guidelines (0.5·conf, only when their machine condition holds on the scope's facts).

const CONF: Record<string, number> = { high: 1, medium: 0.6, low: 0.3 };
const SKIP_CASE_STYLES = new Set(['monolith_unspecified', 'unspecified', 'n/a', '']);
const SKIP_OUTCOMES = new Set(['claimed', 'not_extracted']);
const CASE_FEATURES: [string, string][] = [['workflow_shape', 'ctx_workflow_shape'], ['team_scale', 'ctx_team_scale'], ['data_topology', 'ctx_data_topology_after']];
/** "weight(a)+weight(b) high": not fixed by the spec; the engine's proposed default. */
const HIGH_WEIGHT = 0.4;

/** Facts the guidelines read: `q.*` (the scope), `org.*` and `system.*`. */
export interface ScopeContext {
  q: Record<string, unknown>;
  org: Record<string, unknown>;
  system: Record<string, unknown>;
}

export const EMPTY_CONTEXT: ScopeContext = { q: {}, org: {}, system: {} };

export function canonWeights(weights: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [c, w] of Object.entries(weights)) {
    for (const [cc, share] of canon(c)) out[cc] = (out[cc] ?? 0) + w * share;
  }
  return out;
}

const isMissing = (v: unknown): boolean => v === undefined || v === null || v === '' || v === 'unknown';

/** sim(q, case): mean of the share of known context features that match and the Jaccard of characteristics vs drivers. */
export function caseSimilarity(c: Record<string, string>, q: Record<string, unknown>, qChars: Set<string>): number {
  const parts: number[] = [];
  const known = CASE_FEATURES.filter(([k]) => !isMissing(q[k]));
  if (known.length > 0) {
    let hits = 0;
    for (const [k, col] of known) {
      const v = q[k];
      const values = Array.isArray(v) ? v : [v];
      if (values.includes(c[col])) hits++;
    }
    parts.push(hits / known.length);
  }
  const drivers = new Set((c.drivers ?? '').split(';').filter(Boolean).flatMap((d) => canon(d).map(([cc]) => cc)));
  if (qChars.size > 0 && drivers.size > 0) {
    const inter = [...qChars].filter((x) => drivers.has(x)).length;
    const union = new Set([...qChars, ...drivers]).size;
    parts.push(inter / union);
  }
  return parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : 0;
}

function caseItems(k: Knowledge, q: Record<string, unknown>, qChars: Set<string>, styles: Set<string>): Item[] {
  const out: Item[] = [];
  for (const c of k.cases) {
    if (SKIP_OUTCOMES.has(c.outcome ?? '')) continue;
    const sim = caseSimilarity(c, q, qChars);
    const m = k.params.mCaseMax * (CONF[c.source_confidence ?? ''] ?? 0) * (CONF[c.label_confidence ?? ''] ?? 0) * sim;
    if (m <= 0) continue;
    const lists: [string, string, number][] = [[c.style_to_norm ?? '', c.improved ?? '', 1], [c.style_to_norm ?? '', c.degraded ?? '', 0]];
    // A revert or consolidation counts against the style left behind, on the drivers of the decision.
    if (c.decision_type === 'revert' || c.decision_type === 'consolidate') lists.push([c.style_from_norm ?? '', c.drivers ?? '', 0]);
    for (const [style, chars, x] of lists) {
      if (SKIP_CASE_STYLES.has(style) || !styles.has(style)) continue;
      for (const ch of chars.split(';').filter(Boolean)) {
        for (const [cc, share] of canon(ch)) out.push({ source: 'case', ref: c.case_id ?? '', style: style as Style, char: cc, x, m: m * share });
      }
    }
  }
  return out;
}

class Unknown extends Error {}

function lookup(path: string, ctx: ScopeContext): unknown {
  let cur: unknown = ctx;
  for (const part of path.split('.')) {
    if (typeof cur !== 'object' || cur === null || Array.isArray(cur)) throw new Unknown(path);
    const next = (cur as Record<string, unknown>)[part];
    if (next === undefined || next === null || next === 'unknown') throw new Unknown(path);
    cur = next;
  }
  return cur;
}

function literal(tok: string): unknown {
  const t = tok.trim();
  if (t === 'true' || t === 'false') return t === 'true';
  return t !== '' && !Number.isNaN(Number(t)) ? Number(t) : t;
}

function evalClause(clause: string, ctx: ScopeContext, weights: Record<string, number>): boolean {
  const c = clause.trim();
  let m = /^((?:weight\([a-z_]+\)\s*\+?\s*)+)\s*high$/.exec(c);
  if (m) {
    const names = [...m[1]!.matchAll(/weight\(([a-z_]+)\)/g)].map((x) => x[1]!);
    const cw = canonWeights(weights);
    const chars = new Set(names.flatMap((n) => canon(n).map(([cc]) => cc)));
    return [...chars].reduce((sum, cc) => sum + (cw[cc] ?? 0), 0) >= HIGH_WEIGHT;
  }
  m = /^([\w.]+)\s+in\s+\{([^}]*)\}$/.exec(c);
  if (m) return m[2]!.split(',').map((v) => v.trim()).includes(lookup(m[1]!, ctx) as string);
  m = /^([\w.]+)\s+includes\s+(\w+)$/.exec(c);
  if (m) {
    const v = lookup(m[1]!, ctx);
    return (Array.isArray(v) ? v : [v]).includes(m[2]);
  }
  m = /^([\w.]+)\s*(==|!=|>=|<=|>|<)\s*(\S+)$/.exec(c);
  if (m) {
    const lhs = lookup(m[1]!, ctx);
    const rhs = literal(m[3]!);
    const op = m[2]!;
    if (Array.isArray(lhs) && op === '==') return lhs.includes(rhs);
    switch (op) {
      case '==': return lhs === rhs;
      case '!=': return lhs !== rhs;
      case '>=': return (lhs as number) >= (rhs as number);
      case '<=': return (lhs as number) <= (rhs as number);
      case '>': return (lhs as number) > (rhs as number);
      default: return (lhs as number) < (rhs as number);
    }
  }
  m = /^([\w.]+)\s+(high|low|medium)$/.exec(c);
  if (m) return lookup(m[1]!, ctx) === m[2];
  throw new Unknown(`unparsed: ${c}`);
}

function evalCondition(cond: string, ctx: ScopeContext, weights: Record<string, number>): boolean {
  return cond.split(/\s+AND\s+/).every((clause) => evalClause(clause, ctx, weights));
}

export interface GuidelineWarning { rule: string; style: string; text: string }
export interface GuidelineSkipped { rule: string; style: string; missing: string }

function guidelineItems(k: Knowledge, ctx: ScopeContext, weights: Record<string, number>, styles: Set<string>) {
  const items: Item[] = [];
  const warnings: GuidelineWarning[] = [];
  const notEvaluated: GuidelineSkipped[] = [];
  for (const g of k.guidelines) {
    const style = g.style ?? '';
    if (g.polarity === 'bias_warning' || !styles.has(style)) continue;
    let fires: boolean;
    try {
      fires = evalCondition(g.condition_machine ?? '', ctx, weights);
    } catch (e) {
      if (!(e instanceof Unknown)) throw e;
      notEvaluated.push({ rule: g.rule_id ?? '', style, missing: e.message });
      continue;
    }
    if (!fires) continue;
    if (g.polarity === 'precondition') {
      warnings.push({ rule: g.rule_id ?? '', style, text: g.statement ?? '' });
      continue;
    }
    const x = g.polarity === 'favor' ? 1 : 0;
    const m = k.params.mGuideline * (CONF[g.source_confidence ?? ''] ?? 0);
    for (const ch of (g.affected_characteristics ?? '').split(';').filter(Boolean)) {
      for (const [cc, share] of canon(ch)) items.push({ source: 'guideline', ref: g.rule_id ?? '', style: style as Style, char: cc, x, m: m * share });
    }
  }
  return { items, warnings, notEvaluated };
}

export interface Cell { score: number; n: number; items: Item[] }
export type Pool = Map<string, Cell>;
const cellKey = (style: string, char: string) => `${style}|${char}`;

export function pool(items: Item[], alpha: number): Pool {
  const acc = new Map<string, Item[]>();
  for (const it of items) {
    const key = cellKey(it.style, it.char);
    acc.set(key, [...(acc.get(key) ?? []), it]);
  }
  const out: Pool = new Map();
  for (const [key, its] of acc) {
    const r = its.reduce((s, i) => s + i.m * i.x, 0);
    const n = its.reduce((s, i) => s + i.m, 0);
    out.set(key, { score: (r + alpha) / (n + 2 * alpha), n, items: its });
  }
  return out;
}

/** Score of one cell; no evidence gives the prior mean 1/2. */
export const cellScore = (p: Pool, style: string, char: string): number => p.get(cellKey(style, char))?.score ?? 0.5;

export interface BuiltPool { pooled: Pool; weights: Record<string, number>; warnings: GuidelineWarning[]; notEvaluated: GuidelineSkipped[] }

export type SourceName = Item['source'];

/** Pools every evidence item for one scope (the system or one quantum). */
export function buildPool(k: Knowledge, weights: Record<string, number>, ctx: ScopeContext, sources?: Set<SourceName>): BuiltPool {
  const w = canonWeights(weights);
  const styles = new Set<string>(k.staticItems.map((i) => i.style));
  const g = guidelineItems(k, ctx, weights, styles);
  let items = [...k.staticItems, ...caseItems(k, ctx.q, new Set(Object.keys(w)), styles), ...g.items];
  if (sources) items = items.filter((i) => sources.has(i.source));
  return { pooled: pool(items, k.params.alpha), weights: w, warnings: g.warnings, notEvaluated: g.notEvaluated };
}

export function utility(p: Pool, style: string, weights: Record<string, number>): { u: number; n: number; contributions: Contribution[] } {
  let u = 0;
  let n = 0;
  const contributions: Contribution[] = [];
  for (const [c, w] of Object.entries(weights)) {
    const cell = p.get(cellKey(style, c));
    const score = cell?.score ?? 0.5;
    const mass = cell?.n ?? 0;
    u += w * score;
    n += w * mass;
    contributions.push({
      char: c, w, score: round(score, 4), n: round(mass, 3),
      sources: cell ? [...new Set(cell.items.map((i) => `${i.source}:${i.ref}`))].sort() : [],
    });
  }
  contributions.sort((a, b) => b.w * b.score - a.w * a.score);
  return { u, n, contributions };
}

export interface CharRow { style: Style; u: number; n: number; contributions: Contribution[] }

/** Ranks styles by U_char (ties: N, then id). */
export function rankByCharacteristics(k: Knowledge, weights: Record<string, number>, ctx: ScopeContext, candidates: readonly Style[], sources?: Set<SourceName>) {
  const built = buildPool(k, weights, ctx, sources);
  const rows: CharRow[] = candidates.map((style) => ({ style, ...utility(built.pooled, style, built.weights) }));
  rows.sort((a, b) => b.u - a.u || b.n - a.n || a.style.localeCompare(b.style));
  return { rows, built };
}

/** Kendall τ over styles scored by both rankings; pairs tied in either are skipped. */
export function kendallTau(a: Map<string, number>, b: Map<string, number>): number | null {
  const common = [...a.keys()].filter((s) => b.has(s));
  let conc = 0;
  let disc = 0;
  for (let i = 0; i < common.length; i++) {
    for (let j = i + 1; j < common.length; j++) {
      const x = common[i]!;
      const y = common[j]!;
      const d = (a.get(x)! - a.get(y)!) * (b.get(x)! - b.get(y)!);
      if (d > 1e-12) conc++;
      if (d < -1e-12) disc++;
    }
  }
  const total = conc + disc;
  return total ? round((conc - disc) / total, 3) : null;
}

export const round = (x: number, digits: number): number => {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
};
