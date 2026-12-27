import { describe, expect, it } from 'vitest';
import { readingCost } from './reading-cost.js';

const box = (id: string, x: number, y: number) =>
  `<g class="entity" data-qualified-name="${id}" id="${id}"><rect x="${x}" y="${y}" width="100" height="50"/></g>`;
const link = (from: string, to: string, d: string, label?: { x: number; y: number }) =>
  `<g class="link" data-entity-1="${from}" data-entity-2="${to}" id="${from}${to}"><path d="${d}"/>` +
  `${label ? `<text x="${label.x}" y="${label.y}" font-size="12" textLength="12">12</text>` : ''}</g>`;
const boxes = box('a', 0, 0) + box('b', 300, 0) + box('c', 0, 300) + box('d', 300, 300);
const cost = (...links: string[]) => readingCost(boxes + links.join(''));

const down = link('a', 'c', 'M50,50 L50,300');
const besideIt = link('b', 'd', 'M350,50 L350,300');

describe('readingCost', () => {
  it('is 0 without lines', () => {
    expect(readingCost(boxes)).toBe(0);
    expect(readingCost('no drawing')).toBe(0);
  });

  it('charges a crossing about 1', () => {
    const apart = cost(down, besideIt);
    const crossed = cost(link('a', 'd', 'M100,25 L310,25 L310,300'), link('b', 'c', 'M300,40 L320,40 L320,200 L50,200 L50,300'));
    expect(cost(link('a', 'd', 'M100,50 L300,300'), link('b', 'c', 'M300,50 L100,300')) - apart).toBeCloseTo(1, 0);
    expect(crossed).toBeGreaterThan(apart + 1);
  });

  it('charges a line through a box, and one that runs on top of another', () => {
    expect(cost(link('a', 'd', 'M100,25 L450,25 L450,325 L400,325'), besideIt)).toBeGreaterThan(cost(down, besideIt) + 5);
    expect(cost(down, link('a', 'c', 'M50.5,50 L50.5,300'))).toBeGreaterThan(cost(down, link('a', 'c', 'M80,50 L80,300')) + 5);
  });

  it('charges a label with a line through it, and one that could belong to another line', () => {
    const labelled = (x: number) => cost(link('a', 'c', 'M50,50 L50,300', { x, y: 200 }), link('a', 'c', 'M80,50 L80,300'));
    expect(labelled(34)).toBeLessThan(labelled(60));
    expect(labelled(60)).toBeLessThan(labelled(74));
  });

  it('counts a round corner like a sharp one', () => {
    const sharp = cost(link('a', 'd', 'M100,25 L350,25 L350,300'));
    const round = cost(link('a', 'd', 'M100,25 L345,25 C350,25 350,25 350,30 L350,300'));
    expect(round).toBeCloseTo(sharp, 1);
  });

  it('charges a drawing that is larger than a page', () => {
    const wide = boxes + box('far', 1700, 0) + down;
    expect(readingCost(wide)).toBeGreaterThan(readingCost(boxes + down) + 5);
  });
});
