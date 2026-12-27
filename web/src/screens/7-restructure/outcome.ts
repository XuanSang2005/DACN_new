import type { RestructureOutput } from '../../api/types';

// What a restructure pass did with the issues it was given. Declining an issue and turning it into a question are
// entries of the change log, but they change nothing in the model, so they are counted apart.

export type IssueOutcome = 'changed' | 'asked' | 'declined' | 'open';

const NOT_A_CHANGE: Record<string, IssueOutcome> = { ask_ba: 'asked', decline: 'declined' };

export interface RestructureOutcome {
  /** Entries of the change log that changed the model. */
  changes: number;
  /** Issues by what became of them. */
  changed: number;
  asked: number;
  declined: number;
  open: number;
  of: (issueId: string) => IssueOutcome;
}

export function restructureOutcome({ changes, issues }: Pick<RestructureOutput, 'changes' | 'issues'>): RestructureOutcome {
  const outcome = new Map<string, IssueOutcome>();
  for (const c of changes) {
    for (const id of c.issueIds) if (outcome.get(id) !== 'changed') outcome.set(id, NOT_A_CHANGE[c.kind] ?? 'changed');
  }
  const of = (id: string) => outcome.get(id) ?? 'open';
  const count = (o: IssueOutcome) => issues.filter((i) => of(i.id) === o).length;
  return { changes: changes.filter((c) => !(c.kind in NOT_A_CHANGE)).length, changed: count('changed'), asked: count('asked'), declined: count('declined'), open: count('open'), of };
}
