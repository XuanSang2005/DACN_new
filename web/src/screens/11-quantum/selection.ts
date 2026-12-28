import type { CountOption, GuardResult, LabelSensitivity, Leader, OptionLabel } from '../../api/types';

// The selection editor of stage 4.5 step 6: where it starts and whether the guard result on screen is about
// the groups being edited. The server confirms only the partition its last guard checked (same groups,
// order ignored), so Confirm is enabled on the same condition.

/** Members sorted, groups sorted by first member, empty groups dropped. */
export const canonical = (groups: string[][]): string[][] =>
  groups.filter((g) => g.length).map((g) => [...g].sort()).sort((a, b) => (a[0]! < b[0]! ? -1 : a[0]! > b[0]! ? 1 : 0));

export const sameGroups = (a: string[][], b: string[][]) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/**
 * What the check says of a partition, in words. A partition may pass the hard rules and still break a quantum rule
 * (a SYNC call cut, an avoidable mix): the reviewer may confirm it, but it is never called passed.
 */
export function guardVerdict(guard: GuardResult): { text: string; short: string; tone: 'ok' | 'warn' | 'bad' } {
  if (guard.status === 'BLOCKED') return { text: 'Check failed', short: 'blocked', tone: 'bad' };
  if (guard.acceptability?.acceptable === false) return { text: 'Allowed, but it breaks a quantum rule', short: 'breaks a rule', tone: 'bad' };
  return guard.status === 'PASSED' ? { text: 'Check passed', short: 'passed', tone: 'ok' } : { text: 'Check passed with warnings', short: 'passed with warnings', tone: 'warn' };
}

const anyOf = (names: string[]) => (names.length === 1 ? names[0]! : `any one of ${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/**
 * What the count `k` of the leading partition rests on, in words: one sentence per group of labels that change it in the
 * same way (as `labelGroups` in src/steps/11-quantum/solver.ts: a need on the whole system is a label on every component,
 * and one sentence for each would repeat it), one line when there is none, nothing when it was not worked out.
 */
export function labelLines(sensitivity: LabelSensitivity | null, k: number, names: Map<string, string>): string[] {
  if (!sensitivity) return [];
  if (!sensitivity.changes.length) return [`No single label changes how many quanta the leading partition has (${sensitivity.checked} checked).`];
  const byLabel = new Map<string, { k: number; labels: string[]; on: string[] }>();
  for (const c of sensitivity.changes) {
    const group = byLabel.get(`${c.k}|${c.characteristic}`) ?? { k: c.k, labels: [c.characteristic], on: [] };
    group.on.push(names.get(c.componentId) ?? c.componentId);
    byLabel.set(`${c.k}|${c.characteristic}`, group);
  }
  const groups = new Map<string, { k: number; labels: string[]; on: string[] }>();
  for (const g of byLabel.values()) {
    const same = groups.get(`${g.k}|${g.on.join('|')}`);
    if (same) same.labels.push(...g.labels);
    else groups.set(`${g.k}|${g.on.join('|')}`, g);
  }
  return [...groups.values()].map((g) => `Without ${anyOf(g.labels)} on ${anyOf(g.on)}, the leading partition has ${g.k} ${g.k === 1 ? 'quantum' : 'quanta'} instead of ${k}.`);
}

/** The guard checked exactly these groups and did not block them. */
export const guardPasses = (guard: GuardResult | null | undefined, groups: string[][]): guard is GuardResult =>
  !!guard && guard.status !== 'BLOCKED' && sameGroups(guard.groups, groups);

/**
 * The option a selection starts from (as `preferredOption` in src/steps/11-quantum/count.ts): the first one that is
 * acceptable and whose count passes the guard; when there is none, or the count was recorded before options carried
 * a verdict, option A.
 */
export const preferredOption = (options: CountOption[]): CountOption | undefined =>
  options.find((o) => o.guardOk && o.acceptability?.acceptable === true) ?? options[0];

/** Where the editor starts: the groups last guarded in the round, else the preferred option, else the solver's leader. */
export function initialSelection(guard: GuardResult | null, options: CountOption[], leader: Leader | null): { base: OptionLabel | null; groups: string[][] } {
  if (guard) return { base: guard.baseOption ?? null, groups: guard.groups };
  const start = preferredOption(options);
  if (start) return { base: start.option, groups: start.groups };
  return { base: null, groups: leader?.groups ?? [] };
}
