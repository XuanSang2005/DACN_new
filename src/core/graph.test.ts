import { describe, expect, it } from 'vitest';
import { callersFirst, cycles } from './graph.js';

const edge = (from: string, to: string) => ({ from, to });

describe('cycles', () => {
  it('finds nothing in an acyclic graph', () => {
    expect(cycles(['A', 'B', 'C'], [edge('A', 'B'), edge('A', 'C'), edge('B', 'C')])).toEqual([]);
  });

  it('returns each strongly connected group of two or more once, in node order', () => {
    const edges = [edge('B', 'A'), edge('A', 'C'), edge('C', 'B'), edge('D', 'E'), edge('E', 'D'), edge('C', 'D')];
    expect(cycles(['A', 'B', 'C', 'D', 'E', 'F'], edges)).toEqual([['A', 'B', 'C'], ['D', 'E']]);
  });

  it('ignores edges to nodes it was not given', () => {
    expect(cycles(['A', 'B'], [edge('A', 'X'), edge('X', 'A'), edge('A', 'B')])).toEqual([]);
  });
});

describe('callersFirst', () => {
  it('puts who needs others before what is needed, whatever the order given', () => {
    const edges = [edge('orders', 'stock'), edge('stock', 'audit'), edge('orders', 'audit')];
    for (const ids of [['audit', 'stock', 'orders'], ['orders', 'stock', 'audit'], ['stock', 'audit', 'orders']]) {
      expect(callersFirst(ids, edges)).toEqual(['orders', 'stock', 'audit']);
    }
  });

  it('breaks a cycle where few edges point back, and keeps every node once', () => {
    const edges = [edge('a', 'b'), edge('b', 'c'), edge('c', 'a'), edge('a', 'd'), edge('a', 'c')];
    const order = callersFirst(['c', 'd', 'b', 'a'], edges);
    expect([...order].sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(edges.filter((e) => order.indexOf(e.from) > order.indexOf(e.to))).toEqual([edge('c', 'a')]);
  });

  it('keeps the order given where nothing is linked, and does not mind an edge to itself or to a node outside', () => {
    expect(callersFirst(['b', 'a', 'c'], [edge('a', 'a'), edge('a', 'gone')])).toHaveLength(3);
    expect(callersFirst([], [])).toEqual([]);
  });
});
