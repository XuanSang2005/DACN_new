import type { Finding } from '../../contracts/finding.js';
import { digestOf } from '../../core/digest.js';
import {
  type CountOption, DEFAULT_PREFERENCES, type GuardResult, type OptionLabel, type Preferences, type QuantumProblem,
  type Recheck, type Selection,
} from './contract.js';
import { acceptability, axisTuple, axisVector, canonicalGroups, costDrivers, groupIndex, hardConstraints, ruleText, scoreOf, shapeIssues, vectorOf, violatedBy } from './costs.js';
import { axisDelta } from './count.js';
import { finding, RULES } from './rules.js';

// The guard on the reviewer's partition, the confirmation and the recheck (Studio `verify_partition`,
// `confirm_selection`, `recheck_selection`). A selection is tied to the digest of the problem it was
// checked on; any later change to the problem makes it STALE until confirmed again.

/** SHA-256 of the canonical JSON of the problem (Studio `architecture_digest`). */
export const problemDigest = (problem: QuantumProblem): string => digestOf(problem);

/**
 * Blocking: a component missing, unknown or repeated, an empty quantum (returned at once, no score), a hard
 * constraint broken. Warnings: each cut SYNC edge (S69-DEFINITION), each cut UNKNOWN edge (S75), a store
 * split (S73), a mixed quantum (S69-SCOPE), an avoidable mix of characteristic sets and an unacceptable partition
 * when an acceptable option exists (revised Pareto), options at least as good on every axis (an unacceptable one only
 * when the partition is unacceptable too).
 */
export function verifyPartition(
  problem: QuantumProblem, groups: readonly (readonly string[])[], prefs: Preferences = DEFAULT_PREFERENCES,
  options: readonly CountOption[] = [], baseOption: OptionLabel | null = null, now = new Date(),
): GuardResult {
  const blocking = shapeIssues(problem, groups);
  const warnings: string[] = [];
  const canonical = canonicalGroups(groups);
  const inputDigest = problemDigest(problem);
  const head = {
    groups: canonical, k: groups.filter((g) => g.length).length, inputDigest, checkedAt: now.toISOString(),
    digest: digestOf({ input: inputDigest, groups: canonical }),
  };
  if (blocking.length) return { ...head, status: 'BLOCKED', blocking, warnings };
  const where = groupIndex(canonical);
  for (const rule of hardConstraints(problem)) if (violatedBy(rule, where)) blocking.push(ruleText(rule));
  for (const e of problem.edges) {
    if (where.get(e.source) === where.get(e.target)) continue;
    if (e.mode === 'SYNC') warnings.push(`${e.id} ${e.source}→${e.target} is SYNC but lies in two quanta (S69-DEFINITION).`);
    else if (e.mode === 'UNKNOWN') warnings.push(`${e.id} ${e.source}→${e.target} has an unknown mode and is cut; a split is allowed only at an ASYNC edge (S75).`);
  }
  const vector = vectorOf(costDrivers(problem, canonical));
  if (vector[1]) warnings.push(`Splits ${vector[1]} data store(s) across quantum boundaries (S73-SHARED-DB).`);
  if (vector[4]) warnings.push(`${vector[4]} mix(es) of different characteristics inside one quantum (S69-SCOPE).`);
  const verdict = acceptability(problem, canonical, prefs, scoreOf(vector, prefs));
  const better = options.filter((row) => {
    const v = axisTuple(row.vector);
    // The five axes do not see a broken quantum rule: an option that breaks one is no better than a partition that breaks none.
    const allowed = row.acceptability?.acceptable !== false || !verdict.acceptable;
    return allowed && v.join() !== vector.join() && v.every((x, i) => x <= vector[i]!);
  }).map((row) => row.option);
  if (better.length) warnings.push(`Option ${better.join(', ')} is better than or equal on every cost axis.`);
  for (const v of verdict.violations.filter((x) => x.kind === 'AVOIDABLE_MIX')) {
    warnings.push(`Unacceptable: Q${v.quanta[0]} joins SYNC clusters with different characteristic sets ${v.subject}; keeping them apart cuts no SYNC (S69-DIFFERING).`);
  }
  const acceptable = options.filter((row) => row.acceptability?.acceptable).map((row) => row.option);
  if (!verdict.acceptable && acceptable.length) warnings.push(`Unacceptable partition (tax ${verdict.tax}); ${acceptable.length > 1 ? 'options' : 'option'} ${acceptable.join(', ')} ${acceptable.length > 1 ? 'are' : 'is'} acceptable.`);
  const base = options.find((row) => row.option === baseOption);
  return {
    ...head, status: blocking.length ? 'BLOCKED' : warnings.length ? 'PASSED_WITH_WARNINGS' : 'PASSED', blocking, warnings,
    score: scoreOf(vector, prefs), vector: axisVector(vector), acceptability: verdict, baseOption, modified: Boolean(base && JSON.stringify(canonicalGroups(base.groups)) !== JSON.stringify(canonical)),
    deltaVsBase: base ? axisDelta(axisTuple(base.vector), vector) : [],
  };
}

