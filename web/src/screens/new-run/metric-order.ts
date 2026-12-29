import { type Metric, METRICS } from '../../records/input';

// The order of the four metrics while it is being chosen. It is the one part of the input without a "not given": the contract
// wants each metric exactly once, so it starts empty and only the user fills it.

/** One place each, the most important first; '' where nothing is chosen yet. */
export type MetricOrder = (Metric | '')[];
export const NO_ORDER: MetricOrder = METRICS.map(() => '');

export const isComplete = (order: MetricOrder) => order.every((m) => m !== '');

/**
 * Puts a metric at a place, or takes the one there out (''). A metric that already has a place changes places with the one it
 * replaces; when that leaves one place free, the one metric left goes there, since nothing else can.
 */
export function place(order: MetricOrder, at: number, metric: MetricOrder[number]): MetricOrder {
  const next = order.map((m, i) => (i === at ? metric : m !== '' && m === metric ? order[at]! : m));
  const left = METRICS.filter((m) => !next.includes(m));
  return metric !== '' && left.length === 1 ? next.map((m) => (m === '' ? left[0]! : m)) : next;
}

/** The order an input gives, as far as it can be read: each known metric once. */
export function orderFrom(value: unknown): MetricOrder {
  const known = Array.isArray(value) ? METRICS.filter((m) => value.includes(m)).sort((a, b) => value.indexOf(a) - value.indexOf(b)) : [];
  return NO_ORDER.map((_, i) => known[i] ?? '');
}
