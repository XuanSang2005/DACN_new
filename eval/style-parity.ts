import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { StyleRecommendation } from '../src/steps/12-style/contract.js';
import { parseCsv } from '../src/core/csv.js';
import { ENGINE_CASE_IDS, ENGINE_MODEL_A_SOURCES, KNOWLEDGE_DIR, type Knowledge, loadKnowledge } from '../src/steps/12-style/knowledge.js';
import { recommendStyles } from '../src/steps/12-style/step.js';

// pnpm eval:style
// Benchmarks the TS style stage against its reference: the Python engine of the style report
// (l2_bundle.run, v0.13, run with η = 0 and the system weights as the mean of the quanta's: no S0, no
// structural fit), whose outputs on seeded random quantum profiles are stored in
// knowledge/style-selection/parity/cases.json. Reports agreement per level and the run time.
// No LLM, no database.

export interface ParityCase {
  id: string;
  input: unknown;
  expected: {
    l1: { style: string; n: number; uL1: number; lowEvidence: boolean }[];
    bundles: {
      l1: string; q: number; b: number; coherence: number; distinctL2: number;
      quanta: { quantumId: string; best: string; fit: number; c: number; final: number; runnerUp: string; runnerUpFinal: number; excluded: string[]; flags: string[] }[];
    }[];
  };
}

/** Flags both engines compute; the TS stage adds structure and interface flags the engine does not. */
const SHARED_FLAGS = new Set(['L2_TOSS_UP', 'WEAK_COMPAT', 'LOW_FIT']);
const TOL = 1e-9;
const LOW_EVIDENCE_N = 2;
const LOW_FIT = 0.5;
/** Engine LOW_EVIDENCE (N = 2) and LOW_FIT (Fit = 0.5) flags raised only by float rounding (not counted as differences). */
export const floatEdges = { count: 0 };

export const PARITY_FILE = fileURLToPath(new URL('../knowledge/style-selection/parity/cases.json', import.meta.url));
export const loadParityCases = (): ParityCase[] => JSON.parse(readFileSync(PARITY_FILE, 'utf8')).cases;

/** The fixture was computed on the v3 compatibility table; parity checks the math, so it keeps that table (the live table is v4). */
export const V3_COMPAT_FILE = fileURLToPath(new URL('../knowledge/style-selection/parity/style_compatibility_v3.csv', import.meta.url));
export const loadParityKnowledge = (): Knowledge => ({
  // the engine saw PC01-PC19 and the Model A rows of Al-Razgan et al. only
  ...loadKnowledge(KNOWLEDGE_DIR, { caseIds: ENGINE_CASE_IDS, modelASources: ENGINE_MODEL_A_SOURCES }),
  compat: new Map(parseCsv(readFileSync(V3_COMPAT_FILE, 'utf8')).map((r) => [`${r.system_style_L1}|${r.quantum_style_L2}`, Number(r.value)])),
});

