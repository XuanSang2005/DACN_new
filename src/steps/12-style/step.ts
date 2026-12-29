import { createHash } from 'node:crypto';
import type { Finding } from '../../contracts/finding.js';
import {
  DecisionRequest, MULTI_UNIT_L2, REVIEW_ANSWERS, ReviewAnswers, StyleInput, L2_STYLES, STYLES,
  type CharacteristicInput, type DecisionRecord, type QuantumInput, type ReviewAnswer, type ReviewAnswerValue, type ReviewCard,
  type ScopeWeights, type Style, type StyleRecommendation,
} from './contract.js';
import { buildPool, kendallTau, rankByCharacteristics, type ScopeContext, type SourceName } from './evidence.js';
import { knownCharacteristic, lambda, normName, pairKey, type Knowledge } from './knowledge.js';
import {
  bookFilter, buildBundles, bundleOrderStability, closeToFirst, l1Range, NO_WINNER, overrideFor, ratedShare, scoreL2, thinEvidence, type Overrides,
  type Prepared, type PreparedQuantum,
} from './rank.js';
import { finding, flagFinding, RULES } from './rules.js';
import { nodesOf, searchCombinations } from './combine.js';

export interface StyleResult {
  /**
   * False only when the input or the review answers fail the schema, so there is no recommendation record.
   * An INCOMPATIBLE result (blocking gap, no L1 candidate) is ok: true, with a blocking finding that says why.
   */
  ok: boolean;
  recommendation: StyleRecommendation | null;
  findings: Finding[];
}

const schemaFindings = (issues: { path: PropertyKey[]; message: string }[], what: string): Finding[] =>
  issues.map((issue) => finding(RULES.SCHEMA, 'blocking', '/' + issue.path.map(String).join('/'), `${issue.path.map(String).join('.') || what}: ${issue.message}.`));

/** A share in whole percent, rounded down: one below a limit never reads as the limit. */
const percent = (share: number): string => `${Math.floor(share * 100 + 1e-9)} %`;

/**
 * Stage 4.6: architecture style selection (style report v0.13). No LLM.
 * `rawInput` is the stage 4.5 hand-off (quanta with reviewed weights w_q,c); `rawReview` the L2-V answers so far.
 * The system weights for S2 and L1 are the mean of the quanta's weights; there is no S0 form and no structural fit.
 * With one quantum only the monolithic styles are ranked, unless the input gives a reason for the distributed ones; and
 * when sources rate the first style on too little of the system weight the result is NOT_ENOUGH_EVIDENCE, a ranking
 * without a recommendation (ADR 0021).
 * Project-scope answers rerun L2 with their compatibility value; shared-scope answers are queued.
 */
