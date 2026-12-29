import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv } from '../../core/csv.js';
import { STYLES, type Style } from './contract.js';

// Reads the style-selection datasets and expert parameters (knowledge/style-selection/, copied from
// the stage's deliverables). Values stay on the star scale in parameters.csv; `lambda`
// converts them to the Beta scale (report 3.5).

export const KNOWLEDGE_DIR = fileURLToPath(new URL('../../../knowledge/style-selection/', import.meta.url));

/** source_id of the book's star table (01_book). Model A rows with this source repeat the book and are skipped. */
export const BOOK_SOURCE_ID = 'FSA1_2020';

export const BOOK_ROWS = [
  'deployability', 'elasticity', 'evolutionary', 'fault_tolerance', 'modularity', 'overall_cost',
  'performance', 'reliability', 'scalability', 'simplicity', 'testability',
] as const;

const BOOK_NAME: Record<string, Style> = {
  Layered: 'layered', Pipeline: 'pipeline', Microkernel: 'microkernel', 'Service-based': 'service_based',
  'Event-driven': 'event_driven', 'Space-based': 'space_based',
  'Orchestration-driven service-oriented': 'orchestration_soa', Microservices: 'microservices',
};

export interface Params {
  /** E2 Beta prior strength. */
  alpha: number;
  /** E1 strengths. */
  mBook: number;
  /** Model A strength per row status. */
  mModelA: Record<string, number>;
  mCaseMax: number;
  mGuideline: number;
  /** E6. */
  nMin: number;
  tossUpRaw: number;
  /** E11 characteristics a quantum inherits from L1. */
  inherited: Set<string>;
  /** E12 compatibility penalty, star scale. */
  piRaw: number;
  /** E13 L2 flags, star scale (WEAK_COMPAT is not rescaled). */
  l2TossUpRaw: number;
  weakCompat: number;
  lowFitRaw: number;
  /** E14 bundle mix. */
  mu: number;
  /** E17 level cut-offs (natural, conditional) and exclusion threshold. */
  cNatural: number;
  cConditional: number;
  cMin: number;
  /** E3, E4, E5 S2 filter. */
  delta: number;
  kMin: number;
  covMin: number;
  /** E19 value of each review answer. */
  answerValues: Record<'fits_naturally' | 'extra_effort' | 'risky' | 'should_not', number>;
  /** E21 alternatives shown per card. */
  alternativesShown: number;
  /** E12, E14 values tried by the bundle-order sensitivity sweep. */
  sweep: { piRaw: number[]; mu: number[] };
  /** E24 style combinations per level (ADR 0011): most styles in one combination, penalty per extra style, deepest level. */
  comboMaxSize: number;
  comboSizePenalty: number;
  comboMaxDepth: number;
  /** E24 orness α of the OWA that turns member scores into the combination's score: 1 = max, 0.5 = mean. */
  comboOrness: number;
  /** E25 share of the system weight that sources must rate the first style on for it to be a recommendation (ADR 0021). */
  ratedMin: number;
}

/** λ = m_book / (m_book + 2α): a book-only cell scores 0.5 + λ·(v − 0.5). */
export const lambda = (p: Pick<Params, 'mBook' | 'alpha'>): number => p.mBook / (p.mBook + 2 * p.alpha);

/** One piece of evidence about how well `style` delivers `char`: value x ∈ [0,1] with strength m. */
export interface Item {
  source: 'book' | 'model_A' | 'case' | 'guideline';
  ref: string;
  style: Style;
  char: string;
  x: number;
  m: number;
}

export interface CardCheckData { id: string; via: string; question: string; status: string; answer: string }

