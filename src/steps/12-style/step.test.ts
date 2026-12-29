import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { QualityKind } from '../../contracts/characteristics.js';
import { parseCsv } from '../../core/csv.js';
import { DISTRIBUTED_L1, L2_STYLES, STYLES, type Style, type StyleRecommendation } from './contract.js';
import { buildPool, EMPTY_CONTEXT } from './evidence.js';
import { BOOK_SOURCE_ID, canon, ENGINE_CASE_IDS, ENGINE_MODEL_A_SOURCES, KNOWLEDGE_DIR, knownCharacteristic, lambda, loadKnowledge, loadParams, PARAM_KEYS } from './knowledge.js';
import { NO_WINNER } from './rank.js';
import { RULES } from './rules.js';
import { decide, recommendationHash, recommendStyles } from './step.js';
import { defaultScorer, nodesOf, oneTier, owa, rankCombinations, searchCombinations, subsets, type CombinationInput } from './combine.js';
import type { Knowledge } from './knowledge.js';

// Gold: the report §5 worked example, as computed by the stage's Python engine (Beta scale, v0.13) with η = 0 and the
// system weights as the mean of the quanta's (no S0, no structural fit), stored in knowledge/style-selection/worked-example/
// by `parity_oracle.py <engine dir> --worked-example`.

// The worked example and the numbers below come from the Python engine, which saw practice cases PC01-PC19 and one Model A source only.
const k = loadKnowledge(KNOWLEDGE_DIR, { caseIds: ENGINE_CASE_IDS, modelASources: ENGINE_MODEL_A_SOURCES });
// The worked example and the parity fixture were computed by the Python engine on the v3 compatibility table.
// They check the math, so they keep that table (parity/style_compatibility_v3.csv); the live table is v4.
const kV3 = { ...k, compat: new Map(parseCsv(readFileSync(join(KNOWLEDGE_DIR, 'parity', 'style_compatibility_v3.csv'), 'utf8'))
  .map((r) => [`${r.system_style_L1}|${r.quantum_style_L2}`, Number(r.value)])) };
const WE = join(KNOWLEDGE_DIR, 'worked-example');
const workedExample = JSON.parse(readFileSync(join(WE, 'quanta.json'), 'utf8'));
const gold = (name: string) => parseCsv(readFileSync(join(WE, name), 'utf8'));
const QUANTUM_ID: Record<string, string> = { 'Q1 Catalog/Search': 'Q1', 'Q2 Order/Payment': 'Q2', 'Q3 Notification': 'Q3', 'Q4 Reporting/ETL': 'Q4' };

const run = (input: unknown = workedExample, review?: unknown, knowledge = k) => {
  const result = recommendStyles(input, knowledge, review);
  expect(result.ok).toBe(true);
  return { ...result, rec: result.recommendation as StyleRecommendation };
};

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/** A system of one quantum; `reason` ranks the distributed styles too (ADR 0021). */
const oneQuantum = (weights: Record<string, number>, reason?: string, id = 'one') => ({
  system: { id },
  quanta: [{ id: 'Q1', characteristics: Object.entries(weights).map(([name, weight]) => ({ name, weight })) }],
  ...(reason === undefined ? {} : { distributed: { reason } }),
});

describe('practice cases', () => {
  const live = loadKnowledge();
  const quotes = parseCsv(readFileSync(join(KNOWLEDGE_DIR, '03_practices', 'practice_case_quotes.csv'), 'utf8'));

  it('loads every case live; the engine fixtures keep PC01-PC19', () => {
    expect(live.cases.length).toBeGreaterThan(k.cases.length);
    expect(k.cases.map((c) => c.case_id)).toEqual([...ENGINE_CASE_IDS]);
  });

  it('backs every improved / degraded rating of a quoted case with a quote', () => {
    const quoted = new Set(quotes.map((q) => q.case_id));
    for (const c of live.cases.filter((x) => quoted.has(x.case_id ?? ''))) {
      for (const [col, dir] of [['improved', 'improved'], ['degraded', 'degraded']] as const) {
        for (const ch of (c[col] ?? '').split(';').filter(Boolean)) {
          const hit = quotes.some((q) => q.case_id === c.case_id && q.style === c.style_to_norm && q.characteristic === ch && (q.direction ?? '').startsWith(dir) && q.quote !== '');
          expect(hit, `${c.case_id} ${col} ${ch}`).toBe(true);
        }
      }
    }
  });

  it('service products add ratings no earlier source had, such as observability for service_based', () => {
    expect(knownCharacteristic(k, 'observability', ['service_based'])).toBe(false);
    expect(knownCharacteristic(live, 'observability', ['service_based'])).toBe(true);
  });
});

