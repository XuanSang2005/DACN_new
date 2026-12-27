import { describe, expect, it } from 'vitest';
import type { CountOption, CountProposal, GuardResult, Preferences, QuantumProblem } from './contract.js';
import { DEFAULT_PREFERENCES } from './contract.js';
import { acceptability, axisTuple, compareNumbers, makeCandidate, rankPrefix, taxedKey } from './costs.js';
import {
  characteristicFacts, conflictMessages, countChecks, preferredOption, reconcile, signals, threeOptions, type ThreeOptionsExtras, validateCountProposals,
} from './count.js';
import { normalizeCountAnswer } from './normalize.js';
import { confirmSelection, guardFindings, problemDigest, recheck, recheckFindings, verifyPartition } from './guard.js';
import { type Json, fixture, toCriteria, toPrefs, toProblem, toSignals, toVector, translate, translateAll } from './parity-fixtures.js';
import { buildCountMessages } from './prompt.js';
import { RULES } from './rules.js';
import { analyze, optimalOptions, revisedBestByCount } from './solver.js';

// Parity of the quantum count with Quantum Studio (`quantum_count.py`). Studio's texts are Vietnamese;
// `translate` maps each Studio template onto this port's English template, so strings compare exactly.
// Two fixtures differ on purpose (ADR 0006 point 5, the guard fix): Studio's `reconcile` stops after the
// SYNC-cluster cap, so a count that still cuts an UNKNOWN edge passes the guard; this port also caps at
// the cautious bound. Those fixtures assert the new behaviour below, with the reason.

const studioProposal = (p: Json): CountProposal => ({
  llmCount: p.llm_count, guardedCount: p.guarded_count, guardReason: translate(p.guard_reason), criteria: toCriteria(p.criteria),
  rationale: p.rationale, checks: translateAll(p.checks),
});
/**
 * Studio's option without what the LLM said of its count (rationale, criteria) and without checks on another count, which
 * Studio copies from the proposal the guard moved to this count: code picks the groups, so an option carries neither (ADR 0019).
 */
const studioOption = (o: Json): CountOption => ({
  option: o.option, k: o.k, id: o.id, groups: o.groups, groupNames: o.group_names, score: o.score, vector: toVector(o.vector),
  status: o.status, sources: translateAll(o.sources), guardOk: o.guard_ok,
  checks: translateAll(o.checks).filter((c) => !/^k=\d+ /.test(c) || c.startsWith(`k=${o.k} `)), tradeoff: translate(o.tradeoff),
});
/**
 * Studio's options in the order of its own `ranking_key`, lettered again. Studio lists the counts it adds when the guard
 * collapses the others after them, in the LLM's order; here every option is in ranking order (ADR 0019).
 */
const inRankingOrder = (options: CountOption[], prefs: Preferences): CountOption[] =>
  [...options].sort((a, b) => compareNumbers(rankPrefix(axisTuple(a.vector), a.k, prefs, 'SYNC_FIRST'), rankPrefix(axisTuple(b.vector), b.k, prefs, 'SYNC_FIRST')))
    .map((o, i) => ({ ...o, option: (['A', 'B', 'C'] as const)[i]! }));
/** Studio guard result without the volatile fields (digests, time). */
const studioGuard = (g: Json) => ({
  groups: g.groups, k: g.k, status: g.status, blocking: translateAll(g.blocking), warnings: translateAll(g.warnings),
  ...(g.vector ? { score: g.score, vector: toVector(g.vector), baseOption: g.base_option, modified: g.modified, deltaVsBase: translateAll(g.delta_vs_base) } : {}),
});
/** Studio guard projection: no digests or time, and no revised-Pareto verdict (field and its `Unacceptable` warnings). */
const stable = ({ inputDigest: _i, checkedAt: _c, digest: _d, acceptability: _a, ...rest }: GuardResult) =>
  ({ ...rest, warnings: rest.warnings.filter((w) => !w.startsWith('Unacceptable')) });
/**
 * The parity fixtures come from Studio's QUANTUM-COUNT-CH4@2, before the characteristics-first additions (@3): compare
 * proposals without `raised` and options without the "characteristic sets" source line and without `acceptability` (the
 * revised Pareto's verdict, not in Studio). The @3 behaviour has its own tests.
 */
const v2 = ({ raised: _r, ...rest }: CountProposal) => rest;
/** Studio @2 projection: no characteristic-count source and no revised-Pareto verdict (field and tradeoff sentence). */
const v2Option = ({ acceptability: _a, ...o }: CountOption) => ({
  ...o, sources: o.sources.filter((x) => !x.includes('characteristic set')), tradeoff: o.tradeoff.replace(/ Unacceptable; .*$/, ''),
});
const v2All = (ps: CountProposal[]) => ps.map(v2);
const v2Options = (os: CountOption[]) => os.map(v2Option);
/** Raw LLM answer (camelCase) rebuilt from the proposals Studio validated. */
const rawFrom = (proposals: Json[]) => ({ proposals: proposals.map((p) => ({ quantumCount: p.llm_count, criteria: toCriteria(p.criteria), rationale: p.rationale })) });

const UPPER = (k: number, u: number) => `The LLM chose ${k}, but only ${u} clusters are joined by SYNC edges or keep-together rules; by S69-DEFINITION use k=${u}. To get more quanta, change the SYNC edge that would be cut to ASYNC in step 3.`;
const CAUTIOUS = (k: number, c: number) => `k=${k} still cuts an edge of UNKNOWN mode; an edge whose mode is not known is no basis for a split (S75-ASYNC-SPLIT), so use k=${c} (UNKNOWN counted as SYNC). Set those edges to ASYNC in step 3 if there is a basis.`;
const NOT_GUARDED = ' Does not pass the quantum-count guard: it cuts a SYNC/UNKNOWN call (S69, S75).';

describe.each(['count_chain4_all_sync_collapse', 'count_chain4_async1_guard', 'count_chain6_async13'])('count parity: %s', (name) => {
  const f = fixture(name);
  const problem = toProblem(f.input.architecture);
  const prefs = toPrefs(f.preferences);
  const { record, findings } = validateCountProposals(problem, rawFrom(f.expected.validated.proposals));
  const options = threeOptions(problem, record, prefs, {}, 'SYNC_FIRST', f.leader_count);

  it('validates and guards the counts as Studio does', () => {
    expect(record.signals).toEqual(toSignals(f.expected.signals));
    expect(v2All(record.proposals)).toEqual(f.expected.validated.proposals.map(studioProposal));
    expect(findings.filter((x) => x.ruleId.startsWith('STEP11-COUNT-') && x.ruleId !== RULES.COUNT_GUARDED && x.ruleId !== RULES.COUNT_CHECK && x.ruleId !== RULES.COUNT_RAISED)).toEqual([]);
  });

  const studio: CountOption[] = f.expected.options.map(studioOption);

  it('builds the same options A/B/C', () => {
    expect(v2Options(options)).toEqual(inRankingOrder(studio, prefs));
  });

  it('guards every option the same way', () => {
    studio.forEach((o, i) => {
      expect(stable(verifyPartition(problem, o.groups, prefs, studio, o.option))).toEqual(studioGuard(f.expected.guard_per_option[i]));
    });
  });
});

