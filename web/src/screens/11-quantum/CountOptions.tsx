import type { CountOption } from '../../api/types';
import { cx } from '../../ui';
import { Verdict } from './Acceptability';
import { axisRows, groupLines } from './axes';
import { preferredOption } from './selection';

const frame = (o: CountOption) =>
  o.acceptability?.acceptable === false ? 'border-dashed border-bad' : o.guardOk ? 'border-ink' : 'border-dashed border-wait';

/**
 * Options A/B/C of the quantum count: the best partition for each count (acceptable first), its cost and its trade-off. Code
 * picked the groups: what the LLM says of a count is in the proposal list above, not here. The count guard looks at the
 * number of quanta only; the verdict says whether the partition itself is acceptable. An unacceptable option stays on
 * the list for the reviewer, but the selection starts from the first acceptable one that passes the guard.
 */
export function CountOptions({ options, names }: { options: CountOption[]; names: Map<string, string> }) {
  if (!options.length) return <p className="m-0 text-muted">No option: no partition satisfies the hard rules.</p>;
  const start = preferredOption(options);
  return (
    <ul className="m-0 grid list-none gap-2 p-0 xl:grid-cols-3">
      {options.map((o) => (
        <li key={o.option} className={cx('grid content-start gap-1 border-[1.5px] p-2.5', frame(o))}>
          <div className="flex items-baseline justify-between gap-2">
            <span className="flex items-baseline gap-2">
              <b className="font-mono text-lead">{o.option}</b>
              {o === start && <span className="text-tag text-ink-2">default start</span>}
            </span>
            <span className="font-mono text-tag">k={o.k} · score {o.score}</span>
          </div>
          {groupLines(o.groups, names).map((line) => <span key={line}>{line}</span>)}
          <dl className="m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 text-tag">
            {axisRows(o.vector).map((r) => (
              <div key={r.key} className="contents">
                <dt className="text-muted">{r.label}</dt>
                <dd className={cx('m-0 text-right font-mono', r.value ? 'text-ink' : 'text-muted')}>{r.value}</dd>
              </div>
            ))}
          </dl>
          <span className={cx('text-tag', o.guardOk ? 'text-ink-2' : 'font-medium text-wait')}>
            {o.guardOk ? 'Count passes the check' : 'Count does not pass the check as proposed'} · {o.sources.join('; ')}
          </span>
          {o.acceptability && <Verdict a={o.acceptability} />}
          <span className="text-ink-2">{o.tradeoff}</span>
          {o.checks.map((c) => <span key={c} className="text-tag text-wait">⚠ {c}</span>)}
        </li>
      ))}
    </ul>
  );
}