describe('knowledge', () => {
  it('reads the expert parameters on the star scale and converts π to the Beta scale', () => {
    expect(lambda(k.params)).toBe(0.5);
    expect(k.params.piRaw).toBe(0.25);
    expect(k.params.answerValues).toEqual({ fits_naturally: 1, extra_effort: 0.7, risky: 0.45, should_not: 0.1 });
    expect([...k.params.inherited]).toContain('fault_tolerance');
    expect(k.compat.get('microservices|orchestration_soa')).toBe(0.1); // v4: D1 + G1, two risky families
  });

  it('reads every parameter from parameters.csv, one value per row, including the sweep', () => {
    const rows = parseCsv(readFileSync(join(KNOWLEDGE_DIR, 'parameters.csv'), 'utf8'));
    expect(new Set(rows.map((r) => r.key))).toEqual(new Set(PARAM_KEYS));
    expect(k.params.sweep).toEqual({ piRaw: [0.15, 0.25, 0.4], mu: [0.3, 0.5, 0.7] });
    expect(k.params.mModelA).toEqual({ EXTRACTED: 2, DERIVED: 1, MEASURED: 3 });
  });

  it('refuses a parameters.csv with a missing key or a value that is not a number', () => {
    const text = readFileSync(join(KNOWLEDGE_DIR, 'parameters.csv'), 'utf8');
    const write = (body: string) => {
      const dir = mkdtempSync(join(tmpdir(), 'style-params-'));
      writeFileSync(join(dir, 'parameters.csv'), body);
      return dir;
    };
    expect(() => loadParams(write(text.split('\n').filter((l) => !l.startsWith('E12,pi,')).join('\n')))).toThrow(/missing pi/);
    expect(() => loadParams(write(text.replace('E14,mu,0.5,', 'E14,mu,half,')))).toThrow(/mu is not a number/);
  });

  it('keeps parameters.csv in line with the description in expert_parameters.csv', () => {
    // A default must appear in the `default` column and a sweep value in `allowed_or_example`, as a whole
    // number or word: 0.3 does not match 0.35, and a default does not match a value only listed as allowed.
    const prose = new Map(parseCsv(readFileSync(join(KNOWLEDGE_DIR, 'expert_parameters.csv'), 'utf8')).map((r) => [r.id, r]));
    const tokens = (text: string) => new Set(text.split(/[^A-Za-z0-9_.]+|\.(?!\d)/).filter(Boolean).flatMap((t) => [t, String(Number(t))]));
    const drift = parseCsv(readFileSync(join(KNOWLEDGE_DIR, 'parameters.csv'), 'utf8'))
      .filter((r) => {
        const row = prose.get(r.id);
        const text = (r.key ?? '').startsWith('sweep_') ? row?.allowed_or_example : row?.default;
        return !tokens(text ?? '').has(String(Number.isFinite(Number(r.value)) ? Number(r.value) : r.value));
      })
      .map((r) => `${r.id} ${r.key}=${r.value}`);
    expect(drift).toEqual([]);
  });

  it('knows a characteristic when some source rates it for the styles in question', () => {
    expect(['scalability', 'Fault tolerance', 'maintainability', 'cost', 'evolvability'].filter((n) => !knownCharacteristic(k, n, DISTRIBUTED_L1))).toEqual([]);
    expect(['data_integrity', 'privacy', 'auditability', 'interoperability', 'deployment', 'other'].filter((n) => knownCharacteristic(k, n, STYLES))).toEqual([]);
    // Model A rates security for pipeline, layered and orchestration_soa only: an L2 choice, not an L1 one.
    expect(knownCharacteristic(k, 'security', DISTRIBUTED_L1)).toBe(false);
    expect(knownCharacteristic(k, 'security', L2_STYLES)).toBe(true);
  });

  it('does not take a row of char_map.csv for a rating: that file feeds the S2 filter, not the L1 and L2 scores', () => {
    const onlyMapped = ['recoverability', 'capacity', 'installability', 'adaptability'];
    expect(onlyMapped.filter((n) => !k.charMap.has(n))).toEqual([]);
    expect(onlyMapped.filter((n) => knownCharacteristic(k, n, STYLES))).toEqual([]);
  });

  it('has a source that scores every step 6 quality it calls rated, and names the others', () => {
    // The live data, as a run uses it. `scored`: some style has evidence for it in a scope with this quality alone.
    const live = loadKnowledge();
    const qualities = QualityKind.options;
    const scored = (name: string) => {
      const { pooled } = buildPool(live, { [name]: 1 }, EMPTY_CONTEXT);
      return STYLES.some((s) => canon(name).some(([c]) => (pooled.get(`${s}|${c}`)?.n ?? 0) > 0));
    };
    expect(qualities.filter((q) => knownCharacteristic(live, q, STYLES) !== scored(q))).toEqual([]);
    expect(qualities.filter((q) => !scored(q)).sort()).toEqual(['auditability', 'deployment', 'other', 'privacy', 'unknown']);
  });

  it('rates security, data integrity and interoperability for the system styles live; the engine fixtures keep the Model A source the engine saw', () => {
    const live = loadKnowledge();
    for (const name of ['security', 'data_integrity', 'interoperability']) {
      expect(knownCharacteristic(k, name, DISTRIBUTED_L1), name).toBe(false);
      expect(knownCharacteristic(live, name, DISTRIBUTED_L1), name).toBe(true);
    }
    const sources = (of: Knowledge) => new Set(of.staticItems.filter((i) => i.source === 'model_A').map((i) => i.ref.split(':')[0]));
    expect(sources(k)).toEqual(ENGINE_MODEL_A_SOURCES);
    expect(sources(live).size).toBeGreaterThan(ENGINE_MODEL_A_SOURCES.size);
  });

  it('has a locator, one row per source and the x_norm its scale gives for every Model A row that counts', () => {
    const rows = parseCsv(readFileSync(join(KNOWLEDGE_DIR, '02_model_A/model_A_style_quality.csv'), 'utf8'));
    const counted = rows.filter((r) => r.status !== 'UNKNOWN');
    for (const r of counted) {
      const row = `${r.source_id} ${r.style} ${r.quality_attribute}`;
      expect(STYLES, row).toContain(r.style);
      expect(Object.keys(k.params.mModelA), row).toContain(r.status);
      expect(r.source_locator, row).not.toBe('');
      // `scale` starts with its two ends, the bad one first: 1..5 stars, -2..2, 0.21..0.79.
      const [, lo, hi] = /^(-?\d+(?:\.\d+)?)\.\.(-?\d+(?:\.\d+)?)/.exec(r.scale ?? '')!.map(Number) as [number, number, number];
      expect(Number(r.x_norm), row).toBeCloseTo((Number(r.rating) - lo) / (hi - lo), 4);
    }
    const keys = counted.map((r) => `${r.source_id}|${r.style}|${r.quality_attribute}`);
    expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([]);
    // A row that is kept for later has no rating, so nobody takes it for one.
    expect(rows.filter((r) => r.status === 'UNKNOWN' && (r.rating !== '' || r.x_norm !== ''))).toEqual([]);
  });

  it('orders the styles on data integrity as the book does: monolithic, then service_based, then the other distributed styles', () => {
    const { pooled } = buildPool(loadKnowledge(), { data_integrity: 1 }, EMPTY_CONTEXT);
    const score = (style: string) => pooled.get(`${style}|data_integrity`)?.score ?? NaN;
    for (const style of ['layered', 'modular_monolith', 'pipeline', 'microkernel']) expect(score(style), style).toBeGreaterThan(score('service_based'));
    for (const style of DISTRIBUTED_L1.filter((s) => s !== 'service_based')) expect(score(style), style).toBeLessThan(score('service_based'));
  });

  it('scores testability and simplicity by the book rows of the same name', () => {
    const { rec, findings } = run({ system: { id: 'x' }, quanta: [{ id: 'Q1', characteristics: [{ name: 'testability', weight: 0.5 }, { name: 'simplicity', weight: 0.5 }] }] });
    const layered = rec.l1.find((r) => r.style === 'layered')!;
    for (const name of ['testability', 'simplicity']) {
      const row = layered.contributions.find((c) => c.char === name)!;
      expect(row.sources).toContain(`book:${name}=${k.book.layered[name]}★`);
    }
    expect(rec.s2).toMatchObject({ coverage: 1, advisory: false });
    expect(findings.filter((f) => f.ruleId === RULES.UNKNOWN_CHARACTERISTIC)).toEqual([]);
  });

  it('counts the book once: Model A rows copied from the book (FSA1_2020) are skipped, other Model A rows are kept', () => {
    const rows = parseCsv(readFileSync(join(KNOWLEDGE_DIR, '02_model_A/model_A_style_quality.csv'), 'utf8'));
    expect(rows.filter((r) => r.source_id === BOOK_SOURCE_ID && r.status === 'EXTRACTED').length).toBeGreaterThan(0);
    const modelA = k.staticItems.filter((i) => i.source === 'model_A');
    expect(modelA.some((i) => i.ref.startsWith(`${BOOK_SOURCE_ID}:`))).toBe(false);
    expect(modelA.some((i) => i.ref.startsWith('ALRAZGAN2025_T4:'))).toBe(true);
  });

  it('derives the eventual-consistency styles from style_features.csv', () => {
    expect([...k.eventualStyles].sort()).toEqual(['event_driven', 'space_based']);
  });
});

describe('worked example (report §5) against the Python engine', () => {
  const { rec } = run(workedExample, undefined, kV3);

  it('ranks L1 by U_L1 = U_char on the mean of the quanta\'s weights, with N and the flags', () => {
    const rows = gold('worked_example_beta_L1.csv');
    expect(rec.l1.map((r) => r.style)).toEqual(rows.map((r) => r.L1));
    rec.l1.forEach((r, i) => {
      const g = rows[i]!;
      expect(r.n).toBeCloseTo(Number(g.N), 2);
      expect(r.uL1).toBeCloseTo(Number(g.U_L1), 3);
      expect(r.flags.join(';')).toBe(g.flags);
    });
  });

  it('chooses the same L2 style per quantum, with the same Fit, C, Final and runner-up', () => {
    for (const g of gold('worked_example_beta_L2.csv')) {
      const choice = rec.bundles.find((b) => b.l1 === g.L1)!.quanta.find((c) => c.quantumId === QUANTUM_ID[g.quantum!])!;
      expect(choice.best!.style).toBe(g.style);
      expect(choice.best!.fit).toBeCloseTo(Number(g.fit), 3);
      expect(choice.best!.c).toBe(Number(g.compat));
      expect(choice.best!.final).toBeCloseTo(Number(g.final), 3);
      expect(`${choice.runnerUp!.style} (${choice.runnerUp!.final.toFixed(3)})`).toBe(g.runner_up);
      const engineFlags = choice.flags.filter((f) => ['L2_TOSS_UP', 'WEAK_COMPAT', 'LOW_FIT'].includes(f));
      expect(engineFlags.join(';')).toBe(g.flags);
    }
  });

  it('ranks the bundles by B with the same Q, coherence and heterogeneity', () => {
    const rows = gold('worked_example_beta_bundles.csv');
    expect(rec.bundles.map((b) => b.l1)).toEqual(rows.map((r) => r.L1));
    rec.bundles.forEach((b, i) => {
      const g = rows[i]!;
      expect(b.id).toBe(`B${i + 1}`);
      expect(b.q!).toBeCloseTo(Number(g.Q_mean_final), 3);
      expect(b.b).toBeCloseTo(Number(g.B), 3);
      expect(b.coherence).toBeCloseTo(Number(g.coherence), 3);
      expect(b.distinctL2).toBe(Number(g.distinct_L2_styles));
    });
  });

  it('measures the bundle order over the (π, μ) sweep: μ = 0.7 swaps ranks 2 and 3, as in the engine', () => {
    // The engine's sweep (l2_bundle.run with pi, mu) keeps event_driven > microservices > service_based in 6 of 9 settings.
    expect(rec.diagnostics.bundleOrderStability).toBe(0.667);
  });

  it('never proposes microservices at L2 and excludes C < 0.4', () => {
    const q2 = rec.bundles.find((b) => b.l1 === 'microservices')!.quanta.find((c) => c.quantumId === 'Q2')!;
    expect(q2.candidates.map((c) => c.style)).not.toContain('microservices');
    expect(q2.excluded).toContain('orchestration_soa');
    for (const c of q2.candidates) expect(c.final).toBeCloseTo(c.fit - 0.125 * (1 - c.c), 12);
  });

  it('makes all 12 review cards required, since only microservices ⊃ layered has a source (report 3.5.1)', () => {
    expect(rec.cards).toHaveLength(12);
    expect(rec.cards.every((c) => c.required)).toBe(true);
    const layered = rec.cards.find((c) => c.l1 === 'microservices' && c.quantumId === 'Q3')!;
    expect(layered.proposed).toBe('layered');
    expect(layered.sourceSupport).toBe(true);
    expect(layered.whatIf.find((w) => w.answer === 'should_not')!.chosen).not.toBe('layered');
  });

  it('ranks L1 the same whatever the edges, stores and must-links: stage 4.5 already used them', () => {
    const input = clone(workedExample);
    input.edges = [
      { from: 'Q1', to: 'Q2', mode: 'SYNC' }, { from: 'Q1', to: 'Q3', mode: 'SYNC' }, { from: 'Q2', to: 'Q4', mode: 'SYNC' },
      { from: 'Q3', to: 'Q4', mode: 'SYNC' }, { from: 'Q2', to: 'Q3', mode: 'ASYNC' },
    ];
    input.stores = [
      { id: 'S1', policy: 'KEEP_SHARED', quanta: ['Q1', 'Q2'] }, { id: 'S2', policy: 'KEEP_SHARED', quanta: ['Q2', 'Q4'] },
      { id: 'S3', policy: 'SPLITTABLE', quanta: ['Q3'] },
    ];
    input.mustLinks = [{ id: 'M1', quanta: ['Q1', 'Q2'] }, { id: 'M2', quanta: ['Q2', 'Q2'] }];
    const other = run(input).rec;
    expect(other.l1.map((r) => [r.style, r.uL1])).toEqual(rec.l1.map((r) => [r.style, r.uL1]));
    expect(other).not.toHaveProperty('signals');
  });

  it('adds the interface and structure flags the engine leaves out', () => {
    expect(rec.bundles[0]!.flags).toEqual(['SYNC_UNDER_EDA']);
    const q1 = rec.bundles[0]!.quanta.find((c) => c.quantumId === 'Q1')!;
    expect(q1.flags).toContain('L2_STYLE_UNSUPPORTED_BY_STRUCTURE');
  });
});