describe('count parity: count_chain4_async1_guard edits, confirmation and recheck', () => {
  const f = fixture('count_chain4_async1_guard');
  const problem = toProblem(f.input.architecture);
  const prefs = toPrefs(f.preferences);
  const { record } = validateCountProposals(problem, rawFrom(f.expected.validated.proposals));
  const options = threeOptions(problem, record, prefs, {}, 'SYNC_FIRST', null);
  const [edited, broken, after] = f.expected.extra_guards;

  it('flags a cut SYNC edge and blocks a partition that misses a component', () => {
    expect(stable(verifyPartition(problem, edited.groups, prefs, options, 'A'))).toEqual(studioGuard(edited.result));
    const blocked = verifyPartition(problem, broken.groups, prefs, options, 'A');
    expect(stable(blocked)).toEqual(studioGuard(broken.result));
    expect(guardFindings(blocked)).toEqual([expect.objectContaining({ ruleId: RULES.GUARD_BLOCKED, severity: 'blocking', message: 'Missing components: C4' })]);
  });

  it('confirms a fresh passing guard and marks the selection STALE after E2 becomes SYNC', () => {
    const groups = [['C1', 'C2'], ['C3', 'C4']];
    const guard = verifyPartition(problem, groups, prefs);
    const confirmed = confirmSelection(problem, guard, groups, { actor: 'Sang', rationale: 'Tách ở chỗ ASYNC.' });
    if (!confirmed.ok) throw new Error(confirmed.error);
    const s = after.selection;
    expect(confirmed.selection).toMatchObject({
      option: s.option, modified: s.modified, groups: s.groups, k: s.k, score: s.score, vector: toVector(s.vector), guardStatus: s.guard_status,
      guardWarnings: s.guard_warnings, actor: s.actor, rationale: s.rationale, provenance: 'HUMAN_DECISION', inputDigest: problemDigest(problem), guardDigest: guard.digest,
    });
    expect(recheck(problem, confirmed.selection, prefs)).toEqual({ status: 'CURRENT', guard: null });
    const allSync: QuantumProblem = { ...problem, edges: problem.edges.map((e) => ({ ...e, mode: 'SYNC' as const })) };
    const result = recheck(allSync, confirmed.selection, prefs);
    expect(result?.status).toBe('STALE');
    expect(stable(result!.guard!)).toEqual(studioGuard(after.recheck_after_all_sync.guard));
    expect(recheckFindings(result).map((x) => x.ruleId)).toEqual([RULES.SELECTION_STALE, RULES.GUARD_WARNING]);
  });

  it('refuses to confirm without reviewer, after an edit, or when blocked', () => {
    const groups = [['C1', 'C2'], ['C3', 'C4']];
    const guard = verifyPartition(problem, groups, prefs);
    expect(confirmSelection(problem, guard, groups, { actor: ' ', rationale: 'x' })).toMatchObject({ ok: false });
    expect(confirmSelection(problem, guard, [['C1'], ['C2', 'C3', 'C4']], { actor: 'a', rationale: 'x' }))
      .toEqual({ ok: false, error: 'The partition changed after the last check. Run the guard again before confirming.' });
    const blocked = verifyPartition(problem, [['C1', 'C2'], ['C3']], prefs);
    expect(confirmSelection(problem, blocked, [['C1', 'C2'], ['C3']], { actor: 'a', rationale: 'x' })).toEqual({ ok: false, error: 'Guard blocked: Missing components: C4' });
    expect(recheck(problem, null, prefs)).toBeNull();
  });
});

describe('count with the ADR 0006 guard fix: count_chain5_unknown1_async3 (intentional difference from Studio)', () => {
  // chain C1–C2 SYNC, C2–C3 UNKNOWN, C3–C4 SYNC, C4–C5 ASYNC: 3 SYNC clusters, 2 if the UNKNOWN edge is SYNC.
  // Studio: LLM k=4 → guard k=3 (stops at the SYNC cap); option B (k=3) cuts the UNKNOWN edge E2 with guard_ok = true.
  // Here: k=4 → 3 → 2 (cautious cap), k=3 is offered only as the code's SYNC-cluster count and fails the guard.
  const f = fixture('count_chain5_unknown1_async3');
  const problem = toProblem(f.input.architecture);
  const prefs = toPrefs(f.preferences);
  const { record } = validateCountProposals(problem, rawFrom(f.expected.validated.proposals));
  const options = threeOptions(problem, record, prefs, {}, 'SYNC_FIRST', f.leader_count);
  const [studioK4, studioK2] = f.expected.validated.proposals.map(studioProposal);
  const unknownCheck = 'k=4 cuts an edge of UNKNOWN mode (1 edges of unknown mode); if they are SYNC there are only 2 clusters. Confirm the mode in step 3 before splitting further.';

  it('caps k=4 at the SYNC bound and then at the cautious bound, and warns about both cuts', () => {
    expect(record.signals).toEqual(toSignals(f.expected.signals));
    expect(v2(record.proposals[0]!)).toEqual({ ...studioK4, guardedCount: 2, guardReason: `${UPPER(4, 3)} ${CAUTIOUS(3, 2)}`, checks: [...studioK4!.checks, unknownCheck] });
    expect(v2(record.proposals[1]!)).toEqual(studioK2);
  });

  it('keeps the same three partitions; B (k=3, cuts E2) no longer passes the count guard', () => {
    const [a, b, c] = f.expected.options.map(studioOption);
    expect(v2Options(options)).toEqual([
      { ...a, sources: ['LLM k=4 → guard k=2', 'LLM k=2', 'Code: number of clusters if UNKNOWN edges are SYNC'] },
      // Studio says "same cost as A": its five axes do not see that E2, of unknown mode, is cut.
      { ...b, sources: ['Code: number of SYNC clusters'], guardOk: false, tradeoff: `Compared with A: UNKNOWN across boundaries +1.${NOT_GUARDED}` },
      c,
    ]);
    options.forEach((o, i) => expect(stable(verifyPartition(problem, o.groups, prefs, options, o.option))).toEqual(studioGuard(f.expected.guard_per_option[i])));
  });
});

