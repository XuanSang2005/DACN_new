import { type Metric, METRIC_NAME, METRICS } from '../../records/input';
import { cx } from '../../ui';
import { Field, invalid, LINE } from './Field';
import { type MetricOrder, place } from './metric-order';
import { fieldId } from './problems';

const PLACE = ['1 · most important', '2', '3', '4 · least important'];

interface Props {
  order: MetricOrder;
  /** Said at the first free place. */
  error?: string;
  onOrder: (order: MetricOrder) => void;
}

/** The order of the four metrics, chosen place by place. No order is suggested: it is the user's (metric-order.ts). */
export function MetricOrderFields({ order, error, onOrder }: Props) {
  const free = order.indexOf('');
  return (
    <div className="grid gap-2.5 sm:grid-cols-2">
      {order.map((metric, i) => {
        const id = fieldId.metric(i);
        const wrong = i === free ? error : undefined;
        return (
          <Field key={i} id={id} label={PLACE[i]!} error={wrong}>
            <select id={id} value={metric} className={cx(LINE, wrong && '!border-bad')} {...invalid(id, wrong)}
              onChange={(e) => onOrder(place(order, i, e.target.value as Metric | ''))}>
              <option value="">choose…</option>
              {METRICS.map((m) => <option key={m} value={m}>{METRIC_NAME[m]}</option>)}
            </select>
          </Field>
        );
      })}
    </div>
  );
}
