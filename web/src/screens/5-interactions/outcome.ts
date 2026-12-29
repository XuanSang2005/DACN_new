import type { RestructureOutput } from '../../api/types';

// What became of a gap step 5 names: a concern, or a scenario the model does not carry whole. A later revision lists the
// gaps of the earlier ones too (docs/adr/0018), so one a pass declined stands beside those still open.

export type OutcomeState = 'changed' | 'asked' | 'declined' | 'open';
export interface Outcome { state: OutcomeState; text: string }

/** One output that worked on the issues of a revision (pipeline/revisions.ts `passesOn`); null where nothing has. */
export type Pass = { name: string; output: RestructureOutput } | null;

const OPEN: Outcome = { state: 'open', text: 'Still open' };

/** What a pass did with an issue it was given; a change it made for the issue counts before a decision. */
function didWith({ name, output }: NonNullable<Pass>, id: string): Outcome {
  const answers = output.changes.filter((c) => c.issueIds.includes(id));
  const decided = answers.find((c) => c.kind === 'ask_ba') ?? answers.find((c) => c.kind === 'decline');
  if (answers.some((c) => c.kind !== 'ask_ba' && c.kind !== 'decline')) return { state: 'changed', text: `Answered by a change in ${name}` };
  if (!decided) return OPEN;
  if (decided.kind === 'decline') return { state: 'declined', text: `Declined in ${name}: ${decided.reason}` };
  return { state: 'asked', text: `Asked the Solution Architect in ${name}: ${output.questions?.find((q) => q.issueId === id)?.question ?? decided.reason}` };
}

/**
 * `passes`: what worked on the revisions up to the one on screen, in order, null at the end when nothing has worked on that one.
 * `left`: the issues left open, when the one on screen is the last. The last pass that was given a gap says what became of it.
 * When that is an earlier pass, only a decision of it holds: a gap it changed the model for is still listed, so the change did
 * not close it.
 */
export function gapOutcomes(passes: readonly Pass[], left: readonly string[]): (id: string) => Outcome {
  return (id) => {
    if (left.includes(id)) return OPEN;
    for (let n = passes.length; n > 0; n--) {
      const pass = passes[n - 1];
      if (!pass?.output.issues.some((i) => i.id === id)) continue;
      const outcome = didWith(pass, id);
      return outcome.state === 'changed' && n < passes.length ? OPEN : outcome;
    }
    return OPEN;
  };
}