describe('clinic_round_flow: count, selection and recheck (with the ADR 0006 guard fix)', () => {
  const f = fixture('clinic_round_flow');
  const problem = toProblem(f.expected.round1_review.architecture);
  const prefs: Preferences = toPrefs(f.preferences);
  const names = Object.fromEntries(problem.components.map((c) => [c.id, c.name]));
  const gold = f.expected.round1_count;
  // tests/test_dacn_round_flow.py: the recorded count answer (X9 is not an input id).
  const recorded = {
    proposals: [
      { quantumCount: 3, rationale: 'Hai bộ đặc tính khác nhau.', criteria: [
        { ruleId: 'S69-DEFINITION', assessment: 'E1 là SYNC.', evidenceIds: ['E1'] },
        { ruleId: 'S69-DIFFERING', assessment: 'C1 có Performance.', evidenceIds: ['C1', 'X9'] }] },
      { quantumCount: 1, rationale: 'Một bộ đặc tính là đủ.', criteria: [
        { ruleId: 'S69-SCOPE', assessment: 'Monolith đơn giản.', evidenceIds: ['C1'] },
        { ruleId: 'S19-KEEP-SIMPLE', assessment: 'Giữ đơn giản.', evidenceIds: [] }] },
    ],
  };
  const requirementIds = f.expected.round1_review.architecture.requirements.map((r: Json) => r.id);
  const { record, findings } = validateCountProposals(problem, recorded, requirementIds);
  const leaderK = f.expected.round1_hybrid.leader.k;
  const options = threeOptions(problem, record, prefs, names, 'SYNC_FIRST', leaderK);
  const [k3, k1] = gold.validated.proposals.map(studioProposal);

  it('drops the unknown evidence id with a finding, as Studio does', () => {
    expect(findings.filter((x) => x.ruleId === RULES.COUNT_EVIDENCE_DROPPED).map((x) => x.message)).toEqual(translateAll(gold.issues));
    expect(record.signals).toEqual(toSignals(gold.validated.signals));
  });

  it('caps k=3 at 2 SYNC clusters and then at 1 cautious cluster (Studio stops at 2: E2 and E3 are UNKNOWN)', () => {
    expect(v2All(record.proposals)).toEqual([
      { ...k3, guardedCount: 1, guardReason: `${UPPER(3, 2)} ${CAUTIOUS(2, 1)}`,
        checks: [...k3!.checks, 'k=3 cuts an edge of UNKNOWN mode (2 edges of unknown mode); if they are SYNC there are only 1 clusters. Confirm the mode in step 3 before splitting further.'] },
      // Intentional difference from Studio: C2 and C3 carry no characteristic, so k=1 mixes no two sets and is not questioned.
      { ...k1, checks: k1!.checks.filter((c: string) => !c.startsWith('k=1 but')) },
    ]);
  });

  it('offers the same three partitions; only k=1 passes the count guard', () => {
    const [a, b, c] = gold.options.map(studioOption);
    expect(v2Options(options)).toEqual([
      // A: both LLM counts now land on k=1. Its checks are those of the proposal k=1 (without Studio's "k=1 but", see above).
      { ...a, sources: ['LLM k=3 → guard k=1', 'LLM k=1', 'Code: number of clusters if UNKNOWN edges are SYNC', 'Solver: step 6 leading partition'], checks: [] },
      // B: k=2 only as the code's SYNC-cluster count; it cuts both UNKNOWN edges (E2, E3), so it fails the guard and costs more than A.
      { ...b, sources: ['Code: number of SYNC clusters'], guardOk: false, tradeoff: `Compared with A: UNKNOWN across boundaries +2.${NOT_GUARDED}` },
      { ...c, checks: record.proposals[0]!.checks, tradeoff: c.tradeoff.replace('SYNC across boundaries +1.', 'SYNC across boundaries +1, UNKNOWN across boundaries +2.') },
    ]);
  });

  it('guards the picked option and its edit, confirms, and stays CURRENT in the same round', () => {
    const sel = f.expected.round1_selection;
    const picked = options.find((o) => o.option === sel.picked)!;
    expect(stable(verifyPartition(problem, picked.groups, prefs, options, picked.option))).toEqual(studioGuard(sel.guard_unedited));
    const guard = verifyPartition(problem, sel.edited_groups, prefs, options, picked.option);
    expect(stable(guard)).toEqual(studioGuard(sel.guard_edited));
    const confirmed = confirmSelection(problem, guard, sel.edited_groups, { actor: 'Sang', rationale: sel.selection.rationale });
    if (!confirmed.ok) throw new Error(confirmed.error);
    expect(confirmed.selection).toMatchObject({ option: 'C', modified: true, groups: sel.selection.groups, k: 2, score: 3, guardStatus: 'PASSED_WITH_WARNINGS' });
    // Studio's warnings, then the revised Pareto's: the edit cuts SYNC while A and B are acceptable.
    expect(confirmed.selection.guardWarnings).toEqual([...translateAll(sel.selection.guard_warnings), 'Unacceptable partition (tax 1003); options A, B are acceptable.']);
    expect(recheck(problem, confirmed.selection, prefs, options)).toEqual(sel.recheck_same_round);

    // Round 2: the reviewer sets E1 to ASYNC; the selection is rechecked on the new problem.
    const round2 = toProblem(f.expected.round2_review.architecture);
    const result = recheck(round2, confirmed.selection, prefs);
    expect(result?.status).toBe('STALE');
    expect(stable(result!.guard!)).toEqual(studioGuard(f.expected.round2_recheck.guard));
  });
});

describe('reconcile and countChecks', () => {
  const s = signals({
    components: ['A', 'B', 'C', 'D'].map((id) => ({ id, name: id })),
    edges: [{ id: 'E1', source: 'A', target: 'B', mode: 'SYNC', weight: 1, localTransaction: false, basis: '' }],
    stores: [], keepApart: [{ left: 'A', right: 'B', basis: 'x' }, { left: 'C', right: 'D', basis: 'y' }], labels: {},
  });

  it('skips a cap whose bound is below the KEEP_APART minimum, and raises a low count to the minimum', () => {
    const lonely = { ...s, maxQuantaWithoutCuttingSync: 1, maxQuantaIfUnknownEdgesAreSync: 1 };
    expect(reconcile(3, lonely).guardedCount).toBe(3);
    expect(reconcile(1, s)).toEqual({ guardedCount: 2, guardReason: 'The LLM chose 1, but it is below the minimum: a KEEP_APART pair needs at least 2 quanta.' });
    expect(reconcile(2, s).guardReason).toBe("Keeps the LLM's k: consistent with the SYNC clusters and hard constraints.");
  });

  it('warns when a database claim has no store and when a rule that needs ids cites none', () => {
    const problem: QuantumProblem = { components: [{ id: 'A', name: 'A' }, { id: 'B', name: 'B' }], edges: [], stores: [], keepApart: [], labels: {} };
    const checks = countChecks(problem, 2, [
      { ruleId: 'S73-SHARED-DB', assessment: 'They share one database.', evidenceIds: ['A'] },
      { ruleId: 'S75-ASYNC-SPLIT', assessment: 'Async.', evidenceIds: [] },
    ], signals(problem));
    expect(checks).toEqual([
      'The problem declares no data store; the S72/S73 claim about a shared or own database has no basis in the input.',
      'Criteria that need evidence from the input cite no id: S75-ASYNC-SPLIT.',
    ]);
  });

  it('k=1 is questioned only when two sets differ: a component without characteristics is no set of its own', () => {
    const base = { components: [{ id: 'A', name: 'A' }, { id: 'D', name: 'D' }], edges: [], stores: [], keepApart: [] };
    const k1 = (labels: QuantumProblem['labels']) => {
      const problem: QuantumProblem = { ...base, labels };
      return countChecks(problem, 1, [{ ruleId: 'S19-KEEP-SIMPLE', assessment: 'simple', evidenceIds: [] }], signals(problem))
        .filter((c) => c.startsWith('k=1 but'));
    };
    expect(k1({ A: ['Security · AC-1'] })).toEqual([]);
    expect(k1({ A: ['Security · AC-1'], D: ['Reliability · AC-2'] })).toEqual([
      'k=1 but the components have different characteristic sets (A: Security; D: Reliability); S69-DIFFERING: consider an option with more quanta.',
    ]);
  });

  it('does not read a negated database statement as a claim, in English or Vietnamese', () => {
    const problem: QuantumProblem = { components: [{ id: 'A', name: 'A' }, { id: 'B', name: 'B' }], edges: [], stores: [], keepApart: [], labels: {} };
    const claims = (assessment: string) => countChecks(problem, 2, [{ ruleId: 'S73-SHARED-DB', assessment, evidenceIds: ['A'] }], signals(problem))
      .some((c) => c.startsWith('The problem declares no data store'));
    for (const negated of ['No database is declared.', 'The input declares none: no shared database.', 'A does not have a database.',
      'There is not a shared database.', 'Split without a shared database.', "B doesn't own a database.", 'Không có cơ sở dữ liệu dùng chung.']) {
      expect(claims(negated), negated).toBe(false);
    }
    for (const claim of ['A and B share one database.', 'Each part owns its DB.', 'Hai component dùng chung cơ sở dữ liệu.']) {
      expect(claims(claim), claim).toBe(true);
    }
  });

  it('drops malformed proposals record by record and still builds code options', () => {
    const problem: QuantumProblem = { components: [{ id: 'A', name: 'A' }, { id: 'B', name: 'B' }], edges: [], stores: [], keepApart: [], labels: {} };
    const { record, findings } = validateCountProposals(problem, { proposals: [
      { quantumCount: 7, criteria: [] }, { quantumCount: true, criteria: [] }, { quantumCount: 2, criteria: [{ ruleId: 'MADE-UP', assessment: 'x' }] },
    ] });
    expect(record.proposals).toEqual([]);
    expect(findings.map((x) => x.ruleId)).toEqual([RULES.COUNT_PROPOSAL_DROPPED, RULES.COUNT_PROPOSAL_DROPPED, RULES.COUNT_CRITERION_DROPPED, RULES.COUNT_PROPOSAL_DROPPED, RULES.COUNT_NO_PROPOSAL, RULES.COUNT_RAISED]);
    const options = threeOptions(problem, record, DEFAULT_PREFERENCES);
    expect(options.map((o) => [o.option, o.k, o.sources])).toEqual([
      // Equal cost (no edge, no label): the characteristic count (one set, S69-SCOPE) comes first in the pool, as in Studio @3.
      ['A', 1, ['Code: 1 characteristic set to satisfy']],
      ['B', 2, ['Code: number of SYNC clusters', 'Code: number of clusters if UNKNOWN edges are SYNC']],
    ]);
  });

  it('caps the counts the same way on a 10-component problem (exact over blocks)', () => {
    const f = fixture('chain10_async4_cpsat');
    const problem = toProblem(f.input.architecture);
    const { record } = validateCountProposals(problem, { proposals: [
      { quantumCount: 3, rationale: 'r', criteria: [{ ruleId: 'S75-ASYNC-SPLIT', assessment: 'split at E5', evidenceIds: ['E5'] }] },
      { quantumCount: 1, rationale: 'r', criteria: [{ ruleId: 'S19-KEEP-SIMPLE', assessment: 'simple', evidenceIds: [] }] },
    ] });
    expect(record.proposals.map((p) => p.guardedCount)).toEqual([2, 1]);
    const options = threeOptions(problem, record, DEFAULT_PREFERENCES, {}, 'SYNC_FIRST', 2);
    // k=3 cuts a SYNC call: every partition of the SYNC clusters is ranked, the others only as far as the search kept them.
    expect(options.map((o) => [o.k, o.vector.syncCross, o.vector.asyncShared, o.status])).toEqual([[2, 0, 0, 'EXHAUSTIVE_OPTIMAL'], [1, 0, 1, 'EXHAUSTIVE_OPTIMAL'], [3, 1, 0, 'SEARCH_FEASIBLE']]);
    expect(options[0]!.groups).toEqual([['C1', 'C2', 'C3', 'C4', 'C5'], ['C10', 'C6', 'C7', 'C8', 'C9']]);
  });
});