export function recommendStyles(rawInput: unknown, k: Knowledge, rawReview: unknown = { answers: [] }): StyleResult {
  const parsed = StyleInput.safeParse(rawInput);
  if (!parsed.success) return { ok: false, recommendation: null, findings: schemaFindings(parsed.error.issues, 'input') };
  const reviewParsed = ReviewAnswers.safeParse(rawReview);
  if (!reviewParsed.success) return { ok: false, recommendation: null, findings: schemaFindings(reviewParsed.error.issues, 'review') };

  const input = parsed.data;
  const findings: Finding[] = [];
  const P = k.params;

  // References: code checks every quantum id; a bad reference is dropped with a finding.
  const quanta = input.quanta.filter((q, i) => {
    if (input.quanta.findIndex((o) => o.id === q.id) === i) return true;
    findings.push(finding(RULES.DUPLICATE_QUANTUM, 'warning', `/quanta/${i}`, `quantum ${q.id} appears twice; the later one is dropped.`, q.id));
    return false;
  });
  const ids = new Set(quanta.map((q) => q.id));
  const known = (path: string, refs: string[]) => {
    const bad = refs.filter((r) => !ids.has(r));
    for (const r of bad) findings.push(finding(RULES.UNKNOWN_QUANTUM, 'warning', path, `${r} is not a quantum id; the record is dropped.`));
    return bad.length === 0;
  };
  const edges = input.edges.filter((e, i) => known(`/edges/${i}`, [e.from, e.to]));
  const stores = input.stores.filter((s, i) => known(`/stores/${i}`, s.quanta));
  const mustLinks = input.mustLinks.filter((m, i) => known(`/mustLinks/${i}`, [...m.quanta]));
  // A gap keeps its blocking effect: only its unknown quantum references are dropped.
  const gaps = input.gaps.map((g, i) => {
    const bad = g.quanta.filter((r) => !ids.has(r));
    for (const r of bad) findings.push(finding(RULES.UNKNOWN_QUANTUM, 'warning', `/gaps/${i}/quanta`, `${r} is not a quantum id; the reference is dropped and the gap is kept.`, g.id));
    return bad.length ? { ...g, quanta: g.quanta.filter((r) => ids.has(r)) } : g;
  });

  // S1.1: the system styles to choose from. With one quantum the distributed ones need a reason, or an approved
  // constraint that already says the quantum is deployed as several units. L2 = L1 then, so the quantum has the same range.
  const only = quanta.length === 1 ? quanta[0]! : null;
  const severalUnits = only?.deploymentUnits?.value === 'multiple' && only.deploymentUnits.status === 'APPROVED';
  const range = l1Range(quanta.length, k, input.distributed !== undefined || severalUnits);
  const notConsidered = only ? STYLES.filter((s) => !range.includes(s)) : [];
  const l2Range = L2_STYLES.filter((s) => !notConsidered.includes(s));

  // Weights: each quantum's w_q,c from the hand-off; the system's, for S2 and L1, the mean over the quanta.
  // A characteristic no source rates keeps its weight but scores 0.5 for every style.
  const weights: ScopeWeights[] = [];
  const insufficient: string[] = [];
  const quantumWeights = new Map<string, ScopeWeights>();
  const weighted: ScopeWeights[] = [];
  for (const q of quanta) {
    if (q.characteristics.length === 0) {
      insufficient.push(q.id);
      findings.push(finding(RULES.INSUFFICIENT_EVIDENCE, 'warning', `/quanta/${q.id}`, `quantum ${q.id} has no characteristic, so it gets no L2 recommendation.`, q.id));
      continue;
    }
    const sw = handoffWeights(q, findings);
    weighted.push(sw);
    if (!unknownCharacteristics(k, sw, l2Range, `/quanta/${q.id}/characteristics`, findings)) {
      insufficient.push(q.id);
      findings.push(finding(RULES.INSUFFICIENT_EVIDENCE, 'warning', `/quanta/${q.id}`, `no source rates any characteristic of quantum ${q.id}, so it gets no L2 recommendation.`, q.id));
      continue;
    }
    quantumWeights.set(q.id, sw);
  }
  const system = systemWeights(weighted);
  weights.push(system, ...quantumWeights.values());
  const systemKnown = system.characteristics.length > 0
    && unknownCharacteristics(k, system, range, '/system/characteristics', findings);

  const base: Omit<StyleRecommendation, 'state'> = {
    system: { id: input.system.id, name: input.system.name },
    assumptions: ['QUANTUM_IS_DEPLOYMENT_UNIT', ...(only && input.distributed ? [`DISTRIBUTED_WITH_ONE_QUANTUM: ${input.distributed.reason}`] : [])],
    weights, insufficientQuanta: insufficient,
    s1: { l1Candidates: [], l2Excluded: {} },
    s2: { coverage: 0, advisory: false, rows: [] },
    l1: [], top3: [], bundles: [], combinations: [], cards: [], proposals: [],
    diagnostics: { sourceAgreement: {}, weightSensitivity: null, bundleOrderStability: null, guidelinesNotEvaluated: 0 },
    params: { lambda: lambda(P), piBeta: lambda(P) * P.piRaw, mu: P.mu, alpha: P.alpha, cMin: P.cMin },
  };

  // S1.3: a blocking gap stops the stage.
  const blocking = gaps.filter((g) => g.blocking);
  if (blocking.length > 0) {
    for (const g of blocking) findings.push(finding(RULES.BLOCKING_GAP, 'blocking', `/gaps/${g.id}`, `gap ${g.id} is blocking (${g.description || 'no description'}), so the result is INCOMPATIBLE.`, g.id));
    return { ok: true, recommendation: { state: 'INCOMPATIBLE', ...base }, findings };
  }

  if (notConsidered.length > 0) base.s1.notConsidered = { reason: 'ONE_QUANTUM', styles: notConsidered };

  // With no characteristic any source rates, every style scores the same and the order is meaningless.
  if (!systemKnown) {
    findings.push(finding(RULES.INSUFFICIENT_EVIDENCE, 'blocking', '/system/characteristics', 'no source rates any characteristic of any quantum for the system styles, so every style scores the same; the result is INCOMPATIBLE.'));
    return { ok: true, recommendation: { state: 'INCOMPATIBLE', ...base }, findings };
  }

  const l2Excluded: Record<string, Style[]> = {};
  const ctxOf = (q: Record<string, unknown>): ScopeContext => ({ q, org: input.org, system: input.facts });

  // S2 on the system weights.
  const s2 = bookFilter(k, system.characteristics, range);
  for (const r of s2.rows.filter((row) => row.vetoedBy)) {
    findings.push(finding(RULES.VETO, 'info', `/s2/${r.style}`, `${r.style} is vetoed: 1★ in the book on must-have ${r.vetoedBy}.`, r.style));
  }
  if (s2.advisory) findings.push(finding(RULES.S2_ADVISORY, 'info', '/s2', `book rows cover ${s2.coverage.toFixed(2)} of the system weight (< ${P.covMin}), so S2 only vetoes.`));
  const l1Candidates = s2.rows.filter((r) => r.kept).map((r) => r.style);
  base.s1 = { ...base.s1, l1Candidates: range, l2Excluded };
  base.s2 = s2;
  if (l1Candidates.length === 0) {
    const leftOut = notConsidered.length > 0 ? '; there is one quantum, so the distributed styles were not considered' : '';
    findings.push(finding(RULES.NO_CANDIDATE, 'blocking', '/s2', `no system style is left after the hard gate and the book filter${leftOut}.`));
    return { ok: true, recommendation: { state: 'INCOMPATIBLE', ...base }, findings };
  }

  const systemW = toRecord(system);
  const systemCtx = ctxOf(input.profile);
  const systemPool = buildPool(k, systemW, systemCtx);
  const { rows: charRows } = rankByCharacteristics(k, systemW, systemCtx, l1Candidates);

  const prepared: PreparedQuantum[] = [];
  for (const q of quanta) {
    const sw = quantumWeights.get(q.id);
    if (!sw) continue;
    const gateExcluded = new Set<Style>();
    const du = q.deploymentUnits;
    // S1.2.
    if (du && (du.value === 'single' || du.value === 'multiple')) {
      const removed = L2_STYLES.filter((s) => (du.value === 'single') === MULTI_UNIT_L2.includes(s));
      if (du.status === 'APPROVED') removed.forEach((s) => gateExcluded.add(s));
      else findings.push(finding(RULES.CONSTRAINT_UNDER_REVIEW, 'warning', `/quanta/${q.id}/deploymentUnits`, `deployment units "${du.value}" is under review, so ${removed.join(', ')} stay candidates.`, q.id));
    }
    if (gateExcluded.size > 0) l2Excluded[q.id] = [...gateExcluded];
    const w = toRecord(sw);
    const ctx = ctxOf(q.profile);
    prepared.push({
      id: q.id, weights: w, ctx, gateExcluded,
      edaStructure: edges.some((e) => e.from === q.id && e.to === q.id && e.mode === 'ASYNC')
        && stores.some((s) => s.policy === 'KEEP_SHARED' && s.quanta.includes(q.id)),
      atomic: mustLinks.some((m) => m.quanta[0] === q.id && m.quanta[1] === q.id),
      pool: buildPool(k, w, ctx),
    });
  }

  const p: Prepared = {
    k, systemWeights: systemW, systemCtx, systemPool, l1Candidates, charRows, quanta: prepared,
    single: quanta.length === 1,
    syncCrossing: edges.filter((e) => e.from !== e.to && e.mode === 'SYNC').length,
  };
  const settings = { piRaw: P.piRaw, mu: P.mu };

  // L2-V answers: project scope becomes an override; shared scope a proposal.
  const firstPass = buildBundles(p, settings, new Map());
  const overrides: Overrides = new Map();
  const answered = new Set<string>();
  const answers = reviewParsed.data.answers;
  // One answer per card: the last one counts.
  const lastFor = new Map(answers.map((a, i) => [`${a.l1}|${a.quantumId}`, i]));
  answers.forEach((a, i) => {
    const path = `/review/answers/${i}`;
    if (lastFor.get(`${a.l1}|${a.quantumId}`) !== i) {
      findings.push(finding(RULES.REVIEW_DUPLICATE, 'warning', path, `a later answer also names ${a.l1} × ${a.quantumId}; this one is replaced by it.`));
      return;
    }
    const bundle = firstPass.bundles.find((b) => b.l1 === a.l1);
    const choice = bundle?.quanta.find((c) => c.quantumId === a.quantumId);
    if (!bundle || !choice || p.single) {
      findings.push(finding(RULES.REVIEW_UNKNOWN_CARD, 'warning', path, `no review card for ${a.l1} × ${a.quantumId}; the answer is ignored.`));
      return;
    }
    if (a.l2 !== choice.best?.style) {
      findings.push(finding(RULES.REVIEW_WRONG_STYLE, 'warning', `${path}/l2`, `the card for ${a.l1} × ${a.quantumId} proposes ${choice.best?.style ?? 'no style'}, not ${a.l2}; the answer is ignored.`));
      return;
    }
    answered.add(`${a.l1}|${a.quantumId}`);
    const computed = k.compat.get(pairKey(a.l1, a.l2));
    if (computed !== undefined && answerLevel(computed, k) !== a.answer && a.explanation.trim() === '') {
      findings.push(finding(RULES.REVIEW_NO_EXPLANATION, 'warning', path, `answer "${a.answer}" differs from the system's view of ${a.l1} × ${a.l2} but has no explanation.`));
    }
    if (a.scope === 'shared') {
      base.proposals.push(a);
      return;
    }
    if (a.alternative) {
      const ok = scoreL2(p, a.l1, prepared.find((q) => q.id === a.quantumId)!, settings.piRaw).candidates.some((c) => c.style === a.alternative);
      if (!ok) findings.push(finding(RULES.REVIEW_BAD_ALTERNATIVE, 'warning', `${path}/alternative`, `${a.alternative} is not admissible for ${a.quantumId} under ${a.l1}; the computed choice stays.`));
    }
    overrides.set(`${a.l1}|${a.quantumId}`, { l2: a.l2, c: P.answerValues[a.answer], alternative: a.alternative });
  });

  const { l1, bundles } = buildBundles(p, settings, overrides);
  const top3 = l1.slice(0, 3).map((r) => r.style);

  // Whether the evidence carries the first bundle: what sources rate its own system style on, not what they rate another
  // one on (ADR 0021). In a near tie the verdict still goes by the first; STEP12-NO-CLEAR-WINNER says what the order is worth.
  const lead = l1.findIndex((r) => r.style === bundles[0]!.l1);
  const evidence = thinEvidence(k, l1[lead]!);
  if (evidence) {
    findings.push(finding(RULES.NOT_ENOUGH_EVIDENCE, 'warning', `/l1/${lead}`, `sources rate ${evidence.style}, the system style of the first bundle, on only ${percent(evidence.ratedShare)} of the system weight, `
      + `less than the ${percent(evidence.minShare)} a recommendation needs, so the ranking is information only; nothing rates it on ${evidence.unrated.join(', ')}.`, evidence.style));
  }

  // A near tie for first place. A finding, not a flag on the bundles: decisions store a hash of the recommendation.
  const tied = closeToFirst(bundles);
  if (tied.length > 1) {
    const scored = tied.map((b) => `${b.id} ${b.l1} (${b.b.toFixed(3)})`).join(', ');
    findings.push(finding(RULES.NO_CLEAR_WINNER, 'warning', '/bundles/0', `bundles ${scored} score less than ${NO_WINNER} apart, so the order between them is not a recommendation.`, tied[0]!.id));
  }

  // Findings from the engine's flags.
  l1.forEach((r, i) => {
    for (const flag of r.flags) findings.push(flagFinding(flag, `/l1/${i}`, `${r.style} (U_L1 ${r.uL1.toFixed(3)}, N ${r.n.toFixed(2)}) is flagged ${flag}.`, r.style));
  });
  bundles.forEach((b, bi) => {
    for (const flag of b.flags) findings.push(flagFinding(flag, `/bundles/${bi}`, `bundle ${b.id} (${b.l1}) has crossing SYNC edges under an event-driven system style.`, b.id));
    b.quanta.forEach((c, qi) => {
      const path = `/bundles/${bi}/quanta/${qi}`;
      if (!c.best) {
        findings.push(finding(RULES.NO_L2, 'warning', path, `no admissible L2 style for ${c.quantumId} under ${b.l1}.`, `${b.id}:${c.quantumId}`));
        return;
      }
      for (const flag of c.flags) findings.push(flagFinding(flag, path, `${c.quantumId} under ${b.l1}: ${c.best.style} is flagged ${flag}.`, `${b.id}:${c.quantumId}`));
    });
  });
  const preconditions = new Map<string, string>();
  for (const pool of [systemPool, ...prepared.map((q) => q.pool)]) {
    for (const w of pool.warnings) if (l1Candidates.includes(w.style as Style) || l2Range.includes(w.style as Style)) preconditions.set(`${w.rule}|${w.style}`, w.text);
  }
  for (const [key, text] of preconditions) {
    const [rule, style] = key.split('|');
    findings.push(finding(RULES.PRECONDITION, 'warning', `/guidelines/${rule}`, `${rule} (${style}): ${text}`, style));
  }
  const usesPlaceholder = top3.includes('modular_monolith') || bundles.some((b) => b.quanta.some((c) => c.best?.style === 'modular_monolith'));
  if (usesPlaceholder) findings.push(finding(RULES.PLACEHOLDER_DATA, 'info', '/', k.notes[0] ?? 'placeholder data used.'));

  // Style combinations per level (ADR 0011), next to the single-style bundles.
  const vetoed = new Set(bookFilter(k, system.characteristics, [...STYLES]).rows.filter((r) => r.vetoedBy).map((r) => r.style));
  const combinations = searchCombinations(k, {
    system: { id: 'system', weights: systemPool.weights, pooled: systemPool.pooled, excluded: new Set(notConsidered) },
    quanta: prepared.map((q) => ({ id: q.id, weights: q.pool.weights, pooled: q.pool.pooled, excluded: q.gateExcluded })),
    vetoed,
  });
  if (!k.pairAffinity) findings.push(finding(RULES.AFFINITY_PLACEHOLDER, 'info', '/combinations', 'style_pair_affinity.csv is missing, so the affinity of two styles at one level is min(C(a,b), C(b,a)) of the nesting table.'));
  combinations.forEach((plan, pi) => {
    for (const node of nodesOf(plan.root)) {
      if (!node.chosen) findings.push(finding(RULES.NO_COMBINATION, 'warning', `/combinations/${pi}`, `plan ${plan.id}: no admissible style combination for ${node.scopeId} at level ${node.level}.`, `${plan.id}:${node.scopeId}`));
    }
  });

  const cards = p.single ? [] : reviewCards(p, bundles, settings.piRaw, overrides, answered);
  const open = cards.filter((c) => c.required && !c.answered);
  if (open.length > 0) findings.push(finding(RULES.REQUIRED_CARDS_OPEN, 'info', '/cards', `${open.length} of ${cards.length} review cards are required and still unanswered.`));

  const recommendation: StyleRecommendation = {
    state: evidence ? 'NOT_ENOUGH_EVIDENCE' : 'RECOMMENDED',
    ...base,
    l1, top3, bundles, combinations, cards,
    diagnostics: {
      sourceAgreement: sourceAgreement(k, systemW, systemCtx, l1Candidates),
      weightSensitivity: weightSensitivity(k, systemW, systemCtx, l1Candidates, charRows.slice(0, 3).map((r) => r.style)),
      bundleOrderStability: bundleOrderStability(p, overrides, bundles.map((b) => b.l1)),
      guidelinesNotEvaluated: new Set([systemPool, ...prepared.map((q) => q.pool)].flatMap((x) => x.notEvaluated.map((n) => n.rule))).size,
    },
    // Absent when there is enough, so such a result keeps the hash its decisions were made on.
    ...(evidence ? { evidence } : {}),
  };
  return { ok: true, recommendation, findings };
}