export interface Knowledge {
  params: Params;
  /** Book stars (1..5) per style and book row; modular_monolith is the D2 placeholder. */
  book: Record<Style, Record<string, number>>;
  /** Book and Model A items: they do not depend on the scope. */
  staticItems: Item[];
  cases: Record<string, string>[];
  guidelines: Record<string, string>[];
  /** C(L1, L2) from the compatibility v3 table. */
  compat: Map<string, number>;
  /** E10: characteristic → book rows with a strength. Read by the S2 filter only. */
  charMap: Map<string, { row: string; strength: number }[]>;
  /**
   * Style → canonical characteristics some source rates for it: book rows, Model A, practice cases or guidelines.
   * `consistency` is in it by a precondition and a claimed case, which score nothing; no step 6 quality is.
   */
  rated: Map<Style, Set<string>>;
  /** D5: L1|L2 pairs with a published source. */
  sourceSupport: Set<string>;
  /** L2-V card checks per L1|L2 pair. */
  checks: Record<string, CardCheckData[]>;
  /** Styles whose quanta share state through an implicit global network (style_features.csv): eventual consistency. */
  eventualStyles: Set<Style>;
  /** Styles that deploy on several nodes (style_features.csv distribution = multiple_nodes); the others are atomic. */
  distributedStyles: Set<Style>;
  /**
   * Intra-level affinity A(s, t) of two styles used together at one level, keyed both ways by pairKey.
   * Null while 04_compatibility/style_pair_affinity.csv does not exist (ADR 0011: then derived from `compat`).
   */
  pairAffinity: Map<string, number> | null;
  notes: string[];
}

export const pairKey = (l1: string, l2: string): string => `${l1}|${l2}`;

/** Keys of parameters.csv; a key listed in LIST_KEYS may have several rows. */
export const PARAM_KEYS = [
  'm_book', 'm_model_a_extracted', 'm_model_a_derived', 'm_model_a_measured', 'm_case_max', 'm_guideline', 'alpha',
  'delta', 'k_min', 'cov_min', 'n_min', 'toss_up', 'inherited', 'pi', 'sweep_pi',
  'l2_toss_up', 'weak_compat', 'low_fit', 'mu', 'sweep_mu', 'c_natural', 'c_conditional', 'c_min',
  'answer_fits_naturally', 'answer_extra_effort', 'answer_risky', 'answer_should_not', 'alternatives_shown',
  'combo_max_size', 'combo_size_penalty', 'combo_max_depth', 'combo_orness', 'rated_min',
] as const;
export type ParamKey = (typeof PARAM_KEYS)[number];
const LIST_KEYS: ReadonlySet<ParamKey> = new Set(['sweep_pi', 'sweep_mu', 'inherited']);

/**
 * Reads parameters.csv: one value per row (`id,key,value`), so experts tune numbers without touching code.
 * expert_parameters.csv is the description of the same parameters for people and is not parsed.
 */
export function loadParams(dir: string = KNOWLEDGE_DIR): Params {
  const values = new Map<string, string[]>();
  for (const r of readCsv(dir, 'parameters.csv')) {
    const key = (r.key ?? '').trim();
    values.set(key, [...(values.get(key) ?? []), (r.value ?? '').trim()]);
  }
  const unknown = [...values.keys()].filter((key) => !(PARAM_KEYS as readonly string[]).includes(key));
  const missing = PARAM_KEYS.filter((key) => !values.has(key));
  const repeated = PARAM_KEYS.filter((key) => !LIST_KEYS.has(key) && (values.get(key)?.length ?? 0) > 1);
  if (unknown.length || missing.length || repeated.length) {
    throw new Error(`parameters.csv: ${[
      missing.length ? `missing ${missing.join(', ')}` : '',
      unknown.length ? `unknown ${unknown.join(', ')}` : '',
      repeated.length ? `more than one row for ${repeated.join(', ')}` : '',
    ].filter(Boolean).join('; ')}`);
  }
  const texts = (key: ParamKey): string[] => values.get(key)!;
  const nums = (key: ParamKey): number[] => texts(key).map((text) => {
    const n = Number(text);
    if (text === '' || !Number.isFinite(n)) throw new Error(`parameters.csv: ${key} is not a number: "${text}"`);
    return n;
  });
  const num = (key: ParamKey): number => nums(key)[0]!;
  return {
    alpha: num('alpha'),
    mBook: num('m_book'),
    mModelA: { EXTRACTED: num('m_model_a_extracted'), DERIVED: num('m_model_a_derived'), MEASURED: num('m_model_a_measured') },
    mCaseMax: num('m_case_max'),
    mGuideline: num('m_guideline'),
    nMin: num('n_min'),
    tossUpRaw: num('toss_up'),
    inherited: new Set(texts('inherited')),
    piRaw: num('pi'),
    l2TossUpRaw: num('l2_toss_up'),
    weakCompat: num('weak_compat'),
    lowFitRaw: num('low_fit'),
    mu: num('mu'),
    cNatural: num('c_natural'),
    cConditional: num('c_conditional'),
    cMin: num('c_min'),
    delta: num('delta'),
    kMin: num('k_min'),
    covMin: num('cov_min'),
    answerValues: {
      fits_naturally: num('answer_fits_naturally'),
      extra_effort: num('answer_extra_effort'),
      risky: num('answer_risky'),
      should_not: num('answer_should_not'),
    },
    alternativesShown: num('alternatives_shown'),
    comboMaxSize: num('combo_max_size'),
    comboSizePenalty: num('combo_size_penalty'),
    comboMaxDepth: num('combo_max_depth'),
    comboOrness: num('combo_orness'),
    ratedMin: num('rated_min'),
    sweep: { piRaw: nums('sweep_pi'), mu: nums('sweep_mu') },
  };
}


