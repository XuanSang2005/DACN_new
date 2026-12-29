import type { StyleStatus } from '../../api/types';
import { plural } from '../../pipeline/format';
import { styleName } from './names';

/** What computing again costs, asked before it runs: the decision made on the result, the saved answers. Null when neither exists. */
export function recomputeCost({ decisions, answers }: Pick<StyleStatus, 'decisions' | 'answers'>): string | null {
  const decided = decisions.filter((d) => d.current).at(-1);
  if (!decided && answers.length === 0) return null;
  return [
    'Computing again replaces this result.',
    ...(decided ? [decided.decision === 'HUMAN_APPROVED'
      ? `The approval of ${styleName(decided.l1)} stops counting if the result changes; 4.7 and 4.8 then have to be computed again.`
      : 'The decision made on it stops counting if the result changes.'] : []),
    ...(answers.length > 0 ? [`The ${plural(answers.length, 'saved answer')} on the cards will be cleared.`] : []),
  ].join(' ');
}