describe('characteristics first (QUANTUM-COUNT-CH4@3)', () => {
  // A ↔ B SYNC with different sets (the conflict); C is ASYNC from B with its own set; D has none and chains to A by SYNC.
  const problem: QuantumProblem = {
    components: [{ id: 'A', name: 'Orders' }, { id: 'B', name: 'Billing' }, { id: 'C', name: 'Reports' }, { id: 'D', name: 'Audit' }],
    edges: [
      { id: 'E1', source: 'A', target: 'B', mode: 'SYNC', weight: 1, localTransaction: false, basis: '' },
      { id: 'E2', source: 'B', target: 'C', mode: 'ASYNC', weight: 1, localTransaction: false, basis: '' },
      { id: 'E3', source: 'D', target: 'A', mode: 'SYNC', weight: 1, localTransaction: false, basis: '' },
    ],
    stores: [], keepApart: [],
    labels: { A: ['Security · CH1'], B: ['Performance efficiency · CH2'], C: ['Reliability · CH3'] },
  };
  const answer = (analysis?: Record<string, unknown>) => ({
    ...(analysis ? { characteristicAnalysis: analysis } : {}),
    proposals: [
      { quantumCount: 4, rationale: 'r', criteria: [{ ruleId: 'S69-DIFFERING', assessment: 'four sets', evidenceIds: ['A', 'B'] }] },
      { quantumCount: 2, rationale: 'r', criteria: [{ ruleId: 'S69-DEFINITION', assessment: 'E1 is SYNC', evidenceIds: ['E1'] }] },
    ],
  });

  it('counts the sets first, then how many SYNC lets be kept apart, and names the joining links', () => {
    expect(characteristicFacts(problem)).toEqual({
      // D carries no characteristic: it adds no set, and E3 (D → A) does not join two different sets.
      quantaNeeded: 3, quantaReachable: 2,
      conflicts: [{
        components: ['A', 'B', 'D'],
        sets: [{ characteristics: ['Security'], components: ['A'] }, { characteristics: ['Performance efficiency'], components: ['B'] }],
        links: ['E1', 'E3'], directLinks: 1,
      }],
    });
  });

  it('raises per count and per conflict, and compares the LLM analysis with the code', () => {
    // The LLM counts D's empty set as a fourth set; the code counts three.
    const { record, findings } = validateCountProposals(problem, answer({ characteristicSetsNeeded: 4, syncBlocksSplit: false, explanation: 'x', evidenceIds: ['E1', 'Z'] }));
    const [k4, k2] = record.proposals;
    expect(k4!.raised).toEqual([
      'The guard lowers k=4 to 2 because of SYNC, below the 3 characteristic sets: SYNC blocks the split by characteristics.',
    ]);
    expect(k2!.raised).toEqual(['k=2 is below the 3 characteristic sets to satisfy (S69-DIFFERING): at least one quantum must carry two sets.']);
    expect(record.analysis).toEqual({ characteristicSetsNeeded: 4, syncBlocksSplit: false, explanation: 'x', evidenceIds: ['E1'] });
    expect(record.raised).toHaveLength(3);
    expect(record.raised![0]).toMatch(/^Characteristics vs SYNC: A \(Security\); B \(Performance efficiency\) need separate quanta .* through E1, E3/);
    expect(record.raised!.slice(1)).toEqual([
      'The LLM counts 4 characteristic sets to satisfy; the code counts 3 (components by characteristic set; a component without characteristics adds none).',
      'The LLM misses a conflict: SYNC joins components with different characteristic sets.',
    ]);
    expect(findings.filter((f) => f.ruleId === RULES.COUNT_RAISED)).toHaveLength(5);
  });

  it('an analysis that agrees with the code raises only the conflict; none at all is raised', () => {
    const agrees = validateCountProposals(problem, answer({ characteristicSetsNeeded: 3, syncBlocksSplit: true, explanation: 'E1 joins them', evidenceIds: ['E1'] }));
    expect(agrees.record.raised).toHaveLength(1);
    expect(validateCountProposals(problem, answer()).record.raised!.at(-1)).toMatch(/gave no characteristic analysis/);
  });

  it('options keep the characteristic count even when SYNC blocks it, marked as not passing the guard', () => {
    const { record } = validateCountProposals(problem, answer({ characteristicSetsNeeded: 3, syncBlocksSplit: true, explanation: 'x', evidenceIds: [] }));
    const options = threeOptions(problem, record, DEFAULT_PREFERENCES);
    const char = options.find((o) => o.sources.some((s) => s.includes('characteristic sets to satisfy')))!;
    expect(char).toMatchObject({ k: 3, guardOk: false });
    // The cut goes through E1, which joins the two sets, so each of the three has a quantum of its own.
    expect(char.groups).toEqual([['A', 'D'], ['B'], ['C']]);
    expect(char.sources).toContain('Code: 3 characteristic sets to satisfy, cuts SYNC/UNKNOWN (did not pass the guard)');
    expect(options.some((o) => o.sources.some((s) => s.startsWith('LLM')))).toBe(true);
  });

  const edge = (id: string, source: string, target: string, mode: 'SYNC' | 'ASYNC' | 'UNKNOWN') => ({ id, source, target, mode, weight: 1, localTransaction: false, basis: '' });
  const parts = (ids: string[]) => ids.map((id) => ({ id, name: id }));
  const proposal = (quantumCount: number) => ({ quantumCount, rationale: 'r', criteria: [{ ruleId: 'S69-DEFINITION', assessment: 'x', evidenceIds: ['A'] }] });

  it('a component without characteristics adds no set: no conflict, no raise, no blocked option (differs from Studio @3)', () => {
    // A (Security) calls D (no characteristic) by SYNC: one set, and D is free to share A's quantum.
    const labelled: QuantumProblem = { components: parts(['A', 'D']), edges: [edge('E1', 'A', 'D', 'SYNC')], stores: [], keepApart: [], labels: { A: ['Security · CH1'] } };
    expect(characteristicFacts(labelled)).toEqual({ quantaNeeded: 1, quantaReachable: 1, conflicts: [] });
    const { record, findings } = validateCountProposals(labelled, {
      characteristicAnalysis: { characteristicSetsNeeded: 1, syncBlocksSplit: false, explanation: 'One set.', evidenceIds: ['E1'] }, proposals: [proposal(1)],
    });
    expect(record.raised).toEqual([]);
    expect(record.proposals[0]!.raised).toEqual([]);
    expect(findings.filter((f) => f.ruleId === RULES.COUNT_RAISED)).toEqual([]);
    const sources = threeOptions(labelled, record, DEFAULT_PREFERENCES).flatMap((o) => o.sources);
    expect(sources.filter((s) => s.includes('characteristic set'))).toEqual(['Code: 1 characteristic set to satisfy']);
  });

  it('no characteristic at all is one set; an unlabelled component between two sets still joins them', () => {
    const bare: QuantumProblem = { components: parts(['A', 'B']), edges: [], stores: [], keepApart: [], labels: {} };
    expect(characteristicFacts(bare)).toEqual({ quantaNeeded: 1, quantaReachable: 1, conflicts: [] });
    expect(characteristicFacts({ ...bare, components: [] })).toEqual({ quantaNeeded: 0, quantaReachable: 0, conflicts: [] });
    const bridge: QuantumProblem = {
      components: parts(['A', 'D', 'B']), edges: [edge('E1', 'A', 'D', 'SYNC'), edge('E2', 'D', 'B', 'SYNC')], stores: [], keepApart: [],
      labels: { A: ['Security · CH1'], B: ['Performance efficiency · CH2'] },
    };
    expect(characteristicFacts(bridge)).toEqual({
      quantaNeeded: 2, quantaReachable: 1,
      conflicts: [{
        components: ['A', 'D', 'B'], links: ['E1', 'E2'], directLinks: 0,
        sets: [{ characteristics: ['Security'], components: ['A'] }, { characteristics: ['Performance efficiency'], components: ['B'] }],
      }],
    });
  });

  it('the count prompt counts sets the same way: a component without characteristics adds none', () => {
    const [system, user] = buildCountMessages({ problem, requirements: [], preferences: DEFAULT_PREFERENCES, ranking: 'SYNC_FIRST', previousRound: null, leaderCount: 2 }).map((m) => m.content);
    expect(system).toContain('A component without characteristics adds no set and may join any quantum.');
    expect(user).toContain('- Quanta the characteristic sets need (one per distinct set; a component without characteristics adds no set): 3');
    expect(user).toContain('- Conflicts (a SYNC cluster joining different sets): {A: Security / B: Performance efficiency} joined by E1, E3');
    expect(user).toContain('- Distinct groups of components by characteristic set (components without characteristics are one group and need no quantum of their own): 4');
  });

  // A ↔ B SYNC with different sets; C and D share one set and hang on ASYNC: 3 sets, 3 SYNC clusters, but only 2 sets can be kept apart.
  const inside: QuantumProblem = {
    components: parts(['A', 'B', 'C', 'D']), edges: [edge('E1', 'A', 'B', 'SYNC'), edge('E2', 'B', 'C', 'ASYNC'), edge('E3', 'C', 'D', 'ASYNC')], stores: [], keepApart: [],
    labels: { A: ['Security · CH1'], B: ['Performance efficiency · CH2'], C: ['Reliability · CH3'], D: ['Reliability · CH3'] },
  };

  it('a conflict inside one SYNC cluster is not hidden by the number of clusters: the option does not claim to satisfy the sets', () => {
    expect(characteristicFacts(inside)).toMatchObject({ quantaNeeded: 3, quantaReachable: 2 });
    expect(signals(inside).maxQuantaWithoutCuttingSync).toBe(3);
    const { record } = validateCountProposals(inside, { proposals: [proposal(3)] });
    expect(record.proposals[0]!.raised).toEqual(['k=3 covers the 3 characteristic sets, but SYNC lets them be kept apart in only 2 groups; a quantum still mixes sets.']);
    const options = threeOptions(inside, record, DEFAULT_PREFERENCES);
    expect(options.flatMap((o) => o.sources).filter((s) => /characteristic sets? to satisfy$/.test(s))).toEqual([]);
    const k3 = options.find((o) => o.k === 3)!;
    // The count k=3 passes the count guard (3 SYNC clusters); what fails is the split by characteristics.
    expect(k3).toMatchObject({ groups: [['A', 'B'], ['C'], ['D']], guardOk: true });
    expect(k3.sources).toContain('Code: 3 characteristic sets, SYNC lets only 2 be kept apart; still mixed: 2 in Q1');
    expect(k3.tradeoff).not.toContain('Does not pass the quantum-count guard');
  });

  it('every option carries the acceptability of its partition', () => {
    const { record } = validateCountProposals(inside, { proposals: [proposal(3), proposal(1)] });
    const options = threeOptions(inside, record, DEFAULT_PREFERENCES);
    expect(options.length).toBeGreaterThan(1);
    for (const o of options) expect(o.acceptability).toEqual(acceptability(inside, o.groups, DEFAULT_PREFERENCES, o.score));
  });

  it('an option the cost ranking puts first can be unacceptable; acceptable options come first and the default is the first that also passes the guard', () => {
    // A and B have different sets, no dependency, and one splittable store: keeping them together (mix, J=2) is cheaper than
    // splitting the store (J=6), so the cost ranking leads with the avoidable mix {A, B}. Its count k=1 passes the count guard.
    const mixed: QuantumProblem = {
      components: parts(['A', 'B']), edges: [], keepApart: [],
      stores: [{ id: 'S1', name: 'Shared', members: ['A', 'B'], policy: 'SPLITTABLE', weight: 1, basis: '' }],
      labels: { A: ['Security · CH1'], B: ['Performance efficiency · CH2'] },
    };
    const { record } = validateCountProposals(mixed, { proposals: [proposal(1), proposal(2)] });
    const options = threeOptions(mixed, record, DEFAULT_PREFERENCES);
    // No acceptable partition has k=1, so the mix stays on the list, after the acceptable option.
    expect(options.map((o) => [o.option, o.groups, o.guardOk, o.acceptability!.acceptable, o.score])).toEqual([
      ['A', [['A'], ['B']], true, true, 6],
      ['B', [['A', 'B']], true, false, 2],
    ]);
    expect(options[1]!.acceptability!.violations.map((v) => v.kind)).toEqual(['AVOIDABLE_MIX']);
    expect(preferredOption(options)?.option).toBe('A');
    // The default skips an acceptable option whose count does not pass the guard, and an unacceptable one.
    const [split, mix] = options as [CountOption, CountOption];
    expect(preferredOption([{ ...split, guardOk: false }, mix, { ...split, option: 'C' }])?.option).toBe('C');
    expect(preferredOption([mix, split])?.option).toBe('A');
    // Fallback (the behaviour before): the first option when none is both acceptable and guard-passing, or none carries a verdict.
    expect(preferredOption([mix])?.option).toBe('B');
    expect(preferredOption(options.map(({ acceptability: _a, ...o }) => o))?.option).toBe('A');
    expect(preferredOption([mix, { ...split, guardOk: false }])?.option).toBe('B');
    expect(preferredOption([])).toBeUndefined();
  });

  describe('the step-6 leader (leaderGroups)', () => {
    // No dependency and no characteristic: every partition costs 0; Studio's best k=2 partition is {A, B} {C} (lowest id).
    const flat: QuantumProblem = { components: parts(['A', 'B', 'C']), edges: [], stores: [], keepApart: [], labels: {} };
    const record = validateCountProposals(flat, { proposals: [] }).record;
    const LEADER = 'Solver: step 6 leading partition';
    const leaders = (options: CountOption[]) => options.filter((o) => o.sources.includes(LEADER)).map((o) => o.groups);

    it('without leaderGroups the label goes to the best partition with leaderCount quanta, as in Studio', () => {
      expect(leaders(threeOptions(flat, record, DEFAULT_PREFERENCES, {}, 'SYNC_FIRST', 2))).toEqual([[['A', 'B'], ['C']]]);
    });

    it('with leaderGroups the label goes to exactly that partition, even when another one is best for the same count', () => {
      const options = threeOptions(flat, record, DEFAULT_PREFERENCES, {}, 'SYNC_FIRST', 2, { leaderGroups: [['B'], ['C', 'A']] });
      expect(leaders(options)).toEqual([[['A', 'C'], ['B']]]);
      expect(options.find((o) => o.sources.includes(LEADER))).toMatchObject({ k: 2, score: 0, guardOk: true, acceptability: { acceptable: true } });
      expect(options.some((o) => JSON.stringify(o.groups) === JSON.stringify([['A', 'B'], ['C']]))).toBe(false);
    });

    it('leaderGroups equal to the best partition of its count changes nothing', () => {
      expect(threeOptions(flat, record, DEFAULT_PREFERENCES, {}, 'SYNC_FIRST', 2, { leaderGroups: [['C'], ['B', 'A']] }))
        .toEqual(threeOptions(flat, record, DEFAULT_PREFERENCES, {}, 'SYNC_FIRST', 2));
    });

    it('a leaderGroups that is not a partition of the components is ignored', () => {
      expect(threeOptions(flat, record, DEFAULT_PREFERENCES, {}, 'SYNC_FIRST', 2, { leaderGroups: [['A'], ['Z']] }))
        .toEqual(threeOptions(flat, record, DEFAULT_PREFERENCES, {}, 'SYNC_FIRST', 2));
    });
  });

  it('reads a yes/no syncBlocksSplit and a string count from the provider', () => {
    const normalized = normalizeCountAnswer({ characteristicAnalysis: { characteristicSetsNeeded: '4', syncBlocksSplit: 'yes', explanation: ' x ', evidenceIds: 'e1' }, proposals: [] }, { evidenceIds: ['E1'] });
    expect(normalized.characteristicAnalysis).toEqual({ characteristicSetsNeeded: 4, syncBlocksSplit: true, explanation: 'x', evidenceIds: ['E1'] });
  });
});