/** Every difference between the TS result and the engine's, as one line each; empty when they agree. */
export function compareCase(rec: StyleRecommendation, exp: ParityCase['expected']): string[] {
  const diffs: string[] = [];
  const num = (what: string, a: number | null, b: number) => {
    if (a === null || Math.abs(a - b) > TOL) diffs.push(`${what}: ${a} vs ${b}`);
  };
  const order = (what: string, a: string[], b: string[]) => {
    if (a.join() !== b.join()) diffs.push(`${what}: ${a.join(' > ')} vs ${b.join(' > ')}`);
  };
  order('L1 order', rec.l1.map((r) => r.style), exp.l1.map((r) => r.style));
  for (const e of exp.l1) {
    const r = rec.l1.find((x) => x.style === e.style);
    if (!r) continue;
    num(`${e.style} N`, r.n, e.n);
    num(`${e.style} U_L1`, r.uL1, e.uL1);
    // Known engine edge: N = 2 in theory but 1.9999999999999998 after float sums, so the engine flags it.
    const onThreshold = Math.abs(e.n - LOW_EVIDENCE_N) < 1e-9;
    if (!onThreshold && r.flags.includes('LOW_EVIDENCE') !== e.lowEvidence) diffs.push(`${e.style} LOW_EVIDENCE differs`);
    if (onThreshold && e.lowEvidence) floatEdges.count++;
  }
  order('bundle order', rec.bundles.map((b) => b.l1), exp.bundles.map((b) => b.l1));
  for (const e of exp.bundles) {
    const b = rec.bundles.find((x) => x.l1 === e.l1);
    if (!b) continue;
    num(`${e.l1} Q`, b.q, e.q);
    num(`${e.l1} B`, b.b, e.b);
    num(`${e.l1} coherence`, b.coherence, e.coherence);
    if (b.distinctL2 !== e.distinctL2) diffs.push(`${e.l1} distinct L2: ${b.distinctL2} vs ${e.distinctL2}`);
    for (const eq of e.quanta) {
      const c = b.quanta.find((x) => x.quantumId === eq.quantumId);
      const at = `${e.l1}/${eq.quantumId}`;
      if (!c?.best) {
        diffs.push(`${at}: no choice`);
        continue;
      }
      if (c.best.style !== eq.best) diffs.push(`${at} best: ${c.best.style} vs ${eq.best}`);
      num(`${at} Fit`, c.best.fit, eq.fit);
      num(`${at} C`, c.best.c, eq.c);
      num(`${at} Final`, c.best.final, eq.final);
      if (c.runnerUp?.style !== eq.runnerUp) diffs.push(`${at} runner-up: ${c.runnerUp?.style} vs ${eq.runnerUp}`);
      num(`${at} runner-up Final`, c.runnerUp?.final ?? null, eq.runnerUpFinal);
      order(`${at} excluded`, [...c.excluded].sort(), eq.excluded);
      // Same float edge as N = 2: Fit = 0.5 in theory but 0.49999999999999994 after the engine's float sums.
      const fitOnThreshold = Math.abs(eq.fit - LOW_FIT) < 1e-9;
      if (fitOnThreshold && eq.flags.includes('LOW_FIT') && !c.flags.includes('LOW_FIT')) floatEdges.count++;
      const engineFlags = fitOnThreshold ? eq.flags.filter((f) => f !== 'LOW_FIT') : eq.flags;
      const ours = c.flags.filter((f) => SHARED_FLAGS.has(f) && !(fitOnThreshold && f === 'LOW_FIT')).sort();
      order(`${at} flags`, ours, engineFlags);
    }
  }
  return diffs;
}

function main(): number {
  const k = loadParityKnowledge();
  const cases = loadParityCases();
  const times: number[] = [];
  let agree = 0;
  let l1Same = 0;
  let bundleSame = 0;
  let choices = 0;
  let choicesSame = 0;
  for (const c of cases) {
    const t0 = performance.now();
    const result = recommendStyles(c.input, k);
    times.push(performance.now() - t0);
    const rec = result.recommendation!;
    const diffs = compareCase(rec, c.expected);
    if (diffs.length === 0) agree++;
    else console.log(`${c.id}: ${diffs.length} difference(s)\n  ${diffs.slice(0, 8).join('\n  ')}`);
    if (rec.l1.map((r) => r.style).join() === c.expected.l1.map((r) => r.style).join()) l1Same++;
    if (rec.bundles.map((b) => b.l1).join() === c.expected.bundles.map((b) => b.l1).join()) bundleSame++;
    for (const eb of c.expected.bundles) {
      for (const eq of eb.quanta) {
        choices++;
        const got = rec.bundles.find((b) => b.l1 === eb.l1)?.quanta.find((q) => q.quantumId === eq.quantumId)?.best?.style;
        if (got === eq.best) choicesSame++;
      }
    }
  }
  times.sort((a, b) => a - b);
  const pct = (x: number, n: number) => `${x}/${n} (${((100 * x) / n).toFixed(1)} %)`;
  const quanta = cases.map((c) => (c.input as { quanta: unknown[] }).quanta.length);
  console.log(`\nStyle stage parity with the Python engine — ${cases.length} seeded random profiles, ${Math.min(...quanta)}–${Math.max(...quanta)} quanta`);
  console.log(`  cases identical (to 1e-9)     ${pct(agree, cases.length)}`);
  console.log(`  same L1 order                 ${pct(l1Same, cases.length)}`);
  console.log(`  same bundle order             ${pct(bundleSame, cases.length)}`);
  console.log(`  same L2 choice per quantum    ${pct(choicesSame, choices)}`);
  console.log(`  engine flags raised by float rounding on a threshold (ignored): ${floatEdges.count}`);
  const q = (p: number) => times[Math.min(times.length - 1, Math.floor(p * times.length))]!.toFixed(1);
  console.log(`  time per run (incl. 9-setting sweep and cards): median ${q(0.5)} ms, p95 ${q(0.95)} ms, max ${q(1)} ms`);
  return agree === cases.length ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
