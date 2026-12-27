import { describe, expect, it } from 'vitest';
import { linkEnds, matchLinks } from './edges';

const components = ['C1', 'C2', 'C3'];
const rels = [
  { id: 'REL1', from: 'C1', to: 'C2' },
  { id: 'REL2', from: 'C2', to: 'C3' },
  { id: 'REL3', from: 'C1', to: 'C2' },
];

describe('linkEnds', () => {
  it('reads the component numbers of a path id', () => {
    expect(linkEnds('n5-n3')).toEqual({ from: 5, to: 3 });
    expect(linkEnds('n12-n1-1')).toEqual({ from: 12, to: 1 });
    // A dependency on an external system is an arrow, which PlantUML names in words.
    expect(linkEnds('n7-to-n12')).toEqual({ from: 7, to: 12 });
    expect(linkEnds('n2-to-n6-1')).toEqual({ from: 2, to: 6 });
    expect(linkEnds('lnk15')).toBeNull();
  });
});

describe('matchLinks', () => {
  it('takes the numbered dependency of a compact label', () => {
    expect(matchLinks([{ from: 1, to: 2, label: '3 (?)' }, { from: 2, to: 3, label: '2 «sync»' }], components, rels)).toEqual(['REL3', 'REL2']);
  });
  it('matches capability labels by their ends, in model order', () => {
    const links = [{ from: 1, to: 2, label: 'Book a slot' }, { from: 1, to: 2, label: 'Cancel a slot' }];
    expect(matchLinks(links, components, rels)).toEqual(['REL1', 'REL3']);
  });
  it('ignores a number that names a dependency between other components', () => {
    expect(matchLinks([{ from: 2, to: 3, label: '1 login check' }], components, rels)).toEqual(['REL2']);
  });
  it('leaves a link with no dependency between its ends unmatched', () => {
    expect(matchLinks([{ from: 3, to: 1, label: '' }, { from: 9, to: 1, label: '1' }], components, rels)).toEqual([null, null]);
  });
});