describe('revised Pareto on options A/B/C and the guard', () => {
  // A (Security) shares a SPLITTABLE store with B (Performance); A → B and B → C (Performance) are ASYNC.
  const problem: QuantumProblem = {
    components: [{ id: 'A', name: 'Auth' }, { id: 'B', name: 'Booking' }, { id: 'C', name: 'Calendar' }],
    edges: [
      { id: 'E1', source: 'A', target: 'B', mode: 'ASYNC', weight: 1, localTransaction: false, basis: '' },
      { id: 'E2', source: 'B', target: 'C', mode: 'ASYNC', weight: 1, localTransaction: false, basis: '' },
    ],
    stores: [{ id: 'D1', name: 'Bookings', members: ['A', 'B'], policy: 'SPLITTABLE', weight: 1, basis: '' }],
    keepApart: [],
    labels: { A: ['Security · CH1'], B: ['Performance efficiency · CH2'], C: ['Performance efficiency · CH2'] },
  };
  const { record } = validateCountProposals(problem, { proposals: [
    { quantumCount: 2, rationale: 'r', criteria: [{ ruleId: 'S69-DIFFERING', assessment: 'two sets', evidenceIds: ['A', 'B'] }] },
    { quantumCount: 1, rationale: 'r', criteria: [{ ruleId: 'S19-KEEP-SIMPLE', assessment: 'small', evidenceIds: ['A'] }] },
  ] });
  const options = threeOptions(problem, record, DEFAULT_PREFERENCES, {}, 'SYNC_FIRST', null);

  it('offers the best acceptable partition of a count although an unacceptable one costs less, and puts acceptable options first', () => {
    // {A, B} {C} keeps the store whole and costs 3; it mixes two sets nothing joins, so k=2 is {A} {B, C}.
    const two = options.find((o) => o.k === 2)!;
    expect(two.groups).toEqual([['A'], ['B', 'C']]);
    expect(two.acceptability!.acceptable).toBe(true);
    const one = options.find((o) => o.k === 1)!;
    expect(one.acceptability!.acceptable).toBe(false);
    expect(one.tradeoff).toMatch(/ Unacceptable; no acceptable partition with k=1 was found\.$/);
    expect(options.at(-1)).toBe(one);
  });

  it('the guard warns on an avoidable mix and names the acceptable options', () => {
    const guard = verifyPartition(problem, [['A', 'B'], ['C']], DEFAULT_PREFERENCES, options, null);
    expect(guard.acceptability!.acceptable).toBe(false);
    expect(guard.warnings.filter((w) => w.startsWith('Unacceptable'))).toEqual([
      'Unacceptable: Q1 joins SYNC clusters with different characteristic sets {Security} + {Performance efficiency}; keeping them apart cuts no SYNC (S69-DIFFERING).',
      `Unacceptable partition (tax 1000); options ${options.filter((o) => o.acceptability!.acceptable).map((o) => o.option).join(', ')} are acceptable.`,
    ]);
    expect(verifyPartition(problem, [['A'], ['B', 'C']], DEFAULT_PREFERENCES, options, null).warnings.some((w) => w.startsWith('Unacceptable'))).toBe(false);
  });

  it('the guard never calls an unacceptable option better than an acceptable partition', () => {
    // {Security} and {Maintainability, Security} apart spread Security; joined they cost less on every axis, but nothing joins them.
    const sets: QuantumProblem = {
      components: ['A', 'B'].map((id) => ({ id, name: id })), edges: [], stores: [], keepApart: [],
      labels: { A: ['Security · CH1'], B: ['Security · CH1', 'Maintainability · CH2'] },
    };
    const proposals = [1, 2].map((quantumCount) => ({ quantumCount, rationale: 'r', criteria: [{ ruleId: 'S69-DIFFERING', assessment: 'x', evidenceIds: ['A'] }] }));
    const both = threeOptions(sets, validateCountProposals(sets, { proposals }).record);
    expect(both.map((o) => [o.option, o.k, o.acceptability!.acceptable, Object.values(o.vector)])).toEqual([
      ['A', 2, true, [0, 0, 0, 1, 1]], ['B', 1, false, [0, 0, 0, 0, 1]],
    ]);
    const warnings = (groups: string[][]) => verifyPartition(sets, groups, DEFAULT_PREFERENCES, both, null).warnings;
    expect(warnings([['A'], ['B']]).filter((w) => w.includes('better'))).toEqual([]);
    // One characteristic set is no mix, however many labels it has: only Maintainability with Security is.
    expect(warnings([['A'], ['B']])).toEqual(['1 mix(es) of different characteristics inside one quantum (S69-SCOPE).']);
    // An acceptable option is still named, and between two unacceptable partitions the cheaper one is.
    const unknown: QuantumProblem = { ...sets, labels: {}, edges: [{ id: 'E1', source: 'A', target: 'B', mode: 'ASYNC', weight: 1, localTransaction: false, basis: '' }] };
    const free = threeOptions(unknown, validateCountProposals(unknown, { proposals }).record);
    expect(verifyPartition(unknown, [['A', 'B']], DEFAULT_PREFERENCES, free, null).warnings).toEqual(['Option A is better than or equal on every cost axis.']);
  });
});