// Weights ---------------------------------------------------------------------------------------

/**
 * One warning per characteristic no source rates for the styles the scope chooses from (L1 or L2);
 * true when at least one characteristic of the scope is rated.
 */
function unknownCharacteristics(k: Knowledge, scope: ScopeWeights, styles: readonly Style[], path: string, findings: Finding[]): boolean {
  const unknown = scope.characteristics.filter((c) => !knownCharacteristic(k, c.name, styles));
  for (const c of unknown) {
    findings.push(finding(RULES.UNKNOWN_CHARACTERISTIC, 'warning', `${path}/${c.name}`, `no source in knowledge/style-selection/ rates ${c.name} for the styles ${scope.scope} chooses from, so its weight ${c.weight.toFixed(2)} scores 0.5 for each of them.`, scope.scope));
  }
  return unknown.length < scope.characteristics.length;
}

/** w_q,c of one quantum as the hand-off gives it; a name given twice is summed, a sum other than 1 is rescaled with a warning. */
function handoffWeights(q: QuantumInput, findings: Finding[]): ScopeWeights {
  const byName = new Map<string, { weight: number; mandatory: boolean }>();
  for (const c of q.characteristics) {
    const name = normName(c.name);
    const prev = byName.get(name);
    byName.set(name, { weight: (prev?.weight ?? 0) + c.weight, mandatory: (prev?.mandatory ?? false) || c.mandatory });
  }
  const total = [...byName.values()].reduce((s, c) => s + c.weight, 0);
  if (Math.abs(total - 1) > 1e-6) {
    findings.push(finding(RULES.WEIGHTS_NOT_NORMALISED, 'warning', `/quanta/${q.id}/characteristics`, `the weights of quantum ${q.id} sum to ${total.toFixed(3)}, not 1; they are rescaled to sum 1.`, q.id));
  }
  return {
    scope: q.id, provenance: 'handoff',
    characteristics: [...byName.entries()]
      .map(([name, c]) => ({ name, mandatory: c.mandatory, weight: c.weight / total }))
      .sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name)),
  };
}

