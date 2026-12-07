// Builds the style compatibility tables (v4) from their inputs in knowledge/style-selection/04_compatibility/.
//
//   pnpm compat:build            write the tables
//   pnpm compat:build --check    exit 1 when a committed table differs from what the inputs give
//
// Inputs (each row names its source):
//   style_features.csv        Abd-Allah (1996) s.6.3 Table 6 features per style, plus two extension features
//   table8.csv                Abd-Allah (1996) s.7.4.1 Table 8: bridging connector x feature -> mismatch numbers
//   bridging_connectors.csv   the connectors each style uses to reach a unit
//   mismatch_decisions.csv    per mismatch family, its grade across levels and at one level, with the reason
//   co_use_evidence.csv       published statements that two styles are used together at one level
//   parameters.csv (E19)      the value of each grade: the same four values as the review card answers
//
// Outputs:
//   style_compatibility.csv   C(U, L), directed: style L nested inside one unit of style U (cross-level)
//   style_pair_affinity.csv   A(s, t), symmetric: styles s and t combined at one level
//   compatibility_checks.json the checks behind every C(U, L), for the L2-V cards and stage 4.7
//   compatibility_v3_vs_v4.csv what changed in C against the v3 table (parity/style_compatibility_v3.csv)
//
// The rule: each check that fires has a grade; a cell takes the worst grade among them, and two or more
// independent `risky` families give `should_not`. Grades map to values through E19.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv } from '../src/core/csv.js';
import { STYLES, type Style } from '../src/steps/12-style/contract.js';
import { loadParams } from '../src/steps/12-style/knowledge.js';

export const COMPAT_DIR = fileURLToPath(new URL('../knowledge/style-selection/04_compatibility/', import.meta.url));
const KNOWLEDGE = fileURLToPath(new URL('../knowledge/style-selection/', import.meta.url));
const V3_FILE = fileURLToPath(new URL('../knowledge/style-selection/parity/style_compatibility_v3.csv', import.meta.url));

export const GRADES = ['fits_naturally', 'extra_effort', 'risky', 'should_not'] as const;
export type Grade = (typeof GRADES)[number];
const MONOLITHIC: readonly Style[] = ['layered', 'modular_monolith', 'pipeline', 'microkernel'];
const STATUS = 'DERIVED v4 (rule-built from Abd-Allah Table 8 and the decisions in mismatch_decisions.csv; grades are design choices; checked cell by cell against the cited sources, not validated by an outside expert)';

export interface Features {
  style: Style; dataTransfers: string[]; triggering: string; concurrency: string; distribution: string; layering: string; centralCoordinator: boolean;
}
export interface Decision { family: string; description: string; cross: Grade | 'n/a'; peer: Grade | 'n/a'; reasonCross: string; reasonPeer: string; question: string }
export interface Inputs {
  features: Map<Style, Features>;
  /** connector -> feature column -> mismatch numbers (Table 8). */
  table8: Map<string, Map<string, string[]>>;
  connectors: Map<Style, string[]>;
  decisions: Map<string, Decision>;
  evidence: Record<string, string>[];
  values: Record<Grade, number>;
}
export interface Check { id: string; family: string; via: string; question: string; status: 'pass' | 'note' | 'fail' | 'n/a'; answer: string; grade?: Grade }
export interface Cell { a: Style; b: Style; grade: Grade | 'same_style' | 'n/a'; value: number; checks: Check[] }

const read = (dir: string, f: string) => parseCsv(readFileSync(join(dir, f), 'utf8'));
const isStyle = (s: string): s is Style => (STYLES as readonly string[]).includes(s);

