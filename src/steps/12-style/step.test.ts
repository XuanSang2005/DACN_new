import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { QualityKind } from '../../contracts/characteristics.js';
import { parseCsv } from '../../core/csv.js';
import { DISTRIBUTED_L1, L2_STYLES, STYLES, type StyleRecommendation } from './contract.js';
import { buildPool, EMPTY_CONTEXT } from './evidence.js';
import { BOOK_SOURCE_ID, canon, ENGINE_CASE_IDS, KNOWLEDGE_DIR, knownCharacteristic, lambda, loadKnowledge, loadParams, PARAM_KEYS } from './knowledge.js';
import { NO_WINNER } from './rank.js';
import { RULES } from './rules.js';
import { decide, recommendationHash, recommendStyles } from './step.js';
import { defaultScorer, nodesOf, oneTier, owa, rankCombinations, searchCombinations, subsets, type CombinationInput } from './combine.js';
import type { Knowledge } from './knowledge.js';

// Gold: the report §5 worked example, as computed by the stage's Python engine (Beta scale, v0.13) with η = 0 and the
// system weights as the mean of the quanta's (no S0, no structural fit), stored in knowledge/style-selection/worked-example/
// by `parity_oracle.py <engine dir> --worked-example`.

// The worked example and the numbers below come from the Python engine, which saw practice cases PC01-PC19 only.
const k = loadKnowledge(KNOWLEDGE_DIR, { caseIds: ENGINE_CASE_IDS });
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
    expect(qualities.filter((q) => !scored(q)).sort()).toEqual(['auditability', 'data_integrity', 'deployment', 'interoperability', 'other', 'privacy', 'unknown']);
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

  it('with one quantum keeps every style at L1 and sets L2 = L1', () => {
    const input = clone(workedExample);
    input.quanta = [input.quanta[0]];
    input.edges = [];
    input.stores = [];
    input.mustLinks = [];
    const { rec } = run(input);
    expect(rec.s1.l1Candidates).toHaveLength(9);
    for (const b of rec.bundles) expect(b.quanta[0]!.best!.style).toBe(b.l1);
    expect(rec.cards).toEqual([]);
  });

  it('with one quantum raises the flags the same choice gets with several: its style is the quantum\'s style', () => {
    const input = {
      system: { id: 'x' }, quanta: [{ id: 'Q1', characteristics: [{ name: 'performance', weight: 1 }] }],
      edges: [] as object[], stores: [] as object[], mustLinks: [] as object[],
    };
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

describe('no clear winner among the bundles', () => {
  /** One quantum, so B = U_L1 and the book's stars set the gaps. */
  const oneQuantum = (weights: Record<string, number>) => ({
    system: { id: 'near-tie' },
    quanta: [{ id: 'Q1', characteristics: Object.entries(weights).map(([name, weight]) => ({ name, weight })) }],
  });
  const near = (input: unknown) => {
    const { rec, findings } = run(input);
    const [first, second] = rec.bundles;
    return { rec, gap: first && second ? first.b - second.b : null, found: findings.filter((f) => f.ruleId === RULES.NO_CLEAR_WINNER) };
  };

  it('names the first two bundles with their scores when they score exactly the same', () => {
    const { gap, found } = near(oneQuantum({ performance: 1 }));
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
    const { gap, found } = near(oneQuantum(weights));
    expect(gap).toBeCloseTo(expected, 12);
    expect(found).toHaveLength(count);
  });

  it('does not take a gap of 0.01 for less because of float rounding', () => {
    // 0.5675 − 0.5575: the sums give 0.009999999999999898.
    const { gap, found } = near(oneQuantum({ simplicity: 0.46, deployability: 0.54 }));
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
    const three = near(oneQuantum({ performance: 0.6, simplicity: 0.4 }));
    expect(three.found.map((f) => f.message)).toEqual([expect.stringMatching(/^bundles B1 microkernel \(\S+\), B2 pipeline \(\S+\), B3 space_based \(\S+\) score/)]);
    // B3 is less than 0.01 below B2 but not below B1.
    const chain = near(oneQuantum({ overall_cost: 0.9, evolutionary: 0.1 }));
    const [b1, b2, b3] = chain.rec.bundles.map((b) => b.b);
    expect(b2! - b3!).toBeLessThan(0.0095);
    expect(b1! - b3!).toBeGreaterThan(0.0105);
    expect(chain.found.map((f) => f.message)).toEqual([expect.stringMatching(/^bundles B1 pipeline \(\S+\), B2 microkernel \(\S+\) score/)]);
  });

  it('keeps the recommendation, and so its hash, as it is: the finding is not part of it', () => {
    // Decisions store this hash: with a new value, computing a run again drops the decisions made on it. Change it
    // only when the data, the scores or the flags change on purpose. Last change, 2026-12-27: with one quantum the
    // choice carries the structure flags it carries with several (here event_driven without an asynchronous dependency
    // and a shared store), so a one-quantum result computed again is not the one an earlier decision was made on.
    const { rec, found } = near(oneQuantum({ performance: 1 }));
    expect(found).toHaveLength(1);
    expect(rec.bundles[0]!.quanta[0]!.flags).toEqual(['L2_STYLE_UNSUPPORTED_BY_STRUCTURE']);
    expect(recommendationHash(rec)).toBe('59fb88edbd2faafdb0634ca251881f77c3b8ce862ffa7b4e3ee17dcc0a3d75d1');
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

  it('with one quantum lets level 1 be atomic and stops there', () => {
    const input = clone(workedExample);
    input.quanta = [input.quanta[3]];
    input.edges = [];
    input.stores = [];
    input.mustLinks = [];
    const plans = run(input).rec.combinations;
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) {
      const atomic = !k.distributedStyles.has(plan.root.chosen!.styles[0]!);
      expect(plan.root.stop === 'atomic').toBe(atomic);
      if (!atomic) expect(plan.root.children[0]!.scope).toBe('unit');
    }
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