/**
 * Vocabulary of the evidence files → canonical characteristic(s) with a share (same as the engine):
 * maintainability and modifiability are split over modularity and evolutionary.
 */
const ALIASES: Record<string, [string, number][]> = {
  evolvability: [['evolutionary', 1]],
  modifiability: [['evolutionary', 0.5], ['modularity', 0.5]],
  cost: [['overall_cost', 1]],
  maintainability: [['modularity', 0.5], ['evolutionary', 0.5]],
};

export const normName = (name: string): string => name.trim().toLowerCase().replace(/[\s-]+/g, '_');

export function canon(name: string): [string, number][] {
  const n = normName(name);
  return ALIASES[n] ?? [[n, 1]];
}

/**
 * False when no source rates the characteristic for any of `styles`, so it scores the neutral 0.5 for each
 * of them. Step 6 qualities such as privacy are rated for no style.
 * A row of char_map.csv is not a rating: only the S2 filter reads that file, the L1 and L2 scores do not.
 */
export const knownCharacteristic = (k: Pick<Knowledge, 'rated'>, name: string, styles: readonly Style[]): boolean =>
  canon(name).some(([c]) => styles.some((s) => k.rated.get(s)?.has(c)));

const isStyle = (s: string): s is Style => (STYLES as readonly string[]).includes(s);

function readCsv(dir: string, file: string): Record<string, string>[] {
  return parseCsv(readFileSync(join(dir, file), 'utf8'));
}

/**
 * The practice cases the Python engine's fixtures (worked example, parity/cases.json) were computed on.
 * Cases added later change the numbers, so those fixtures load only these (`loadKnowledge(dir, { caseIds })`).
 */
export const ENGINE_CASE_IDS: ReadonlySet<string> = new Set(Array.from({ length: 19 }, (_, i) => `PC${String(i + 1).padStart(2, '0')}`));
/** The Model A source those fixtures were computed on, for the same reason (`loadKnowledge(dir, { modelASources })`). */
export const ENGINE_MODEL_A_SOURCES: ReadonlySet<string> = new Set(['ALRAZGAN2025_T4']);