describe('the options follow the ranking of the leader, and their texts are true (ADR 0019)', () => {
  const edge = (id: string, source: string, target: string, mode: 'SYNC' | 'ASYNC' | 'UNKNOWN') => ({ id, source, target, mode, weight: 1, localTransaction: false, basis: '' });
  const parts = (ids: string[]) => ids.map((id) => ({ id, name: id }));
  const proposal = (quantumCount: number) => ({ quantumCount, rationale: `Because of ${quantumCount}.`, criteria: [{ ruleId: 'S69-DEFINITION', assessment: 'x', evidenceIds: ['C1'] }] });
  const optionsOf = (problem: QuantumProblem, counts: number[], leaderCount: number | null = null, extras: ThreeOptionsExtras = {}) => {
    const { record } = validateCountProposals(problem, { proposals: counts.map(proposal) });
    return threeOptions(problem, record, DEFAULT_PREFERENCES, {}, 'SYNC_FIRST', leaderCount, extras);
  };
  /** fix-sonnet56-biking2-r1: one dependency, of unknown mode, between C3 and C2; C3 and C4 have a characteristic each. */
  const biking: QuantumProblem = {
    components: parts(['C1', 'C2', 'C3', 'C4']), edges: [edge('REL3', 'C3', 'C2', 'UNKNOWN')], stores: [], keepApart: [],
    labels: { C3: ['Maintainability · CH7'], C4: ['Performance efficiency · CH12'] },
  };

  it('a count gets its best partition with the tax: a dependency of unknown mode is not cut when another partition keeps it', () => {
    const options = optionsOf(biking, [2, 3]);
    // On the five axes alone every k=3 costs 0 and the lowest id won: {C1, C2} {C3} {C4}, which cuts REL3.
    expect(options.map((o) => [o.option, o.groups, o.score, o.acceptability!.tax, o.status])).toEqual([
      ['A', [['C1', 'C2', 'C3'], ['C4']], 0, 0, 'EXHAUSTIVE_OPTIMAL'],
      ['B', [['C1'], ['C2', 'C3'], ['C4']], 0, 0, 'EXHAUSTIVE_OPTIMAL'],
      ['C', [['C1'], ['C2'], ['C3'], ['C4']], 0, 3, 'EXHAUSTIVE_OPTIMAL'],
    ]);
    expect(options.map((o) => o.tradeoff)).toEqual([
      'Cheapest of the options by score + tax.',
      'Same cost as A; only the number of quanta differs (S40, S19).',
      `Compared with A: UNKNOWN across boundaries +1.${NOT_GUARDED}`,
    ]);
  });

  it('the best partition for the count of the leader is the leader, also when an LLM partition leads the pool', () => {
    const leader = optimalOptions(biking, analyze(biking), DEFAULT_PREFERENCES, 'SYNC_FIRST').top[0]!;
    const best = revisedBestByCount(biking, analyze(biking), DEFAULT_PREFERENCES, 'SYNC_FIRST');
    expect(best(leader.groups.length).candidate).toMatchObject({ id: leader.id, groups: leader.groups });
    // Ten components without SYNC: the pool misses partitions that keep U with V, until one is among the candidates.
    const ids = ['U', 'V', 'W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8'];
    const loose: QuantumProblem = {
      components: parts(ids), edges: [edge('E1', 'U', 'V', 'UNKNOWN'), edge('E2', 'W1', 'W2', 'ASYNC')], stores: [], keepApart: [],
      labels: { U: ['Security · CH1'], V: ['Performance efficiency · CH2'] },
    };
    const analysis = analyze(loose);
    const own = revisedBestByCount(loose, analysis, DEFAULT_PREFERENCES, 'SYNC_FIRST')(2);
    expect(own).toMatchObject({ status: 'SEARCH_FEASIBLE', candidate: { k: 2 } });
    const proposed = makeCandidate(loose, 'LLM-01', [ids.filter((id) => id !== 'W2'), ['W2']], DEFAULT_PREFERENCES);
    const joined = revisedBestByCount(loose, { ...analysis, feasible: [...analysis.feasible, proposed] }, DEFAULT_PREFERENCES, 'SYNC_FIRST')(2);
    expect(joined).toMatchObject({ status: 'SEARCH_FEASIBLE', candidate: { id: 'LLM-01' } });
  });

  it('every option is in ranking order, the unacceptable ones too, whatever added it', () => {
    // As six of the mama-crm rounds: one SYNC cluster with four sets. The code's count for the sets (k=4) and the LLM's own
    // count (k=2) both cut SYNC; the one that cuts less comes first.
    const joined: QuantumProblem = {
      components: parts(['C1', 'C2', 'C3', 'C4']), edges: [edge('REL1', 'C1', 'C2', 'SYNC'), edge('REL2', 'C2', 'C3', 'SYNC'), edge('REL3', 'C3', 'C4', 'SYNC')], stores: [], keepApart: [],
      labels: { C1: ['Security · CH1'], C2: ['Reliability · CH2'], C3: ['Flexibility · CH3'], C4: ['Compatibility · CH4'] },
    };
    const options = optionsOf(joined, [2]);
    expect(options.map((o) => [o.option, o.k, o.vector.syncCross, o.acceptability!.acceptable])).toEqual([['A', 1, 0, true], ['B', 2, 1, false], ['C', 4, 3, false]]);
    const keys = options.map((o) => taxedKey(axisTuple(o.vector), o.k, o.acceptability!, 'SYNC_FIRST'));
    expect([...keys].sort(compareNumbers)).toEqual(keys);
  });

  it('option A says when it leads the ranking without being the cheapest', () => {
    // Apart, C1 and C2 split a store (6) and keep no ASYNC call inside; together they cost 1.
    const stored: QuantumProblem = {
      components: parts(['C1', 'C2']), edges: [edge('REL1', 'C1', 'C2', 'ASYNC')], keepApart: [], labels: {},
      stores: [{ id: 'D1', name: 'Shared', members: ['C1', 'C2'], policy: 'SPLITTABLE', weight: 1, basis: '' }],
    };
    expect(optionsOf(stored, [1, 2]).map((o) => [o.k, o.score, o.tradeoff])).toEqual([
      [2, 6, 'First in the ranking, not the cheapest: SYNC calls cut, then ASYNC calls kept inside a quantum, come before score + tax.'],
      [1, 1, 'Compared with A: data store split -1, ASYNC kept together +1.'],
    ]);
  });

  it('two options with one number of quanta do not claim that only the number differs', () => {
    const flat: QuantumProblem = { components: parts(['C1', 'C2', 'C3']), edges: [], stores: [], keepApart: [], labels: {} };
    const options = optionsOf(flat, [2], 2, { leaderGroups: [['C1', 'C3'], ['C2']] });
    const twos = options.filter((o) => o.k === 2).map((o) => [o.option, o.groups, o.tradeoff]);
    expect(twos).toEqual([
      ['B', [['C1', 'C2'], ['C3']], 'Same cost as A; only the number of quanta differs (S40, S19).'],
      ['C', [['C1', 'C3'], ['C2']], 'Same cost as A; only the number of quanta differs (S40, S19).'],
    ]);
    // The same two against each other: neither the cost nor the number differs.
    const pair = threeOptions(flat, validateCountProposals(flat, { proposals: [proposal(2)] }).record, DEFAULT_PREFERENCES, {}, 'SYNC_FIRST', 2, {
      leaderGroups: [['C1', 'C3'], ['C2']], best: (k) => (k === 2 ? revisedBestByCount(flat, analyze(flat), DEFAULT_PREFERENCES, 'SYNC_FIRST')(k) : { candidate: null, status: 'INFEASIBLE' }),
    });
    expect(pair.map((o) => o.tradeoff)).toEqual(['Cheapest of the options by score + tax.', 'Same cost and number of quanta as A; only the groups differ.']);
  });

  it('a count added for comparison says that it did not pass the guard only when it did not', () => {
    // No dependency at all: three SYNC clusters, one characteristic set. k=2 is added for comparison and cuts nothing.
    const flat: QuantumProblem = { components: parts(['C1', 'C2', 'C3']), edges: [], stores: [], keepApart: [], labels: {} };
    const two = optionsOf(flat, []).find((o) => o.k === 2)!;
    expect(two).toMatchObject({ guardOk: true, sources: ['Code: k=2 for comparison'], tradeoff: 'Same cost as A; only the number of quanta differs (S40, S19).' });
    const chain: QuantumProblem = { ...flat, edges: [edge('REL1', 'C1', 'C2', 'SYNC'), edge('REL2', 'C2', 'C3', 'SYNC')] };
    expect(optionsOf(chain, []).find((o) => o.k === 2)).toMatchObject({ guardOk: false, sources: ['Code: k=2 for comparison (did not pass the guard)'] });
  });

  it('a count the guard lets pass is never said to have failed it, also when a KEEP_APART pair forces SYNC to be cut', () => {
    // One SYNC cluster holding two sets and a KEEP_APART pair: the guard skips its cap, since the pair needs two quanta.
    const torn: QuantumProblem = {
      components: parts(['C1', 'C2']), edges: [edge('REL1', 'C1', 'C2', 'SYNC')], stores: [], keepApart: [{ left: 'C1', right: 'C2', basis: 'x' }],
      labels: { C1: ['Security · CH1'], C2: ['Reliability · CH2'] },
    };
    const [only] = optionsOf(torn, [2]);
    expect(only).toMatchObject({ k: 2, guardOk: true, acceptability: { acceptable: false } });
    expect(only!.sources).toContain('Code: 2 characteristic sets to satisfy, cuts SYNC/UNKNOWN');
    expect(only!.tradeoff).toBe('Cheapest of the options by score + tax. Unacceptable; no acceptable partition with k=2 was found.');
  });

  it('carries no text of the LLM: code picked the groups; a check is on this very count', () => {
    const joined: QuantumProblem = { ...biking, edges: [edge('REL1', 'C1', 'C2', 'SYNC'), edge('REL2', 'C2', 'C3', 'SYNC'), edge('REL3', 'C3', 'C4', 'SYNC')], labels: {} };
    const { record } = validateCountProposals(joined, { proposals: [proposal(3), proposal(1)] });
    expect(record.proposals.map((p) => [p.llmCount, p.guardedCount, p.rationale, p.checks.length])).toEqual([[3, 1, 'Because of 3.', 1], [1, 1, 'Because of 1.', 0]]);
    const options = threeOptions(joined, record);
    for (const o of options) expect(Object.keys(o)).not.toEqual(expect.arrayContaining(['llmRationale']));
    expect(JSON.stringify(options)).not.toContain('Because of');
    // k=1 is what the guard made of the LLM's 3: the check on 3 stays with the proposal and with the option of three quanta.
    expect(options.map((o) => [o.k, o.checks])).toEqual([[1, []], [2, []], [3, record.proposals[0]!.checks]]);
    const [system] = buildCountMessages({ problem: joined, requirements: [], preferences: DEFAULT_PREFERENCES, ranking: 'SYNC_FIRST', previousRound: null, leaderCount: 1 }).map((m) => m.content);
    expect(system).toContain('You propose NUMBERS of quanta, not groups');
    expect(system).toContain('do not say which components share a quantum');
  });

  it('the option for the characteristic sets says how many still share a quantum', () => {
    // Two dependencies of unknown mode join {Security} and {Performance efficiency}: keeping them (one mix) is cheaper than cutting both.
    const joined: QuantumProblem = {
      components: parts(['C1', 'C2', 'C3']), edges: [edge('REL1', 'C1', 'C2', 'UNKNOWN'), edge('REL2', 'C2', 'C1', 'UNKNOWN')], stores: [], keepApart: [],
      labels: { C1: ['Security · CH1'], C2: ['Performance efficiency · CH2'], C3: ['Security · CH1'] },
    };
    expect(characteristicFacts(joined)).toMatchObject({ quantaNeeded: 2, quantaReachable: 2 });
    const two = optionsOf(joined, []).find((o) => o.k === 2)!;
    expect(two.groups).toEqual([['C1', 'C2'], ['C3']]);
    expect(two.sources).toContain('Code: 2 characteristic sets to satisfy; still mixed: 2 in Q1');
    // Each set in a quantum of its own: nothing to add.
    expect(optionsOf({ ...joined, edges: [] }, []).find((o) => o.k === 2)!.sources).toContain('Code: 2 characteristic sets to satisfy');
  });

  it('a raised conflict says how many links it leaves out, and that a component splits off only when none is SYNC', () => {
    // A star: C1 (Security) is called by eleven others (Reliability); twelve components, eleven SYNC links.
    const star = (n: number): QuantumProblem => ({
      components: parts(Array.from({ length: n + 1 }, (_, i) => `C${i + 1}`)), stores: [], keepApart: [],
      edges: Array.from({ length: n }, (_, i) => edge(`REL${i + 1}`, `C${i + 2}`, 'C1', 'SYNC')),
      labels: Object.fromEntries(Array.from({ length: n + 1 }, (_, i) => [`C${i + 1}`, [i ? 'Reliability · CH2' : 'Security · CH1']])),
    });
    const [message] = conflictMessages(characteristicFacts(star(11)));
    expect(message).toContain('joined through REL1, REL2, REL3, REL4, REL5, REL6, REL7, REL8 and 3 more, so they must share one quantum');
    expect(message).toContain('To split a component off, make every SYNC link between it and the rest ASYNC and split the data they share (S75-ASYNC-SPLIT): one SYNC link left keeps it in.');
    expect(conflictMessages(characteristicFacts(star(2)))[0]).toContain('joined through REL1, REL2, so they must share one quantum');
  });
});
