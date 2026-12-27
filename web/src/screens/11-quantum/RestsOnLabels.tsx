import type { RoundView } from '../../api/types';
import { cx } from '../../ui';
import { labelLines } from './selection';

/** Sentences shown at once; the others open on demand (a small model can rest on every label it has). */
const SHOWN = 3;

/**
 * Which labels the count of the leading partition rests on (ADR 0017), where the reviewer picks the partition: a label
 * that decides the count alone is worth checking before confirming. Shows nothing when it was not worked out.
 */
export function RestsOnLabels({ round, names }: { round: RoundView; names: Map<string, string> }) {
  const { leader, labelSensitivity } = round.options ?? {};
  if (!leader || !labelSensitivity) return null;
  const lines = labelLines(labelSensitivity, leader.k, names);
  const more = lines.slice(SHOWN);
  return (
    <div className={cx('grid gap-1 border-l-2 pl-2', labelSensitivity.changes.length ? 'border-wait' : 'border-line text-ink-2')}>
      {lines.slice(0, SHOWN).map((line) => <span key={line}>{line}</span>)}
      {more.length > 0 && (
        <details>
          <summary className="cursor-pointer text-ink-2">{more.length} more {more.length === 1 ? 'label changes' : 'labels change'} the count</summary>
          <div className="grid gap-1 pt-1">{more.map((line) => <span key={line}>{line}</span>)}</div>
        </details>
      )}
    </div>
  );
}