export function loadInputs(dir: string = COMPAT_DIR, knowledgeDir: string = KNOWLEDGE): Inputs {
  const features = new Map<Style, Features>();
  for (const r of read(dir, 'style_features.csv')) {
    if (!isStyle(r.style ?? '')) continue;
    features.set(r.style as Style, {
      style: r.style as Style, dataTransfers: (r.supported_data_transfers ?? '').split('+'), triggering: r.triggering_capability ?? '',
      concurrency: r.concurrency ?? '', distribution: r.distribution ?? '', layering: r.layering ?? '', centralCoordinator: r.ext_central_coordinator === 'yes',
    });
  }
  const table8 = new Map<string, Map<string, string[]>>();
  for (const r of read(dir, 'table8.csv')) {
    const cols = new Map<string, string[]>();
    for (const [k, v] of Object.entries(r)) if (k !== 'bridging_connector' && v) cols.set(k, v.split(';'));
    table8.set(r.bridging_connector ?? '', cols);
  }
  const connectors = new Map<Style, string[]>();
  for (const r of read(dir, 'bridging_connectors.csv')) if (isStyle(r.style ?? '')) connectors.set(r.style as Style, (r.bridging_connectors ?? '').split(';'));
  const decisions = new Map<string, Decision>();
  for (const r of read(dir, 'mismatch_decisions.csv')) {
    decisions.set(r.mismatch ?? '', {
      family: r.family ?? '', description: r.description ?? '', cross: r.cross_level as Grade | 'n/a', peer: r.peer as Grade | 'n/a',
      reasonCross: r.reason_cross ?? '', reasonPeer: r.reason_peer ?? '', question: r.question_for_architect ?? '',
    });
  }
  const p = loadParams(knowledgeDir);
  return { features, table8, connectors, decisions, evidence: read(dir, 'co_use_evidence.csv'), values: p.answerValues };
}

const pretty = (s: Style) => s.replace(/_/g, ' ');

/** Does mismatch n (a Table 8 number) fire when `from`'s connector reaches a unit of style `to`? */
function fires(n: string, from: Features, to: Features, mode: 'cross' | 'peer'): boolean {
  const remoteGap = (x: Features, y: Features) => (x.distribution === 'single_node' && y.distribution === 'multiple_nodes') || (x.distribution === 'multiple_nodes' && y.distribution === 'single_node');
  // `optional` triggering (microservices): units accept triggers when a triggering style is combined, but own no event system.
  const forbidsTriggers = (x: Features) => x.triggering === 'no' || x.triggering === 'N/A';
  switch (n) {
    case '15': return mode === 'cross' ? from.distribution === 'multiple_nodes' && to.distribution === 'single_node' : remoteGap(from, to);
    case '4': return to.layering === 'constrained';
    case '9': return forbidsTriggers(to);
    case '12': return !to.dataTransfers.includes('explicit_data_connectors') && !to.dataTransfers.includes('implicit_global_network');
    case '5': case '7': return to.triggering === 'yes' && from.triggering === 'yes';
    case '11': return !to.dataTransfers.includes('shared_data_variables');
    case '10': return !to.dataTransfers.includes('explicit_data_connectors');
    case '1': return from.concurrency === 'multi-threaded' || to.concurrency === 'multi-threaded';
    default: return false; // the N/A families (2, 3, 6, 8, 13, 14, 16) never fire at style level
  }
}

const SEVERITY = ['n/a', 'pass', 'note', 'fail'] as const;

/** The worst grade; two or more distinct families graded `risky` give `should_not`. */
function worst(checks: Check[]): Grade {
  const grades = checks.flatMap((c) => (c.grade ? [c.grade] : []));
  if (new Set(checks.filter((c) => c.grade === 'risky').map((c) => c.family)).size >= 2) return 'should_not';
  return grades.reduce<Grade>((w, g) => (GRADES.indexOf(g) > GRADES.indexOf(w) ? g : w), 'fits_naturally');
}

/** Table 8 checks for the connectors of `from` reaching `to`, one per family. */
function table8Checks(inp: Inputs, from: Style, to: Style, mode: 'cross' | 'peer', U: Style, L: Style): Check[] {
  const f = inp.features.get(from)!, t = inp.features.get(to)!;
  const byFamily = new Map<string, Check>();
  for (const connector of inp.connectors.get(from) ?? []) {
    for (const [col, numbers] of inp.table8.get(connector) ?? []) {
      for (const n of numbers) {
        const d = inp.decisions.get(n);
        if (!d) throw new Error(`mismatch_decisions.csv has no row for Table 8 mismatch ${n}`);
        const grade = mode === 'cross' ? d.cross : d.peer;
        const via = `${connector} x ${col}`;
        const question = d.question.replace(/\{U\}/g, pretty(U)).replace(/\{L\}/g, pretty(L));
        const reason = mode === 'cross' ? d.reasonCross : d.reasonPeer;
        const next: Check = grade === 'n/a'
          ? { id: d.family, family: d.family, via, question: d.description, status: 'n/a', answer: `Not used at style level: ${reason}` }
          : !fires(n, f, t, mode)
            ? { id: d.family, family: d.family, via, question, status: 'pass', answer: 'No' }
            : grade === 'fits_naturally'
              ? { id: d.family, family: d.family, via, question, status: 'note', answer: `Yes, handled by design: ${reason}`, grade }
              : { id: d.family, family: d.family, via, question, status: 'fail', answer: `Yes: ${reason}`, grade };
        const prev = byFamily.get(d.family);
        const vias = prev ? prev.via.split('; ') : [];
        const merged = vias.includes(via) ? vias.join('; ') : [...vias, via].join('; ');
        if (!prev || SEVERITY.indexOf(next.status) > SEVERITY.indexOf(prev.status)) byFamily.set(d.family, { ...next, via: merged });
        else prev.via = merged;
      }
    }
  }
  return [...byFamily.values()];
}