export function loadKnowledge(dir: string = KNOWLEDGE_DIR, opts: { caseIds?: ReadonlySet<string>; modelASources?: ReadonlySet<string> } = {}): Knowledge {
  const params = loadParams(dir);
  const notes: string[] = [];

  const book = {} as Record<Style, Record<string, number>>;
  for (const r of readCsv(dir, '01_book/architecture_style_ratings.csv')) {
    const style = BOOK_NAME[r.architecture_style ?? ''];
    if (!style) continue;
    // Stored as stars/5.
    book[style] = Object.fromEntries(BOOK_ROWS.map((c) => [c, Math.round(Number(r[c]) * 5)]));
  }
  // D2: modular_monolith is not in the 1st edition, so its row is a visible placeholder.
  book.modular_monolith = { ...book.layered, modularity: 3, evolutionary: 2 };
  notes.push('modular_monolith book row is the D2 placeholder (layered, modularity 3, evolutionary 2)');

  const staticItems: Item[] = [];
  for (const style of STYLES) {
    const tag = style === 'modular_monolith' ? ' (D2 placeholder)' : '';
    for (const [c, stars] of Object.entries(book[style])) {
      staticItems.push({ source: 'book', ref: `${c}=${stars}★${tag}`, style, char: c, x: (stars - 1) / 4, m: params.mBook });
    }
  }
  for (const r of readCsv(dir, '02_model_A/model_A_style_quality.csv')) {
    const m = params.mModelA[r.status ?? '']; // UNKNOWN rows are skipped
    const style = r.style ?? '';
    // Rows copied from the book's own star table (D1) are the book channel again: count that source once.
    if (m === undefined || !isStyle(style) || r.source_id === BOOK_SOURCE_ID) continue;
    if (opts.modelASources && !opts.modelASources.has(r.source_id ?? '')) continue;
    for (const [c, share] of canon(r.quality_attribute ?? '')) {
      staticItems.push({ source: 'model_A', ref: `${r.source_id}:${r.quality_attribute}=${r.rating}`, style, char: c, x: Number(r.x_norm), m: m * share });
    }
  }

  const compat = new Map<string, number>();
  for (const r of readCsv(dir, '04_compatibility/style_compatibility.csv')) {
    compat.set(pairKey(r.system_style_L1 ?? '', r.quantum_style_L2 ?? ''), Number(r.value));
  }

  const charMap = new Map<string, { row: string; strength: number }[]>();
  for (const r of readCsv(dir, 'char_map.csv')) {
    const key = normName(r.characteristic ?? '');
    charMap.set(key, [...(charMap.get(key) ?? []), { row: r.book_row ?? '', strength: Number(r.strength) }]);
  }

  const sourceSupport = new Set(readCsv(dir, '04_compatibility/source_support.csv').map((r) => pairKey(r.system_style_L1 ?? '', r.quantum_style_L2 ?? '')));

  const rawChecks = JSON.parse(readFileSync(join(dir, '04_compatibility/compatibility_checks.json'), 'utf8')) as Record<string, { checks: CardCheckData[] }>;
  const checks = Object.fromEntries(Object.entries(rawChecks).map(([k, v]) => [k, v.checks]));

  const eventualStyles = new Set<Style>(
    readCsv(dir, '04_compatibility/style_features.csv')
      .filter((r) => (r.supported_data_transfers ?? '').includes('implicit_global_network') && isStyle(r.style ?? ''))
      .map((r) => r.style as Style),
  );

  const distributedStyles = new Set<Style>(
    readCsv(dir, '04_compatibility/style_features.csv')
      .filter((r) => r.distribution === 'multiple_nodes' && isStyle(r.style ?? ''))
      .map((r) => r.style as Style),
  );

  let pairAffinity: Map<string, number> | null = null;
  if (existsSync(join(dir, '04_compatibility/style_pair_affinity.csv'))) {
    pairAffinity = new Map();
    for (const r of readCsv(dir, '04_compatibility/style_pair_affinity.csv')) {
      const v = Number(r.value);
      pairAffinity.set(pairKey(r.style_a ?? '', r.style_b ?? ''), v);
      pairAffinity.set(pairKey(r.style_b ?? '', r.style_a ?? ''), v);
    }
  }

  const cases = readCsv(dir, '03_practices/practice_cases.csv').filter((c) => !opts.caseIds || opts.caseIds.has(c.case_id ?? ''));
  const guidelines = readCsv(dir, '03_practices/practice_guidelines.csv');
  const rated = new Map<Style, Set<string>>(STYLES.map((s) => [s, new Set<string>()]));
  const rate = (style: string | undefined, text: string | undefined) => {
    if (!isStyle(style ?? '')) return;
    for (const c of (text ?? '').split(';').filter(Boolean)) for (const [cc] of canon(c)) rated.get(style as Style)!.add(cc);
  };
  for (const i of staticItems) rated.get(i.style)!.add(i.char);
  for (const c of cases) {
    rate(c.style_to_norm, `${c.improved ?? ''};${c.degraded ?? ''}`);
    rate(c.style_from_norm, c.drivers);
  }
  for (const g of guidelines) rate(g.style, g.affected_characteristics);

  return { params, book, staticItems, compat, charMap, rated, sourceSupport, checks, eventualStyles, distributedStyles, pairAffinity, notes, cases, guidelines };
}