/**
 * The system scope for S2 and L1: w_c = (1/|Q|)·Σ_q w_q,c over the quanta that have characteristics (each
 * quantum counts the same), so it sums to 1. A must-have of any quantum is a must-have of the system.
 */
function systemWeights(quanta: ScopeWeights[]): ScopeWeights {
  const acc = new Map<string, { weight: number; mandatory: boolean }>();
  for (const q of quanta) {
    for (const c of q.characteristics) {
      const prev = acc.get(c.name);
      acc.set(c.name, { weight: (prev?.weight ?? 0) + c.weight / quanta.length, mandatory: (prev?.mandatory ?? false) || c.mandatory });
    }
  }
  return {
    scope: 'system', provenance: 'quanta_mean',
    characteristics: [...acc.entries()]
      .map(([name, c]) => ({ name, mandatory: c.mandatory, weight: c.weight }))
      .sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name)),
  };
}

const toRecord = (sw: ScopeWeights): Record<string, number> => Object.fromEntries(sw.characteristics.map((c) => [c.name, c.weight]));

// Diagnostics -----------------------------------------------------------------------------------

function sourceAgreement(k: Knowledge, w: Record<string, number>, ctx: ScopeContext, candidates: Style[]) {
  const groups: Record<string, SourceName[]> = { book: ['book'], model_A: ['model_A'], practice: ['case', 'guideline'] };
  const per = Object.fromEntries(Object.entries(groups).map(([name, srcs]) => {
    const { rows } = rankByCharacteristics(k, w, ctx, candidates, new Set(srcs));
    return [name, new Map(rows.filter((r) => r.n > 0).map((r) => [r.style as string, r.u]))];
  }));
  const names = Object.keys(per);
  const out: Record<string, number | null> = {};
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) out[`${names[i]}~${names[j]}`] = kendallTau(per[names[i]!]!, per[names[j]!]!);
  }
  return out;
}