/** Records the reviewer's choice only when the guard ran on exactly these groups and this problem, and did not block. */
export function confirmSelection(
  problem: QuantumProblem, guard: GuardResult | null, groups: readonly (readonly string[])[],
  who: { actor: string; rationale: string }, now = new Date(),
): { ok: true; selection: Selection } | { ok: false; error: string } {
  if (!who.actor.trim() || !who.rationale.trim()) return { ok: false, error: 'Enter the reviewer and the reason for the choice.' };
  if (!guard || guard.inputDigest !== problemDigest(problem) || JSON.stringify(guard.groups) !== JSON.stringify(canonicalGroups(groups))) {
    return { ok: false, error: 'The partition changed after the last check. Run the guard again before confirming.' };
  }
  if (guard.status === 'BLOCKED') return { ok: false, error: `Guard blocked: ${guard.blocking.join(' ')}` };
  return {
    ok: true,
    selection: {
      id: `quantum-selection-${guard.digest.slice(0, 8)}`, option: guard.baseOption ?? null, modified: guard.modified ?? false,
      groups: guard.groups, k: guard.k, score: guard.score!, vector: guard.vector!, guardStatus: guard.status,
      guardWarnings: guard.warnings, guardDigest: guard.digest, inputDigest: guard.inputDigest,
      actor: who.actor.trim().slice(0, 100), rationale: who.rationale.trim().slice(0, 1000), recordedAt: now.toISOString(),
      provenance: 'HUMAN_DECISION',
    },
  };
}

/** CURRENT when the problem is unchanged; otherwise STALE with the guard re-run on the old groups (components that no longer exist dropped). */
export function recheck(
  problem: QuantumProblem, selection: Selection | null, prefs: Preferences = DEFAULT_PREFERENCES,
  options: readonly CountOption[] = [], now = new Date(),
): Recheck {
  if (!selection) return null;
  if (selection.inputDigest === problemDigest(problem)) return { status: 'CURRENT', guard: null };
  const ids = new Set(problem.components.map((c) => c.id));
  const groups = selection.groups.map((g) => g.filter((c) => ids.has(c)));
  return { status: 'STALE', guard: verifyPartition(problem, groups, prefs, options, selection.option, now) };
}

/** Findings for a guard result (blocking items, then warnings). */
export const guardFindings = (guard: GuardResult, path = ''): Finding[] => [
  ...guard.blocking.map((m) => finding(RULES.GUARD_BLOCKED, 'blocking', path, m)),
  ...guard.warnings.map((m) => finding(RULES.GUARD_WARNING, 'warning', path, m)),
];

/** A finding when a confirmed selection no longer matches the problem. */
export const recheckFindings = (result: Recheck): Finding[] => result?.status === 'STALE'
  ? [finding(RULES.SELECTION_STALE, 'warning', '', `The problem changed after the selection was confirmed; the guard now says ${result.guard.status}. Confirm a partition again.`), ...guardFindings(result.guard)]
  : [];
