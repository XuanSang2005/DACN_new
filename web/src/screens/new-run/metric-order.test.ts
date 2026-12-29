import { describe, expect, it } from 'vitest';
import { isComplete, type MetricOrder, NO_ORDER, orderFrom, place } from './metric-order';

const choose = (...steps: [number, MetricOrder[number]][]) => steps.reduce((order, [at, metric]) => place(order, at, metric), NO_ORDER);

describe('the order of the metrics', () => {
  it('starts without one: the user chooses it', () => {
    expect(NO_ORDER).toEqual(['', '', '', '']);
    expect(isComplete(NO_ORDER)).toBe(false);
  });

  it('gives the last free place to the one metric that is left', () => {
    expect(choose([0, 'scaling_gain'], [1, 'cpu_utilisation'])).toEqual(['scaling_gain', 'cpu_utilisation', '', '']);
    const order = choose([0, 'scaling_gain'], [1, 'cpu_utilisation'], [3, 'response_time_p95']);
    expect(order).toEqual(['scaling_gain', 'cpu_utilisation', 'sustainable_throughput', 'response_time_p95']);
    expect(isComplete(order)).toBe(true);
  });

  it('never holds a metric twice: one that already has a place changes places', () => {
    expect(choose([0, 'scaling_gain'], [1, 'cpu_utilisation'], [1, 'scaling_gain'])).toEqual(['cpu_utilisation', 'scaling_gain', '', '']);
    expect(choose([0, 'scaling_gain'], [2, 'scaling_gain'])).toEqual(['', '', 'scaling_gain', '']);
  });

  it('leaves a place free when its metric is taken out', () => {
    expect(place(['scaling_gain', 'cpu_utilisation', 'sustainable_throughput', 'response_time_p95'], 1, '')).toEqual(['scaling_gain', '', 'sustainable_throughput', 'response_time_p95']);
  });

  it('starts from what an input gives: each known metric once, in its order', () => {
    expect(orderFrom(['cpu_utilisation', 'latency', 'cpu_utilisation', 'scaling_gain'])).toEqual(['cpu_utilisation', 'scaling_gain', '', '']);
    expect(orderFrom(undefined)).toEqual(NO_ORDER);
    expect(orderFrom('cpu_utilisation')).toEqual(NO_ORDER);
  });
});