/** Share of ±10 % one-at-a-time weight changes that keep the same U_char top-3 set. */
function weightSensitivity(k: Knowledge, w: Record<string, number>, ctx: ScopeContext, candidates: Style[], top3: Style[]): number | null {
  let same = 0;
  let total = 0;
  for (const c of Object.keys(w)) {
    for (const f of [0.9, 1.1]) {
      const pw = { ...w, [c]: w[c]! * f };
      const z = Object.values(pw).reduce((a, b) => a + b, 0);
      for (const key of Object.keys(pw)) pw[key] = pw[key]! / z;
      const top = rankByCharacteristics(k, pw, ctx, candidates).rows.slice(0, 3).map((r) => r.style);
      if (new Set(top).size === new Set(top3).size && top.every((s) => top3.includes(s))) same++;
      total++;
    }
  }
  return total ? Math.round((same / total) * 1000) / 1000 : null;
}

// L2-V review cards (report 3.5.1) ------------------------------------------------------------------

/** The answer that says what a compatibility value says: the level its E17 cut-offs give. */
export function answerLevel(c: number, k: Knowledge): ReviewAnswerValue {
  const P = k.params;
  return c >= P.cNatural ? 'fits_naturally' : c >= P.cConditional ? 'extra_effort' : c >= P.cMin ? 'risky' : 'should_not';
}