describe('weights from the stage 4.5 hand-off', () => {
  it('uses each quantum\'s w_q,c and derives the system weights as their mean', () => {
    const { rec } = run();
    const q1 = rec.weights.find((s) => s.scope === 'Q1')!;
    expect(q1.provenance).toBe('handoff');
    expect(q1.characteristics.map((c) => [c.name, c.weight])).toEqual([['performance', 0.45], ['scalability', 0.35], ['simplicity', 0.2]]);
    const system = rec.weights.find((s) => s.scope === 'system')!;
    expect(system.provenance).toBe('quanta_mean');
    const w = Object.fromEntries(system.characteristics.map((c) => [c.name, c.weight]));
    expect(w.fault_tolerance).toBeCloseTo((0.25 + 0.35) / 4, 12);
    expect(w.simplicity).toBeCloseTo((0.2 + 0.4) / 4, 12);
    expect(Object.values(w).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
  });

  it('refuses a characteristic without a weight: stage 4.6 derives none (no S0)', () => {
    const input = clone(workedExample);
    input.quanta[0].characteristics = [{ name: 'performance', importance: 'H' }];
    const result = recommendStyles(input, k);
    expect(result.ok).toBe(false);
    expect(result.findings[0]).toMatchObject({ ruleId: RULES.SCHEMA, path: '/quanta/0/characteristics/0/weight' });
  });

  it('rescales weights that do not sum to 1, with a finding', () => {
    const input = clone(workedExample);
    input.quanta[0].characteristics = [{ name: 'performance', weight: 3 }, { name: 'Scalability', weight: 1 }];
    const { rec, findings } = run(input);
    expect(rec.weights.find((s) => s.scope === 'Q1')!.characteristics.map((c) => [c.name, c.weight])).toEqual([['performance', 0.75], ['scalability', 0.25]]);
    expect(findings.filter((f) => f.ruleId === RULES.WEIGHTS_NOT_NORMALISED).map((f) => f.recordId)).toEqual(['Q1']);
  });

  it('makes a must-have of any quantum a must-have of the system', () => {
    const input = clone(workedExample);
    input.quanta[3].characteristics[0].mandatory = true;
    const { rec } = run(input);
    expect(rec.weights.find((s) => s.scope === 'system')!.characteristics.find((c) => c.name === 'simplicity')!.mandatory).toBe(true);
  });

  it('gives a quantum without characteristics no L2 recommendation', () => {
    const input = clone(workedExample);
    input.quanta[3].characteristics = [];
    const { rec, findings } = run(input);
    expect(rec.insufficientQuanta).toEqual(['Q4']);
    expect(rec.bundles[0]!.quanta.map((c) => c.quantumId)).toEqual(['Q1', 'Q2', 'Q3']);
    expect(findings.some((f) => f.ruleId === RULES.INSUFFICIENT_EVIDENCE && f.recordId === 'Q4')).toBe(true);
  });

  it('warns about a characteristic no source rates for the system styles and keeps its weight', () => {
    const input = clone(workedExample);
    // Model A rates security for some L2 styles only, so it is unknown for L1 but known for the quantum.
    input.quanta[0].characteristics = [{ name: 'performance', weight: 0.5 }, { name: 'security', weight: 0.5 }];
    const { rec, findings } = run(input);
    expect(rec.state).toBe('RECOMMENDED');
    expect(rec.weights[0]!.characteristics.find((c) => c.name === 'security')!.weight).toBeCloseTo(0.125, 12);
    expect(findings.filter((f) => f.ruleId === RULES.UNKNOWN_CHARACTERISTIC)).toEqual([
      expect.objectContaining({ severity: 'warning', path: '/system/characteristics/security', recordId: 'system' }),
    ]);
  });

  it('gives a quantum whose characteristics no source rates no L2 recommendation', () => {
    const input = clone(workedExample);
    input.quanta[3].characteristics = [{ name: 'data integrity', weight: 0.6 }, { name: 'privacy', weight: 0.4 }];
    const { rec, findings } = run(input);
    expect(rec.insufficientQuanta).toEqual(['Q4']);
    expect(findings.filter((f) => f.ruleId === RULES.UNKNOWN_CHARACTERISTIC).map((f) => f.path)).toEqual([
      '/quanta/Q4/characteristics/data_integrity', '/quanta/Q4/characteristics/privacy',
      '/system/characteristics/data_integrity', '/system/characteristics/privacy',
    ]);
    expect(findings.some((f) => f.ruleId === RULES.INSUFFICIENT_EVIDENCE && f.recordId === 'Q4' && f.severity === 'warning')).toBe(true);
  });

  it('treats deployment (where the system runs) as unrated: it ranks nothing and removes no style on its deployability stars', () => {
    const one = (characteristics: { name: string; weight: number }[]) => run({ system: { id: 'x' }, quanta: [{ id: 'Q1', characteristics }] });
    expect(one([{ name: 'deployment', weight: 1 }]).rec).toMatchObject({ state: 'INCOMPATIBLE', insufficientQuanta: ['Q1'], bundles: [] });
    const { rec, findings } = one([{ name: 'deployment', weight: 0.6 }, { name: 'performance', weight: 0.4 }]);
    expect(rec.s2).toMatchObject({ coverage: 0.4, advisory: true });
    expect(rec.s2.rows.every((r) => r.kept)).toBe(true);
    expect(findings.filter((f) => f.ruleId === RULES.UNKNOWN_CHARACTERISTIC).map((f) => f.path)).toContain('/system/characteristics/deployment');
  });

  it('is INCOMPATIBLE when no source rates any characteristic for the system styles, instead of ranking ties', () => {
    const input = clone(workedExample);
    for (const q of input.quanta) q.characteristics = [{ name: 'security', weight: 0.5 }, { name: 'data_integrity', weight: 0.5 }];
    const { rec, findings } = run(input);
    expect(rec.state).toBe('INCOMPATIBLE');
    expect(rec.l1).toEqual([]);
    expect(findings.find((f) => f.ruleId === RULES.INSUFFICIENT_EVIDENCE && f.severity === 'blocking')).toMatchObject({ path: '/system/characteristics' });
  });
});

describe('S1 and S2', () => {
  it('returns INCOMPATIBLE on a blocking gap', () => {
    const input = clone(workedExample);
    input.gaps = [{ id: 'GAP1', blocking: true, quanta: ['Q2'], description: 'payment cut not reviewed' }];
    const { rec, findings } = run(input);
    expect(rec.state).toBe('INCOMPATIBLE');
    expect(rec.bundles).toEqual([]);
    expect(findings[findings.length - 1]!.ruleId).toBe(RULES.BLOCKING_GAP);
  });

  it('keeps a blocking gap whose quantum reference is unknown, and drops only that reference', () => {
    const input = clone(workedExample);
    input.gaps = [{ id: 'GAP1', blocking: true, quanta: ['Q2', 'Q9'], description: '' }];
    const { rec, findings } = run(input);
    expect(rec.state).toBe('INCOMPATIBLE');
    expect(findings.find((f) => f.ruleId === RULES.UNKNOWN_QUANTUM)).toMatchObject({ path: '/gaps/0/quanta', recordId: 'GAP1' });
  });

  it('returns ok with an INCOMPATIBLE record when no system style is left, like a blocking gap', () => {
    const input = clone(workedExample);
    for (const q of input.quanta) q.characteristics = [{ name: 'simplicity', weight: 1, mandatory: true }];
    // Only service_based has more than 1★ on simplicity among the distributed styles; take that away.
    const noSimpleStyle = { ...k, book: { ...k.book, service_based: { ...k.book.service_based, simplicity: 1 } } };
    const result = recommendStyles(input, noSimpleStyle);
    expect(result.ok).toBe(true);
    expect(result.recommendation!.state).toBe('INCOMPATIBLE');
    expect(result.findings.some((f) => f.ruleId === RULES.NO_CANDIDATE && f.severity === 'blocking')).toBe(true);
  });

  it('with one quantum raises the flags the same choice gets with several: its style is the quantum\'s style', () => {
    const input = { ...oneQuantum({ performance: 1 }, 'its parts are released apart'), edges: [] as object[], stores: [] as object[], mustLinks: [] as object[] };
    const eda = () => {
      const { rec, findings } = run(input);
      const i = rec.bundles.findIndex((b) => b.l1 === 'event_driven');
      return { flags: rec.bundles[i]!.quanta[0]!.flags, found: findings.filter((f) => f.path === `/bundles/${i}/quanta/0`).map((f) => f.ruleId) };
    };
    expect(eda()).toEqual({ flags: ['L2_STYLE_UNSUPPORTED_BY_STRUCTURE'], found: [RULES.L2_STYLE_UNSUPPORTED_BY_STRUCTURE] });
    // An asynchronous dependency alone is not the structure either; with a shared store it is.
    input.edges.push({ from: 'Q1', to: 'Q1', mode: 'ASYNC' });
    expect(eda().flags).toEqual(['L2_STYLE_UNSUPPORTED_BY_STRUCTURE']);
    input.stores.push({ id: 'S1', policy: 'KEEP_SHARED', quanta: ['Q1'] });
    expect(eda()).toEqual({ flags: [], found: [] });
    input.mustLinks.push({ id: 'M1', quanta: ['Q1', 'Q1'] });
    expect(eda()).toEqual({ flags: ['EVENTUAL_ON_ATOMIC'], found: [RULES.EVENTUAL_ON_ATOMIC] });
    // A must-have on simplicity leaves only styles the book rates low on elasticity: LOW_FIT, as with several quanta.
    const low = run({ system: { id: 'x' }, quanta: [{ id: 'Q1', characteristics: [{ name: 'elasticity', weight: 0.9 }, { name: 'simplicity', weight: 0.1, mandatory: true }] }] }).rec;
    expect(low.bundles).toHaveLength(3);
    for (const b of low.bundles) expect(b.quanta[0]).toMatchObject({ runnerUp: null, flags: ['LOW_FIT'] });
  });

  it('removes the multi-unit L2 styles under an APPROVED single-deployable constraint, and only warns under review', () => {
    const input = clone(workedExample);
    input.quanta[2].deploymentUnits = { value: 'single', status: 'APPROVED' };
    input.quanta[0].deploymentUnits = { value: 'single', status: 'UNDER_REVIEW' };
    const { rec, findings } = run(input);
    expect(rec.s1.l2Excluded.Q3).toEqual(['service_based', 'event_driven', 'space_based', 'orchestration_soa']);
    for (const b of rec.bundles) expect(['service_based', 'event_driven', 'space_based']).not.toContain(b.quanta[2]!.best!.style);
    expect(findings.some((f) => f.ruleId === RULES.CONSTRAINT_UNDER_REVIEW && f.recordId === 'Q1')).toBe(true);
  });

  it('vetoes a style with 1★ on a must-have characteristic', () => {
    const input = clone(workedExample);
    for (const q of input.quanta) q.characteristics = [{ name: 'simplicity', weight: 0.6, mandatory: true }, { name: 'scalability', weight: 0.4 }];
    const { rec, findings } = run(input);
    const vetoed = rec.s2.rows.filter((r) => r.vetoedBy === 'simplicity').map((r) => r.style);
    expect(vetoed.length).toBeGreaterThan(0);
    for (const s of vetoed) expect(rec.l1.map((r) => r.style)).not.toContain(s);
    expect(findings.some((f) => f.ruleId === RULES.VETO)).toBe(true);
  });

  it('drops a reference to an unknown quantum with a finding', () => {
    const input = clone(workedExample);
    input.edges.push({ from: 'Q1', to: 'Q9', mode: 'ASYNC' });
    const { rec, findings } = run(input);
    expect(rec.state).toBe('RECOMMENDED');
    expect(findings.some((f) => f.ruleId === RULES.UNKNOWN_QUANTUM && f.path === '/edges/5')).toBe(true);
  });

  it('blocks on a schema error', () => {
    const result = recommendStyles({ system: { id: 'x' }, quanta: [] }, k);
    expect(result.ok).toBe(false);
    expect(result.findings.every((f) => f.ruleId === RULES.SCHEMA && f.severity === 'blocking')).toBe(true);
  });

});

describe('one quantum (ADR 0021)', () => {
  const MONOLITHIC = ['layered', 'modular_monolith', 'pipeline', 'microkernel'];
  const DISTRIBUTED = ['service_based', 'event_driven', 'space_based', 'orchestration_soa', 'microservices'];

  it('ranks only the styles that run as one unit, L2 = L1, and keeps the others in the result as not considered', () => {
    const { rec } = run(oneQuantum({ performance: 0.6, scalability: 0.4 }));
    expect(rec.s1).toEqual({ l1Candidates: MONOLITHIC, l2Excluded: {}, notConsidered: { reason: 'ONE_QUANTUM', styles: DISTRIBUTED } });
    expect(rec.l1.map((r) => r.style).sort()).toEqual([...MONOLITHIC].sort());
    expect(rec.bundles).toHaveLength(3);
    for (const b of rec.bundles) expect(b.quanta[0]!.best!.style).toBe(b.l1);
    expect(rec.cards).toEqual([]);
    expect(rec.assumptions).toEqual(['QUANTUM_IS_DEPLOYMENT_UNIT']);
    // The plans of ADR 0011 start in the same range, so none goes down into deployment units.
    expect(rec.combinations.length).toBeGreaterThan(0);
    for (const plan of rec.combinations) {
      expect(plan.root).toMatchObject({ stop: 'atomic', children: [] });
      for (const s of plan.root.chosen!.styles) expect(MONOLITHIC).toContain(s);
    }
  });

  it('takes the range from the distribution in style_features.csv, not from a list of its own', () => {
    const { rec } = run(oneQuantum({ performance: 1 }), undefined, { ...k, distributedStyles: new Set([...k.distributedStyles, 'pipeline'] as const) });
    expect(rec.s1.l1Candidates).toEqual(['layered', 'modular_monolith', 'microkernel']);
    expect(rec.s1.notConsidered!.styles).toContain('pipeline');
  });

  it('ranks every style once the architect gives a reason, which becomes an assumption of the result', () => {
    const { rec } = run(oneQuantum({ performance: 0.6, scalability: 0.4 }, 'Two teams release parts of it apart.'));
    expect(rec.s1).toEqual({ l1Candidates: [...STYLES], l2Excluded: {} });
    expect(rec.l1[0]!.style).toBe('event_driven');
    expect(rec.bundles[0]).toMatchObject({ l1: 'event_driven', quanta: [{ best: { style: 'event_driven' } }] });
    expect(rec.assumptions).toEqual(['QUANTUM_IS_DEPLOYMENT_UNIT', 'DISTRIBUTED_WITH_ONE_QUANTUM: Two teams release parts of it apart.']);
  });

  it('takes no reason that says nothing', () => {
    for (const distributed of [{}, { reason: '' }, { reason: '  ' }]) {
      const result = recommendStyles({ ...oneQuantum({ performance: 1 }), distributed }, k);
      expect(result.ok).toBe(false);
      expect(result.findings).toEqual([expect.objectContaining({ ruleId: RULES.SCHEMA, severity: 'blocking', path: '/distributed/reason' })]);
    }
  });

  it('changes nothing with several quanta, whose system style is distributed anyway', () => {
    const withReason = run({ ...clone(workedExample), distributed: { reason: 'any' } }).rec;
    expect(withReason).toEqual(run(workedExample).rec);
    expect(withReason.s1).toEqual({ l1Candidates: [...DISTRIBUTED_L1], l2Excluded: {} });
  });

  it('leaves the distributed styles in when an approved constraint already says the quantum is deployed as several units', () => {
    const units = (status: string) => {
      const input = oneQuantum({ performance: 1 });
      return run({ ...input, quanta: [{ ...input.quanta[0], deploymentUnits: { value: 'multiple', status } }] }).rec;
    };
    expect(units('APPROVED').s1).not.toHaveProperty('notConsidered');
    expect(units('APPROVED').l1[0]!.style).toBe('event_driven');
    expect(units('UNDER_REVIEW').s1.l1Candidates).toEqual(MONOLITHIC);
  });

  it('judges what a source rates by the styles in the range: a rating of a distributed style tells the monolithic ones nothing', () => {
    const rated = new Map([...k.rated].map(([s, names]) => [s, new Set(names)]));
    rated.get('event_driven')!.add('brand_fit');
    const only = (reason?: string) => run(oneQuantum({ brand_fit: 1 }, reason), undefined, { ...k, rated });
    expect(only().rec).toMatchObject({ state: 'INCOMPATIBLE', insufficientQuanta: ['Q1'], s1: { notConsidered: { styles: DISTRIBUTED } } });
    expect(only().findings.filter((f) => f.ruleId === RULES.UNKNOWN_CHARACTERISTIC).map((f) => f.path)).toEqual(['/quanta/Q1/characteristics/brand_fit', '/system/characteristics/brand_fit']);
    expect(only('It needs several units.').findings.filter((f) => f.ruleId === RULES.UNKNOWN_CHARACTERISTIC)).toEqual([]);
  });

  it('reports no precondition of a style that is not considered', () => {
    // Guidelines PG12 and PG13: event_driven and space_based need eventual consistency to be acceptable.
    const strict = (reason?: string) => {
      const input = oneQuantum({ performance: 1 }, reason);
      const { findings } = run({ ...input, quanta: [{ ...input.quanta[0], profile: { data_profile: { eventual_consistency_acceptable: false } } }] });
      return findings.filter((f) => f.ruleId === RULES.PRECONDITION).map((f) => f.recordId);
    };
    expect(strict('It needs several units.')).toEqual(['event_driven', 'space_based']);
    expect(strict()).toEqual([]);
  });

  it('says that the distributed styles were left out when the must-haves leave no monolithic one', () => {
    const input = oneQuantum({ scalability: 1 });
    const { rec, findings } = run({ ...input, quanta: [{ id: 'Q1', characteristics: [{ name: 'scalability', weight: 1, mandatory: true }] }] });
    expect(rec).toMatchObject({ state: 'INCOMPATIBLE', s1: { notConsidered: { reason: 'ONE_QUANTUM' } } });
    expect(findings.find((f) => f.ruleId === RULES.NO_CANDIDATE)!.message).toMatch(/one quantum.*distributed styles were not considered/);
  });
});

describe('not enough evidence behind the style ranked first (ADR 0021)', () => {
  /** `brand_fit` is a name of its own, which no source rates whatever is added to the knowledge. */
  const rated = (share: number, reason?: string) => oneQuantum({ performance: share, brand_fit: 1 - share }, reason);
  const found = (findings: { ruleId: string }[]) => findings.filter((f) => f.ruleId === RULES.NOT_ENOUGH_EVIDENCE);
  /** The knowledge with a neutral rating of brand_fit for these styles: it moves no score, so the ranking stays as it is. */
  const ratedFor = (...styles: Style[]): Knowledge => ({
    ...k,
    staticItems: [...k.staticItems, ...styles.map((style) => ({ source: 'model_A' as const, ref: 'TEST:brand_fit=0', style, char: 'brand_fit', x: 0.5, m: 2 }))],
    rated: new Map([...k.rated].map(([s, names]) => [s, new Set(styles.includes(s) ? [...names, 'brand_fit'] : names)])),
  });

  it.each([
    ['below half', 0.49, 'NOT_ENOUGH_EVIDENCE'],
    ['exactly half', 0.5, 'RECOMMENDED'],
    ['above half', 0.51, 'RECOMMENDED'],
  ])('decides by the share of the weight the style is rated on: %s', (_, share, state) => {
    for (const reason of [undefined, 'It needs several units.']) {
      const { rec, findings } = run(rated(share, reason));
      expect(rec.state).toBe(state);
      expect(found(findings)).toHaveLength(state === 'RECOMMENDED' ? 0 : 1);
      expect('evidence' in rec).toBe(state !== 'RECOMMENDED');
    }
  });

  it('does not take half of the weight for less because of float rounding', () => {
    // Six of twelve equal weights sum to 0.49999999999999994.
    const names = ['performance', 'reliability', 'scalability', 'elasticity', 'simplicity', 'testability'];
    const { rec } = run(oneQuantum(Object.fromEntries([...names, ...names.map((n) => `own_${n}`)].map((n) => [n, 1 / 12]))));
    const first = rec.l1.find((r) => r.style === rec.bundles[0]!.l1)!;
    expect(first.contributions.reduce((sum, c) => (c.n > 0 ? sum + c.w : sum), 0)).toBeLessThan(0.5);
    expect(rec.state).toBe('RECOMMENDED');
  });

  it('names the style, the share and what nothing rates it on, and keeps the ranking as information', () => {
    const { rec, findings } = run(oneQuantum({ performance: 0.25, brand_fit: 0.4, 'Legal Fit': 0.35 }));
    expect(rec.evidence).toEqual({ style: 'microkernel', ratedShare: 0.25, minShare: 0.5, unrated: ['brand_fit', 'legal_fit'] });
    expect(found(findings)).toEqual([{
      ruleId: 'STEP12-NOT-ENOUGH-EVIDENCE', severity: 'warning', path: '/l1/0', recordId: 'microkernel',
      message: 'sources rate microkernel, the system style of the first bundle, on only 25 % of the system weight, less than the 50 % a recommendation needs, so the ranking is information only; nothing rates it on brand_fit, legal_fit.',
    }]);
    expect(rec.l1).toHaveLength(4);
    expect(rec.bundles).toHaveLength(3);
  });

  it('does not count a quality rated only for another style', () => {
    const verdict = (...styles: Style[]) => {
      const { rec, findings } = run(rated(0.4), undefined, ratedFor(...styles));
      expect(rec.bundles.slice(0, 2).map((b) => b.l1)).toEqual(['microkernel', 'pipeline']);
      return { state: rec.state, evidence: rec.evidence, unknown: findings.filter((f) => f.ruleId === RULES.UNKNOWN_CHARACTERISTIC).length };
    };
    // Rated for the second only: a source speaks about it for a style in the range, but not about the one ranked first.
    expect(verdict('pipeline')).toEqual({ state: 'NOT_ENOUGH_EVIDENCE', evidence: { style: 'microkernel', ratedShare: 0.4, minShare: 0.5, unrated: ['brand_fit'] }, unknown: 0 });
    expect(verdict('microkernel')).toEqual({ state: 'RECOMMENDED', evidence: undefined, unknown: 0 });
  });

  it('holds for several quanta too, on the mean of their weights', () => {
    const two = { system: { id: 'two' }, quanta: [oneQuantum({ performance: 0.8, brand_fit: 0.2 }).quanta[0], { ...oneQuantum({ brand_fit: 1 }).quanta[0], id: 'Q2' }] };
    const none = run(two).rec;
    const [first, second] = none.bundles.map((b) => b.l1);
    expect(none).toMatchObject({ state: 'NOT_ENOUGH_EVIDENCE', evidence: { style: first, ratedShare: 0.4, unrated: ['brand_fit'] } });
    expect(DISTRIBUTED_L1).toContain(first);
    const secondOnly = run(two, undefined, ratedFor(second!)).rec;
    expect(secondOnly).toMatchObject({ state: 'NOT_ENOUGH_EVIDENCE', bundles: [{ l1: first }, { l1: second }, {}], evidence: { style: first, ratedShare: 0.4 } });
    expect(run(two, undefined, ratedFor(first!)).rec).toMatchObject({ state: 'RECOMMENDED', bundles: [{ l1: first }, {}, {}] });
  });

  it('goes by the first bundle in a near tie, also where the L1 ranking puts the other style first', () => {
    // Both score 0.75 on performance. The rating gives space_based more evidence, which breaks the tie in L1 only.
    const { rec, findings } = run(rated(0.4, 'It needs several units.'), undefined, ratedFor('space_based'));
    expect(rec.l1[0]!.style).toBe('space_based');
    expect(rec.bundles[0]!.l1).toBe('event_driven');
    expect(rec).toMatchObject({ state: 'NOT_ENOUGH_EVIDENCE', evidence: { style: 'event_driven', ratedShare: 0.4 } });
    expect(findings.map((f) => f.ruleId)).toContain(RULES.NO_CLEAR_WINNER);
    expect(found(findings)).toEqual([expect.objectContaining({ path: '/l1/1', recordId: 'event_driven' })]);
  });

  it('follows an answer on a review card that puts another style first', () => {
    const two = { system: { id: 'two' }, quanta: [oneQuantum({ performance: 0.8, brand_fit: 0.2 }).quanta[0], { ...oneQuantum({ performance: 1 }).quanta[0], id: 'Q2' }] };
    const limit: Knowledge = { ...ratedFor('space_based'), params: { ...k.params, ratedMin: 0.95 } };
    const before = run(two, undefined, limit).rec;
    expect(before).toMatchObject({ state: 'NOT_ENOUGH_EVIDENCE', evidence: { style: 'event_driven', unrated: ['brand_fit'] } });
    const card = before.cards.find((c) => c.l1 === 'event_driven' && c.quantumId === 'Q1')!;
    const answer = { l1: card.l1, quantumId: card.quantumId, l2: card.proposed, answer: 'should_not', reasons: [{ code: 'RC1' }], confidence: 'very_sure', scope: 'project', explanation: 'no' };
    const after = run(two, { answers: [answer] }, limit).rec;
    expect(after.bundles[0]!.l1).toBe('space_based');
    expect(after.state).toBe('RECOMMENDED');
  });

  it('never rounds a share below the limit up to it', () => {
    expect(found(run(rated(0.499)).findings)[0]).toMatchObject({ message: expect.stringMatching(/ on only 49 % of the system weight, less than the 50 %/) });
  });

  it('takes the limit from the expert parameters', () => {
    expect(k.params.ratedMin).toBe(0.5);
    expect(run(rated(0.6), undefined, { ...k, params: { ...k.params, ratedMin: 0.7 } }).rec.evidence).toMatchObject({ ratedShare: 0.6, minShare: 0.7 });
  });

  it('stays INCOMPATIBLE when no source rates anything: then there is no ranking at all', () => {
    const { rec, findings } = run(oneQuantum({ brand_fit: 1 }));
    expect(rec).toMatchObject({ state: 'INCOMPATIBLE', bundles: [] });
    expect(rec).not.toHaveProperty('evidence');
    expect(found(findings)).toEqual([]);
  });
});

describe('no clear winner among the bundles', () => {
  /** One quantum with every style in the range, so B = U_L1 and the book's stars set the gaps. */
  const everyStyle = (weights: Record<string, number>) => oneQuantum(weights, 'to compare all nine', 'near-tie');
  const near = (input: unknown) => {
    const { rec, findings } = run(input);
    const [first, second] = rec.bundles;
    return { rec, gap: first && second ? first.b - second.b : null, found: findings.filter((f) => f.ruleId === RULES.NO_CLEAR_WINNER) };
  };

  it('names the first two bundles with their scores when they score exactly the same', () => {
    const { gap, found } = near(everyStyle({ performance: 1 }));
    expect(gap).toBe(0);
    expect(found).toEqual([{
      ruleId: 'STEP12-NO-CLEAR-WINNER', severity: 'warning', path: '/bundles/0', recordId: 'B1',
      message: 'bundles B1 event_driven (0.750), B2 space_based (0.750) score less than 0.01 apart, so the order between them is not a recommendation.',
    }]);
  });

  it.each([
    ['just under 0.01 is a finding', { performance: 0.921, reliability: 0.079 }, 0.009875, 1],
    ['just over 0.01 is not', { performance: 0.919, reliability: 0.081 }, 0.010125, 0],
  ])('a gap %s', (_, weights, expected, count) => {
    const { gap, found } = near(everyStyle(weights));
    expect(gap).toBeCloseTo(expected, 12);
    expect(found).toHaveLength(count);
  });

  it('does not take a gap of 0.01 for less because of float rounding', () => {
    // 0.5675 − 0.5575: the sums give 0.009999999999999898.
    const { gap, found } = near(everyStyle({ simplicity: 0.46, deployability: 0.54 }));
    expect(gap).toBeLessThan(NO_WINNER);
    expect(gap).toBeCloseTo(0.01, 12);
    expect(found).toEqual([]);
  });

  it('says nothing with a single bundle, or with a lead', () => {
    const input = clone(workedExample);
    // Only service_based has more than 1★ on simplicity among the distributed styles.
    for (const q of input.quanta) q.characteristics = [{ name: 'simplicity', weight: 1, mandatory: true }];
    const single = near(input);
    expect(single.rec.bundles).toHaveLength(1);
    expect(single.found).toEqual([]);
    expect(near(workedExample).found).toEqual([]);
  });

  it('names every bundle that close to the first, and only those', () => {
    const three = near(everyStyle({ performance: 0.6, simplicity: 0.4 }));
    expect(three.found.map((f) => f.message)).toEqual([expect.stringMatching(/^bundles B1 microkernel \(\S+\), B2 pipeline \(\S+\), B3 space_based \(\S+\) score/)]);
    // B3 is less than 0.01 below B2 but not below B1.
    const chain = near(everyStyle({ overall_cost: 0.9, evolutionary: 0.1 }));
    const [b1, b2, b3] = chain.rec.bundles.map((b) => b.b);
    expect(b2! - b3!).toBeLessThan(0.0095);
    expect(b1! - b3!).toBeGreaterThan(0.0105);
    expect(chain.found.map((f) => f.message)).toEqual([expect.stringMatching(/^bundles B1 pipeline \(\S+\), B2 microkernel \(\S+\) score/)]);
  });

  it('keeps the recommendation, and so its hash, as it is: the finding is not part of it', () => {
    // Decisions store this hash: with a new value, computing a run again drops the decisions made on it. Change it
    // only when the data, the scores or the flags change on purpose. Last change, 2026-12-29 (ADR 0021): one quantum
    // ranks the monolithic styles only. With a reason for the distributed ones the result is the one of before, byte
    // for byte, but for the assumption that holds the reason.
    const { rec, found } = near(everyStyle({ performance: 1 }));
    expect(found).toHaveLength(1);
    expect(rec.bundles[0]!.quanta[0]!.flags).toEqual(['L2_STYLE_UNSUPPORTED_BY_STRUCTURE']);
    expect(recommendationHash({ ...rec, assumptions: ['QUANTUM_IS_DEPLOYMENT_UNIT'] })).toBe('59fb88edbd2faafdb0634ca251881f77c3b8ce862ffa7b4e3ee17dcc0a3d75d1');
    expect(recommendationHash(run(oneQuantum({ performance: 1 })).rec)).toBe('ef9ecacff57c8ae49ed278ed482df3f0e1a607e0db81384baa9d0d86c4881855');
  });

  it('with several quanta keeps the hash it had before that change, so those decisions still count', () => {
    expect(recommendationHash(run(workedExample, undefined, kV3).rec)).toBe('17640faafc3e66842952da68e170b3e1711ad1862de32fff322eab2e4eeef95f');
  });

  it('uses the number the 4.6 screen words its headline by, which cannot import this one', () => {
    const lead = readFileSync(new URL('../../../web/src/screens/12-style/lead.ts', import.meta.url), 'utf8');
    expect(/export const NO_WINNER = ([\d.]+);/.exec(lead)?.[1]).toBe(String(NO_WINNER));
  });
});

describe('L2-V review answers', () => {
  const answer = (over: Record<string, unknown>) => ({
    l1: 'microservices', quantumId: 'Q3', l2: 'layered', answer: 'should_not',
    reasons: [{ code: 'RC4' }], confidence: 'fairly_sure', scope: 'project', explanation: 'layering adds a hop on the hot path', ...over,
  });

  it('reruns L2 with a project override and marks the card answered', () => {
    const { rec } = run(workedExample, { answers: [answer({})] });
    const q3 = rec.bundles.find((b) => b.l1 === 'microservices')!.quanta.find((c) => c.quantumId === 'Q3')!;
    expect(q3.best!.style).toBe('microkernel');
    expect(q3.excluded).toContain('layered');
    const card = rec.cards.find((c) => c.id === 'V-microservices-Q3')!;
    expect(card).toMatchObject({ proposed: 'microkernel', answered: true });
    // What-ifs keep the earlier override: layered stays excluded.
    expect(card.whatIf.map((w) => w.chosen)).not.toContain('layered');
  });

  it('forces an admissible alternative and rejects an inadmissible one', () => {
    const forced = run(workedExample, { answers: [answer({ answer: 'extra_effort', alternative: 'pipeline' })] }).rec;
    const q3 = forced.bundles.find((b) => b.l1 === 'microservices')!.quanta.find((c) => c.quantumId === 'Q3')!;
    expect(q3).toMatchObject({ forced: true, best: { style: 'pipeline' } });

    const { findings } = run(workedExample, { answers: [answer({ answer: 'extra_effort', alternative: 'orchestration_soa' })] });
    expect(findings.some((f) => f.ruleId === RULES.REVIEW_BAD_ALTERNATIVE)).toBe(true);
  });

  it('queues a shared-scope answer without changing the result, and asks for an explanation', () => {
    const { rec, findings } = run(workedExample, { answers: [answer({ scope: 'shared', explanation: '' })] });
    expect(rec.proposals).toHaveLength(1);
    expect(rec.bundles.find((b) => b.l1 === 'microservices')!.quanta.find((c) => c.quantumId === 'Q3')!.best!.style).toBe('layered');
    expect(findings.some((f) => f.ruleId === RULES.REVIEW_NO_EXPLANATION)).toBe(true);
  });

  it('ignores an answer for a card that does not exist', () => {
    const { findings } = run(workedExample, { answers: [answer({ l1: 'space_based' })] });
    expect(findings.some((f) => f.ruleId === RULES.REVIEW_UNKNOWN_CARD)).toBe(true);
  });

  it('ignores an answer about a style the card does not propose', () => {
    const { rec, findings } = run(workedExample, { answers: [answer({ l2: 'pipeline' })] });
    expect(findings.some((f) => f.ruleId === RULES.REVIEW_WRONG_STYLE && f.path === '/review/answers/0/l2')).toBe(true);
    expect(rec.bundles.find((b) => b.l1 === 'microservices')!.quanta.find((c) => c.quantumId === 'Q3')!.best!.style).toBe('layered');
    expect(rec.cards.find((c) => c.id === 'V-microservices-Q3')!.answered).toBe(false);
  });

  it('keeps the later of two answers on the same card and says so', () => {
    const { rec, findings } = run(workedExample, { answers: [answer({}), answer({ answer: 'fits_naturally', reasons: [{ code: 'AGREE' }] })] });
    expect(findings.filter((f) => f.ruleId === RULES.REVIEW_DUPLICATE).map((f) => f.path)).toEqual(['/review/answers/0']);
    expect(rec.bundles.find((b) => b.l1 === 'microservices')!.quanta.find((c) => c.quantumId === 'Q3')!.best!.style).toBe('layered');
  });
});

describe('architect decision', () => {
  const { rec } = run();
  const now = new Date('2026-12-02T10:00:00Z');

  it('appends an approval of one bundle and warns about open required cards', () => {
    const first = decide(rec, [], { decision: 'HUMAN_APPROVED', l1: 'event_driven', comment: 'fits the async flows' }, now);
    expect(first.ok).toBe(true);
    expect(first.record).toMatchObject({ id: 'D1', decision: 'HUMAN_APPROVED', l1: 'event_driven', decidedAt: now.toISOString() });
    expect(first.findings.map((f) => f.ruleId)).toEqual([RULES.REQUIRED_CARDS_OPEN]);

    const second = decide(rec, first.decisions, { decision: 'HUMAN_REJECTED' }, now);
    expect(second.decisions.map((d) => d.id)).toEqual(['D1', 'D2']);
    expect(second.decisions[0]).toEqual(first.record);
    expect(second.findings.map((f) => f.ruleId)).toEqual([RULES.REJECT_NO_COMMENT]);
  });

  it('goes on without a style, on a result with no bundle too; no comment is asked for', () => {
    const incompatible: StyleRecommendation = { ...rec, state: 'INCOMPATIBLE', bundles: [], cards: [] };
    for (const result of [rec, incompatible]) {
      const without = decide(result, [], { decision: 'HUMAN_NO_STYLE', l1: 'event_driven' }, now);
      expect(without).toMatchObject({ ok: true, findings: [], record: { decision: 'HUMAN_NO_STYLE', l1: null, comment: null } });
    }
    expect(decide(incompatible, [], { decision: 'HUMAN_APPROVED', l1: 'event_driven' }, now).ok).toBe(false);
  });

  it('approves a bundle of a result without enough evidence too, and says how much sources rate that style on', () => {
    const thin = run(oneQuantum({ performance: 0.25, brand_fit: 0.75 })).rec;
    const approve = (l1: string) => decide(thin, [], { decision: 'HUMAN_APPROVED', l1, comment: 'the team knows it' }, now);
    expect(approve('microkernel')).toMatchObject({ ok: true, record: { decision: 'HUMAN_APPROVED', l1: 'microkernel', recommendationHash: recommendationHash(thin) } });
    expect(approve('microkernel').findings).toEqual([{
      ruleId: RULES.NOT_ENOUGH_EVIDENCE, severity: 'warning', path: '/l1', recordId: 'D1',
      message: 'approved microkernel although the result recommends no style; sources rate microkernel on 25 % of the system weight.',
    }]);
    // Another bundle than the first: the share is the one of the style that was approved.
    const other: StyleRecommendation = { ...thin, l1: thin.l1.map((r) => (r.style === 'pipeline' ? { ...r, contributions: r.contributions.map((c) => ({ ...c, n: 2 })) } : r)) };
    expect(decide(other, [], { decision: 'HUMAN_APPROVED', l1: 'pipeline' }, now).findings[0]!.message).toContain('sources rate pipeline on 100 % of the system weight');
    expect(decide(thin, [], { decision: 'HUMAN_NO_STYLE' }, now)).toMatchObject({ ok: true, findings: [], record: { decision: 'HUMAN_NO_STYLE', l1: null } });
    expect(approve('event_driven').ok).toBe(false);
  });

  it('still decides on a result stored before 2026-12-29, which ranks a distributed style first for one quantum and says nothing on its evidence', () => {
    const stored: StyleRecommendation = { ...run(oneQuantum({ performance: 1 }, 'as it was then')).rec, assumptions: ['QUANTUM_IS_DEPLOYMENT_UNIT'] };
    expect(stored).toMatchObject({ state: 'RECOMMENDED', l1: [{ style: 'event_driven' }, {}, {}, {}, {}] });
    expect(stored).not.toHaveProperty('evidence');
    expect(stored.s1).not.toHaveProperty('notConsidered');
    expect(decide(stored, [], { decision: 'HUMAN_APPROVED', l1: 'event_driven' }, now)).toMatchObject({ ok: true, findings: [], record: { l1: 'event_driven' } });
    expect(decide(stored, [], { decision: 'HUMAN_NO_STYLE' }, now)).toMatchObject({ ok: true, findings: [] });
  });

  it('refuses an approval that names no bundle', () => {
    const result = decide(rec, [], { decision: 'HUMAN_APPROVED', l1: 'space_based' }, now);
    expect(result).toMatchObject({ ok: false, record: null, decisions: [] });
    expect(result.findings[0]!.ruleId).toBe(RULES.DECISION_INVALID);
  });
});

describe('style combinations per level (ADR 0011)', () => {
  const plansOf = (rec: StyleRecommendation) => rec.combinations;
  const withParams = (patch: Partial<Knowledge['params']>): Knowledge => ({ ...k, params: { ...k.params, ...patch } });

  it('enumerates every combination of 1 to K_max styles once, sorted', () => {
    const all = subsets(STYLES, 3);
    expect(all).toHaveLength(9 + 36 + 84);
    expect(new Set(all.map((c) => c.join())).size).toBe(all.length);
    expect(all.every((c) => c.join() === [...c].sort().join())).toBe(true);
  });

  it('never mixes a distributed and an atomic style in one combination', () => {
    expect(oneTier(k, ['microservices', 'event_driven'])).toBe(true);
    expect(oneTier(k, ['layered', 'microkernel'])).toBe(true);
    expect(oneTier(k, ['microservices', 'layered'])).toBe(false);
    for (const plan of plansOf(run().rec)) for (const n of nodesOf(plan.root)) expect(oneTier(k, n.chosen!.styles)).toBe(true);
  });

  it('builds 3 plans from distributed down to atomic on the worked example, ranked by B', () => {
    const { rec, findings } = run();
    const plans = plansOf(rec);
    expect(plans.map((p) => p.id)).toEqual(['P1', 'P2', 'P3']);
    expect(plans.map((p) => p.b)).toEqual([...plans.map((p) => p.b)].sort((a, b) => b - a));
    for (const plan of plans) {
      // With 4 quanta, level 1 is distributed and has one child per quantum.
      expect(plan.root.chosen!.styles.every((s) => k.distributedStyles.has(s))).toBe(true);
      expect(plan.root.children.map((c) => c.scopeId)).toEqual(['Q1', 'Q2', 'Q3', 'Q4']);
      for (const n of nodesOf(plan.root)) {
        const c = n.chosen!;
        expect(c.styles.length).toBeLessThanOrEqual(k.params.comboMaxSize);
        expect(n.level).toBeLessThanOrEqual(k.params.comboMaxDepth);
        if (n.level > 1) expect(c.styles).not.toContain('microservices');
        expect(c.cross).toBeGreaterThanOrEqual(k.params.cMin);
        // The descent goes on exactly while the combination is distributed.
        const distributed = k.distributedStyles.has(c.styles[0]!);
        expect(n.children.length > 0).toBe(distributed && n.level < k.params.comboMaxDepth);
        if (!distributed) expect(n.stop).toBe('atomic');
      }
    }
    expect(findings.some((f) => f.ruleId === RULES.AFFINITY_PLACEHOLDER)).toBe(k.pairAffinity === null);
    expect(findings.some((f) => f.ruleId === RULES.NO_COMBINATION)).toBe(false);
  });

  it('scores a combination by the best member per characteristic, minus the cohesion, cross and size penalties', () => {
    const plan = plansOf(run().rec).find((p) => p.root.chosen!.styles.length > 1)!;
    const c = plan.root.chosen!;
    const piBeta = lambda(k.params) * k.params.piRaw;
    expect(c.fit).toBeCloseTo(c.servedBy.reduce((s, x) => s + x.w * x.score, 0), 12);
    expect(c.final).toBeCloseTo(c.fit - piBeta * (1 - c.cohesion) - piBeta * (1 - c.cross) - k.params.comboSizePenalty * (c.styles.length - 1), 12);
    for (const x of c.servedBy) expect(c.styles).toContain(x.style);
  });

  it('takes atomic styles only at the deepest level', () => {
    const plans = recommendStyles(workedExample, withParams({ comboMaxDepth: 2 })).recommendation!.combinations;
    for (const plan of plans) {
      for (const q of plan.root.children) {
        expect(q.chosen!.styles.some((s) => k.distributedStyles.has(s))).toBe(false);
        expect(q.children).toEqual([]);
      }
    }
  });

  it('uses style_pair_affinity.csv when it exists, in both directions', () => {
    const affinity = new Map([['event_driven|microservices', 1], ['microservices|event_driven', 1]]);
    const scorer = defaultScorer({ ...k, pairAffinity: affinity });
    expect(scorer.pairAffinity('microservices', 'event_driven')).toBe(1);
    expect(scorer.pairAffinity('layered', 'pipeline')).toBeUndefined();
    // Without the file, the nesting table stands in: min(C(a,b), C(b,a)).
    const compat = new Map([['microservices|event_driven', 0.5], ['event_driven|microservices', 0.75]]);
    expect(defaultScorer({ ...k, pairAffinity: null, compat }).pairAffinity('microservices', 'event_driven')).toBe(0.5);
  });

  it('takes another scorer without changing the search: no pair data leaves single styles only', () => {
    const pool = new Map();
    const scope = (id: string) => ({ id, weights: { scalability: 1 }, pooled: pool, excluded: new Set<never>() });
    const input: CombinationInput = { system: scope('system'), quanta: [scope('A'), scope('B')], vetoed: new Set() };
    const scorer = { ...defaultScorer(k), pairAffinity: () => undefined };
    const plans = searchCombinations(k, input, scorer);
    for (const plan of plans) for (const n of nodesOf(plan.root)) expect(n.chosen!.styles).toHaveLength(1);
  });

  it('with one quantum stops at an atomic level 1, and goes down to the unit under a distributed one the architect let in', () => {
    const { combinations } = run(oneQuantum({ scalability: 0.5, simplicity: 0.5 }, 'It needs several units.')).rec;
    const atomic = combinations.map((plan) => !k.distributedStyles.has(plan.root.chosen!.styles[0]!));
    expect(new Set(atomic)).toEqual(new Set([true, false]));
    combinations.forEach((plan, i) => {
      expect(plan.root.stop).toBe(atomic[i] ? 'atomic' : null);
      expect(plan.root.children.map((c) => c.scope)).toEqual(atomic[i] ? [] : ['unit']);
    });
  });

  it('keeps an approved single-deployable quantum to single-unit styles at every level', () => {
    const input = clone(workedExample);
    input.quanta[1].deploymentUnits = { value: 'single', status: 'APPROVED' };
    for (const plan of run(input).rec.combinations) {
      const q2 = plan.root.children.find((c) => c.scopeId === 'Q2')!;
      for (const n of nodesOf(q2)) for (const s of n.chosen!.styles) expect(['service_based', 'event_driven', 'space_based', 'orchestration_soa']).not.toContain(s);
    }
  });

  it('aggregates member scores by OWA with orness α: 1 = max, 0.5 = mean, 0 = min, linear in between', () => {
    expect(owa([0.8, 0.9], 1)).toBeCloseTo(0.9, 12);
    expect(owa([0.8, 0.9], 0.5)).toBeCloseTo(0.85, 12);
    expect(owa([0.8, 0.9], 0)).toBeCloseTo(0.8, 12);
    expect(owa([0.2, 0.6, 1], 0.75)).toBeCloseTo(0.5 * 1 + 0.5 * 0.6, 12);
    expect(owa([0.4], 0.3)).toBeCloseTo(0.4, 12);
  });

  it('with α ≤ 0.5 never ranks a combination above its best member at one level (Fit is at most the mean of member fits)', () => {
    const weights = { scalability: 0.35, evolutionary: 0.25, fault_tolerance: 0.2, overall_cost: 0.2 };
    const pool = buildPool(k, weights, { q: {}, org: {}, system: {} });
    const scope = { id: 'system', weights: pool.weights, pooled: pool.pooled, excluded: new Set<never>() };
    let mixed = 0;
    for (const alpha of [0.5, 0.25, 1]) {
      const kk = withParams({ comboOrness: alpha, comboSizePenalty: 0 });
      const ranked = rankCombinations(kk, defaultScorer(kk), STYLES, scope, null, false);
      const single = new Map(ranked.filter((c) => c.styles.length === 1).map((c) => [c.styles[0]!, c.final]));
      const beats = ranked.filter((c) => c.styles.length > 1 && c.final > Math.max(...c.styles.map((x) => single.get(x)!)) + 1e-12);
      if (alpha <= 0.5) expect(beats).toEqual([]);
      else mixed = beats.length;
    }
    // The bound is not vacuous: with α = 1 some combinations do beat their best member.
    expect(mixed).toBeGreaterThan(0);
  });
});