function supplementary(inp: Inputs, id: 'D1' | 'G1', on: boolean, mode: 'cross' | 'peer', U: Style, L: Style): Check {
  const d = inp.decisions.get(id)!;
  const grade = (mode === 'cross' ? d.cross : d.peer) as Grade;
  const question = d.question.replace(/\{U\}/g, pretty(U)).replace(/\{L\}/g, pretty(L));
  const reason = mode === 'cross' ? d.reasonCross : d.reasonPeer;
  return on
    ? { id, family: id, via: 'supplementary (not in Table 8)', question, status: 'fail', answer: `Yes: ${reason}`, grade }
    : { id, family: id, via: 'supplementary (not in Table 8)', question, status: 'pass', answer: 'No' };
}

function graded(a: Style, b: Style, checks: Check[], values: Inputs['values']): Cell {
  const grade = worst(checks);
  return { a, b, grade, value: values[grade], checks };
}

/** C(U, L): style L inside one unit of style U. */
export function crossCell(inp: Inputs, U: Style, L: Style): Cell {
  if (U === L) return { a: U, b: L, grade: 'same_style', value: 1, checks: [] };
  if (MONOLITHIC.includes(U)) return { a: U, b: L, grade: 'n/a', value: 0, checks: [] }; // R0: a monolithic upper is the last level
  const u = inp.features.get(U)!, l = inp.features.get(L)!;
  const checks = table8Checks(inp, U, L, 'cross', U, L);
  checks.push(supplementary(inp, 'D1', u.distribution === 'multiple_nodes' && l.distribution === 'multiple_nodes', 'cross', U, L));
  checks.push(supplementary(inp, 'G1', l.centralCoordinator, 'cross', U, L));
  return graded(U, L, checks, inp.values);
}

/** A(s, t): s and t combined at one level; both directions of the group operation are checked. */
export function peerCell(inp: Inputs, s: Style, t: Style): Cell {
  if (s === t) return { a: s, b: t, grade: 'same_style', value: 1, checks: [] };
  const checks = [
    ...table8Checks(inp, s, t, 'peer', s, t).map((c) => ({ ...c, id: `${c.id} ${s}->${t}` })),
    ...table8Checks(inp, t, s, 'peer', t, s).map((c) => ({ ...c, id: `${c.id} ${t}->${s}` })),
    supplementary(inp, 'G1', inp.features.get(s)!.centralCoordinator !== inp.features.get(t)!.centralCoordinator, 'peer', s, t),
  ];
  return graded(s, t, checks, inp.values);
}

const csvField = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const csvLine = (fields: (string | number)[]) => fields.map(csvField).join(',');
const fired = (c: Cell) => c.checks.filter((k) => k.status === 'fail');
const why = (c: Cell) => (fired(c).length ? fired(c).map((k) => `${k.id} (${k.grade}): ${k.answer.replace(/^Yes: /, '')}`).join(' | ') : c.grade === 'same_style' ? 'same style' : c.grade === 'n/a' ? 'a monolithic style is the last level: nothing is nested inside it' : 'no conflict found');
const SOURCES = 'Abd-Allah (1996) Table 6, Table 8 and s.7.4.1; Garlan & Shaw (1994) s.3.8; connectors per style: bridging_connectors.csv; D1/G1: mismatch_decisions.csv';

export interface Built { cross: Cell[]; peer: Cell[]; files: Record<string, string> }

