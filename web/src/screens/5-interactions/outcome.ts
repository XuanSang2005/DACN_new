import type { RestructureOutput } from '../../api/types';

// What became of a gap step 5 names: a concern, or a scenario the model does not carry whole. A later revision lists the
// gaps of the earlier ones too (docs/adr/0018), so one a pass declined stands beside those still open.

export type OutcomeState = 'changed' | 'asked' | 'declined' | 'open';
export interface Outcome { state: OutcomeState; text: string }

const OPEN: Outcome = { state: 'open', text: 'Still open' };

/** What pass `n` did with an issue it was given; a change it made for the issue counts before a decision. */
function didWith(pass: RestructureOutput, id: string, n: number): Outcome {
  const answers = pass.changes.filter((c) => c.issueIds.includes(id));
  const decided = answers.find((c) => c.kind === 'ask_ba') ?? answers.find((c) => c.kind === 'decline');
  if (answers.some((c) => c.kind !== 'ask_ba' && c.kind !== 'decline')) return { state: 'changed', text: `Answered by a change in pass ${n}` };
  if (!decided) return OPEN;
  if (decided.kind === 'decline') return { state: 'declined', text: `Declined in pass ${n}: ${decided.reason}` };
  return { state: 'asked', text: `Asked the Solution Architect in pass ${n}: ${pass.questions?.find((q) => q.issueId === id)?.question ?? decided.reason}` };
}

/**
 * `passes`: the step 7 output on each revision up to the one on screen, null where step 7 did not run. `left`: the issues the
 * loop left open, when the one on screen is the last. The last pass that was given a gap says what became of it. When that is
 * an earlier pass, only a decision of it holds: a gap it changed the model for is still listed, so the change did not close it.
 */
export function gapOutcomes(passes: readonly (RestructureOutput | null)[], left: readonly string[]): (id: string) => Outcome {
  return (id) => {
    if (left.includes(id)) return OPEN;
    for (let n = passes.length; n > 0; n--) {
      const pass = passes[n - 1];
      if (!pass?.issues.some((i) => i.id === id)) continue;
      const outcome = didWith(pass, id, n);
      return outcome.state === 'changed' && n < passes.length ? OPEN : outcome;
    }
    return OPEN;
  };
}
