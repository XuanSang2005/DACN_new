import { describe, expect, it } from 'vitest';
import { drawnAs, foldedInto, hasModeLetters, lineNumber, matchLinks } from './edges';

/** REL2 was dropped by a restructure pass: the ids have a gap. */
const rels = [
  { id: 'REL1', from: 'C1', to: 'C2' },
  { id: 'REL3', from: 'C2', to: 'C3' },
  { id: 'REL4', from: 'C1', to: 'C3' },
  { id: 'REL7', from: 'C2', to: 'C1' },
];
const line = (from: string | undefined, to: string | undefined, label: string) => ({ from, to, label });

describe('lineNumber', () => {
  it('is the digits of the id, the number on the line and in the table', () => {
    expect(rels.map((r) => lineNumber(r.id))).toEqual(['1', '3', '4', '7']);
    expect(lineNumber('rel_a_uses_b')).toBe('rel_a_uses_b');
  });
});

describe('matchLinks', () => {
  it('finds the dependency by the id its number names', () => {
    expect(matchLinks([line('C2', 'C3', '3 (?) s'), line('C1', 'C2', '1'), line('C2', 'C1', '7 «sync»')], rels)).toEqual(['REL3', 'REL1', 'REL7']);
    expect(matchLinks([line('C2', 'C3', '3 (?) async'), line('C2', 'C1', '7 async')], rels)).toEqual(['REL3', 'REL7']);
    // Two dependencies between the same components: the number tells them apart.
    const twins = [...rels, { id: 'REL9', from: 'C1', to: 'C2' }];
    expect(matchLinks([line('C1', 'C2', '9 a'), line('C1', 'C2', '1 s')], twins)).toEqual(['REL9', 'REL1']);
  });
  it('matches a diagram drawn when the number was the place in the list by the two ends', () => {
    // 2, 3 and 4 are the places of REL3, REL4 and REL7; read as ids, 3 and 4 name dependencies between other components.
    expect(matchLinks([line('C1', 'C2', '1'), line('C2', 'C3', '2 (?) «sync»'), line('C1', 'C3', '3'), line('C2', 'C1', '4')], rels)).toEqual(['REL1', 'REL3', 'REL4', 'REL7']);
  });
  it('matches a written-out capability by the two ends, in model order', () => {
    const twins = [...rels, { id: 'REL9', from: 'C1', to: 'C2' }];
    expect(matchLinks([line('C1', 'C2', 'Book a slot'), line('C1', 'C2', '3 slots a day')], twins)).toEqual(['REL1', 'REL9']);
  });
  it('leaves a line with no dependency between its ends unmatched', () => {
    expect(matchLinks([line('C3', 'C1', ''), line(undefined, 'C1', '1')], rels)).toEqual([null, null]);
  });
});

describe('drawnAs', () => {
  it('is the number on the line when that is not the one of the id', () => {
    expect(drawnAs('2 (?) «sync»', 'REL3')).toBe('2');
    expect(drawnAs('3 (?) s', 'REL3')).toBeNull();
    expect(drawnAs('17', 'REL17')).toBeNull();
    // Words, also words that start with a number, are the capability.
    expect(drawnAs('Book a slot', 'REL3')).toBeNull();
    expect(drawnAs('2 slots a day', 'REL3')).toBeNull();
  });
});

describe('hasModeLetters', () => {
  it('tells a diagram with s and a on its lines from one with words or with no known mode', () => {
    expect(hasModeLetters(['1', '2 (?) s'])).toBe(true);
    expect(hasModeLetters(['35 a'])).toBe(true);
    expect(hasModeLetters(['1', '2 (?)', '3 «sync»', '4 async', 'Serves a'])).toBe(false);
  });
});

describe('foldedInto', () => {
  const components = ['C1', 'C2', 'C3', 'C4'];
  const more = [...rels, { id: 'REL8', from: 'C4', to: 'C1' }, { id: 'REL9', from: 'C4', to: 'C3' }];
  it('groups the dependencies without a line by the component they lead to', () => {
    expect(foldedInto(['REL1', 'REL4'], components, more)).toEqual([{ to: 'C1', ids: ['REL7', 'REL8'] }, { to: 'C3', ids: ['REL3', 'REL9'] }]);
  });
  it('is empty when every dependency has a line', () => {
    expect(foldedInto(rels.map((r) => r.id), components, rels)).toEqual([]);
  });
  it('says nothing about a drawing with a line it could not match', () => {
    expect(foldedInto(['REL1', null], components, rels)).toEqual([]);
  });
});