export function build(inp: Inputs = loadInputs(), v3File: string = V3_FILE): Built {
  const cross = STYLES.flatMap((U) => STYLES.map((L) => crossCell(inp, U, L)));
  const pairs: [Style, Style][] = [];
  const sorted = [...STYLES].sort();
  sorted.forEach((s, i) => sorted.slice(i).forEach((t) => pairs.push([s, t])));
  const peer = pairs.map(([s, t]) => peerCell(inp, s, t));

  const support = new Set(read(COMPAT_DIR, 'source_support.csv').map((r) => `${r.system_style_L1}|${r.quantum_style_L2}`));
  const compat = [csvLine(['system_style_L1', 'quantum_style_L2', 'value', 'level', 'rules_fired', 'why', 'flags', 'sources', 'status', 'practice_evidence'])];
  for (const c of cross) {
    const notes = c.checks.filter((k) => k.status === 'note').map((k) => k.id);
    compat.push(csvLine([c.a, c.b, c.value, c.grade, fired(c).map((k) => k.id).join(';') || (c.grade === 'n/a' ? 'R0' : 'none'), why(c), notes.join(';'),
      c.grade === 'n/a' ? 'R0 (design rule)' : SOURCES, c.grade === 'n/a' ? 'DESIGN RULE' : STATUS, support.has(`${c.a}|${c.b}`) ? 'source_support.csv' : '']));
  }
  const evidence = (s: Style, t: Style) => inp.evidence.filter((e) => (e.style_a === s && e.style_b === t) || (e.style_a === t && e.style_b === s))
    .map((e) => `${e.source}, ${e.locator} [${e.access}]`).join(' | ');
  const affinity = [csvLine(['style_a', 'style_b', 'value', 'level', 'rules_fired', 'why', 'co_use_evidence', 'sources', 'status'])];
  for (const c of peer) affinity.push(csvLine([c.a, c.b, c.value, c.grade, fired(c).map((k) => k.id).join(';') || 'none', why(c), evidence(c.a, c.b) || 'none found (see the search log)', SOURCES, STATUS]));

  const checks: Record<string, { C: number; level: string; checks: Check[] }> = {};
  for (const c of cross) if (c.grade !== 'n/a' && c.grade !== 'same_style') checks[`${c.a}|${c.b}`] = { C: c.value, level: c.grade, checks: c.checks.map(({ grade: _g, ...k }) => k) };

  const v3 = new Map(parseCsv(readFileSync(v3File, 'utf8')).map((r) => [`${r.system_style_L1}|${r.quantum_style_L2}`, r]));
  const diff = [csvLine(['system_style_L1', 'quantum_style_L2', 'v3_value', 'v3_rules', 'v4_value', 'v4_level', 'v4_rules', 'change'])];
  for (const c of cross) {
    const old = v3.get(`${c.a}|${c.b}`);
    const v4rules = fired(c).map((k) => k.id).join(';') || 'none';
    const change = !old ? 'new row' : Number(old.value) === c.value ? 'same value' : Number(old.value) < c.value ? 'raised' : 'lowered';
    if (old || c.grade !== 'n/a') diff.push(csvLine([c.a, c.b, old?.value ?? '', old?.rules_fired ?? '', c.value, c.grade, v4rules, change]));
  }
  return {
    cross, peer,
    files: {
      'style_compatibility.csv': compat.join('\r\n') + '\r\n',
      'style_pair_affinity.csv': affinity.join('\n') + '\n',
      'compatibility_checks.json': JSON.stringify(checks, null, 1) + '\n',
      'compatibility_v3_vs_v4.csv': diff.join('\n') + '\n',
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { files } = build();
  const check = process.argv.includes('--check');
  let stale = 0;
  for (const [name, text] of Object.entries(files)) {
    const path = join(COMPAT_DIR, name);
    if (check) {
      let old = '';
      try { old = readFileSync(path, 'utf8'); } catch { /* missing counts as stale */ }
      if (old !== text) { stale++; console.log(`STALE ${name}`); }
    } else writeFileSync(path, text);
  }
  if (check) { console.log(stale ? `${stale} table(s) differ from their inputs` : 'compatibility tables match their inputs'); process.exit(stale ? 1 : 0); }
  console.log(`wrote ${Object.keys(files).join(', ')}`);
}