function reviewCards(p: Prepared, bundles: StyleRecommendation['bundles'], piRaw: number, overrides: Overrides, answered: Set<string>): ReviewCard[] {
  const P = p.k.params;
  const gap = lambda(P) * P.l2TossUpRaw;
  const cards: ReviewCard[] = [];
  for (const b of bundles) {
    for (const choice of b.quanta) {
      if (!choice.best) continue;
      const q = p.quanta.find((x) => x.id === choice.quantumId)!;
      const proposed = choice.best.style;
      const whatIf = REVIEW_ANSWERS.map((answer) => {
        const cFor = overrideFor(overrides, b.l1, q.id).set(proposed, P.answerValues[answer]);
        const { candidates } = scoreL2(p, b.l1, q, piRaw, cFor);
        const [first, second] = candidates;
        return { answer, value: P.answerValues[answer], chosen: first?.style ?? proposed, tie: !!first && !!second && first.final - second.final < gap };
      });
      const sourceSupport = p.k.sourceSupport.has(pairKey(b.l1, proposed));
      const checks = p.k.checks[pairKey(b.l1, proposed)] ?? [];
      const shown = choice.candidates.slice(0, P.alternativesShown);
      cards.push({
        id: `V-${b.l1}-${choice.quantumId}`,
        l1: b.l1, quantumId: choice.quantumId, proposed,
        characteristics: Object.entries(q.weights).map(([name, weight]) => ({ name, weight })).sort((x, y) => y.weight - x.weight),
        checks: checks.map((c) => ({ id: c.id, via: c.via, question: c.question, status: c.status, answer: c.answer })),
        conflicts: checks.filter((c) => c.status === 'fail').length,
        sourceSupport,
        whatIf,
        alternatives: shown.map((c) => ({ style: c.style, final: c.final, fit: c.fit, c: c.c })),
        moreAlternatives: choice.candidates.length - shown.length,
        excluded: choice.excluded,
        // E20: "should not be done" always changes the choice, so only the first three answers count.
        required: whatIf.slice(0, 3).some((w) => w.chosen !== proposed) || !sourceSupport,
        answered: answered.has(`${b.l1}|${choice.quantumId}`) || overrides.has(`${b.l1}|${choice.quantumId}`),
      });
    }
  }
  return cards;
}

