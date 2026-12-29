import type { Finding } from '../api/types';

// The findings.json files of a run (as the server lists them, one group per path) as one list,
// each finding with where it comes from and the model revision it belongs to.

export interface RunFinding extends Finding {
  /** The step folder it was written in, e.g. "5-interactions/rev-1". */
  where: string;
  revision: number;
}

/**
 * The revision a step folder belongs to: its `rev-<n>` (`revision-<n>` for one a person made); steps 0-4 run
 * once and build revision 0; any other folder without a revision (8-render) is about the current one.
 */
export function findingRevision(step: string, current: number): number {
  const rev = /(?:^|\/)rev(?:ision)?-(\d+)(?:\/|$)/.exec(step);
  if (rev) return Number(rev[1]);
  const n = Number.parseInt(step, 10);
  return Number.isFinite(n) && n <= 4 ? 0 : current;
}

/** Without those of a revision that is being made or never was (a comment that failed): the current one is the last there is. */
export function runFindings(groups: { step: string; findings: Finding[] }[], current: number): RunFinding[] {
  return groups.flatMap((g) => g.findings.map((f) => ({ ...f, where: g.step, revision: findingRevision(g.step, current) }))).filter((f) => f.revision <= current);
}

/** Revisions that have findings, newest first, with how many each has. */
export function revisionCounts(findings: RunFinding[]): { revision: number; count: number }[] {
  const counts = new Map<number, number>();
  for (const f of findings) counts.set(f.revision, (counts.get(f.revision) ?? 0) + 1);
  return [...counts].sort((a, b) => b[0] - a[0]).map(([revision, count]) => ({ revision, count }));
}