// Architect decision [A6] --------------------------------------------------------------------------

export const recommendationHash = (rec: StyleRecommendation): string =>
  createHash('sha256').update(JSON.stringify(rec)).digest('hex');

export interface DecisionResult { ok: boolean; record: DecisionRecord | null; decisions: DecisionRecord[]; findings: Finding[] }

/** Appends the architect's decision on a recommendation. Earlier records are never changed. */
export function decide(rec: StyleRecommendation, earlier: readonly DecisionRecord[], rawRequest: unknown, now: Date): DecisionResult {
  const unchanged = (findings: Finding[]): DecisionResult => ({ ok: false, record: null, decisions: [...earlier], findings });
  const parsed = DecisionRequest.safeParse(rawRequest);
  if (!parsed.success) return unchanged(schemaFindings(parsed.error.issues, 'decision'));
  const request = parsed.data;
  if (request.decision === 'HUMAN_APPROVED') {
    if (rec.state === 'INCOMPATIBLE') return unchanged([finding(RULES.DECISION_INVALID, 'blocking', '/decision', `the result is ${rec.state}, so there is no bundle to approve.`)]);
    if (!request.l1 || !rec.bundles.some((b) => b.l1 === request.l1)) {
      return unchanged([finding(RULES.DECISION_INVALID, 'blocking', '/l1', `an approval must name the L1 style of one bundle (${rec.bundles.map((b) => b.l1).join(', ')}).`)]);
    }
  }
  const comment = request.comment.trim();
  const record: DecisionRecord = {
    id: `D${earlier.length + 1}`,
    decision: request.decision,
    l1: request.decision === 'HUMAN_APPROVED' ? request.l1 : null,
    comment: comment === '' ? null : comment,
    recommendationHash: recommendationHash(rec),
    decidedAt: now.toISOString(),
  };
  const findings: Finding[] = [];
  if (record.decision === 'HUMAN_REJECTED' && record.comment === null) {
    findings.push(finding(RULES.REJECT_NO_COMMENT, 'warning', '/comment', 'comment is empty, so the rejection does not say what to change.', record.id));
  }
  if (record.decision === 'HUMAN_APPROVED' && rec.state === 'NOT_ENOUGH_EVIDENCE') {
    const share = ratedShare(rec.l1.find((r) => r.style === record.l1)!);
    findings.push(finding(RULES.NOT_ENOUGH_EVIDENCE, 'warning', '/l1', `approved ${record.l1} although the result recommends no style; sources rate ${record.l1} on ${percent(share)} of the system weight.`, record.id));
  }
  const open = rec.cards.filter((c) => c.required && !c.answered && c.l1 === record.l1);
  if (record.decision === 'HUMAN_APPROVED' && open.length > 0) {
    findings.push(finding(RULES.REQUIRED_CARDS_OPEN, 'warning', '/cards', `approved ${record.l1} with ${open.length} required review card(s) unanswered.`, record.id));
  }
  return { ok: true, record, decisions: [...earlier, record], findings };
}

export type { ReviewAnswer };
