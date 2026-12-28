import { describe, expect, it } from 'vitest';
import type { SystemInput } from '../contracts/input.js';
import { type CharacteristicRecordLike, rankCharacteristics, rankingRecords } from './characteristic-ranking.js';

const req = (id: string, text: string, priority: 'must' | 'should' | 'could' | null, criteria: string[] = []) =>
  ({ id, text, priority, acceptance_criteria: criteria });

const input = {
  functional_requirements: [req('FR-1', 'Book an appointment', 'must')],
  non_functional_requirements: [
    req('NFR-1', 'Pages answer within 2 seconds', 'should'),
    req('NFR-2', 'Only staff see patient records', 'must'),
    req('NFR-3', 'The code is easy to change', null),
  ],
  constraints: [req('CON-1', 'Runs on the clinic server', 'must')],
} as unknown as SystemInput;

const record = (id: string, quality: string, sources: string[], components: string[], architectural = true): CharacteristicRecordLike =>
  ({ id, quality, name: id, sourceRequirementIds: sources, componentIds: components, priority: null, architectural });

describe('rankCharacteristics', () => {
  it('ranks by BA priority first, then by structural records, and keeps the evidence', () => {
    const ranked = rankCharacteristics(input, [
      record('CH1', 'performance', ['NFR-1'], ['C1', 'C2']),
      record('CH2', 'performance', ['NFR-1'], ['C3']),
      record('CH3', 'security', ['NFR-2'], ['C2']),
      record('CH4', 'modifiability', ['NFR-3'], ['C1'], false),
    ]);
    expect(ranked.map((r) => [r.quality, r.role])).toEqual([['security', 'driving'], ['performance', 'driving'], ['modifiability', 'implicit']]);
    expect(ranked[0]).toMatchObject({ priority: 'must', iso: 'Security', sources: ['NFR-2'], measurable: [] });
    expect(ranked[1]).toMatchObject({ priority: 'should', architectural: 2, measurable: ['NFR-1'], components: ['C1', 'C2', 'C3'] });
  });

  it('flags characteristics stated only by functional requirements or citing unknown requirements', () => {
    const [row] = rankCharacteristics(input, [record('CH1', 'availability', ['FR-1', 'NFR-9'], ['C1'])]);
    expect(row!.flags.join(' ')).toMatch(/only functional requirements/);
    expect(row!.flags.join(' ')).toMatch(/NFR-9/);
  });

  it('takes the priority from NFR and constraint sources only, never from a functional requirement', () => {
    // FR-1 is a must, NFR-1 a should: the functional requirement is not a source, so it gives availability no priority.
    const ranked = rankCharacteristics(input, [
      record('CH1', 'availability', ['FR-1'], ['C1']),
      record('CH2', 'performance', ['NFR-1'], ['C2']),
    ]);
    expect(ranked.map((r) => [r.quality, r.priority, r.role])).toEqual([['performance', 'should', 'driving'], ['availability', null, 'driving']]);
    expect(ranked[1]).toMatchObject({ sources: [], measurable: [] });
    expect(ranked[1]!.flags.join(' ')).toMatch(/only functional requirements/);

    // A functional requirement cited next to an NFR does not raise the priority above the NFR's own.
    const [mixed] = rankCharacteristics(input, [record('CH1', 'performance', ['FR-1', 'NFR-1'], ['C1'])]);
    expect(mixed).toMatchObject({ priority: 'should', sources: ['NFR-1'] });
  });

  it('ranks a characteristic with no NFR or constraint after one whose source gives no priority', () => {
    const ranked = rankCharacteristics(input, [
      record('CH1', 'availability', ['FR-1'], ['C1', 'C2']),
      record('CH2', 'availability', ['FR-1'], ['C3']),
      record('CH3', 'modifiability', ['NFR-3'], ['C1']),
    ]);
    expect(ranked.map((r) => [r.quality, r.priority])).toEqual([['modifiability', null], ['availability', null]]);
    expect(ranked[0]!.tiedWithNext).toBe(false);
  });

  it('ranks a quality that affects structure on the records that do, and says what else states it', () => {
    // As biking2: a constraint states performance but changes no boundary; the one record that does comes from a functional
    // requirement. The constraint must not make performance a must that drives the structure.
    const ranked = rankCharacteristics(input, [
      record('CH1', 'performance', ['CON-1', 'NFR-1'], ['C1', 'C2'], false),
      record('CH2', 'performance', ['FR-1'], ['C3']),
      record('CH3', 'modifiability', ['NFR-3'], ['C1']),
      record('CH4', 'security', ['NFR-2'], ['C1'], false),
    ]);
    expect(ranked.map((r) => [r.quality, r.priority, r.role])).toEqual([['security', 'must', 'implicit'], ['modifiability', null, 'driving'], ['performance', null, 'driving']]);
    expect(ranked[2]).toMatchObject({ architectural: 1, records: 2, sources: [], measurable: [], components: ['C3'], characteristicIds: ['CH1', 'CH2'] });
    expect(ranked[2]!.flags).toEqual(['Only functional requirements state a need that affects structure; what CON-1, NFR-1 state does not affect it.']);
    // With a structural record from a must the same constraint changes nothing either way.
    const [both] = rankCharacteristics(input, [record('CH1', 'performance', ['CON-1'], ['C1'], false), record('CH2', 'performance', ['NFR-1'], ['C2'])]);
    expect(both).toMatchObject({ priority: 'should', role: 'driving', sources: ['NFR-1'], measurable: ['NFR-1'], components: ['C2'], flags: [] });
  });

  it('marks ties and puts structural kinds after the first five beyond the short list', () => {
    const qualities = ['performance', 'security', 'availability', 'scalability', 'modifiability', 'interoperability'];
    const ranked = rankCharacteristics(input, qualities.map((q, i) => record(`CH${i}`, q, ['CON-1'], ['C1'])));
    expect(ranked.map((r) => r.role)).toEqual(['driving', 'driving', 'driving', 'secondary', 'secondary', 'beyond']);
    expect(ranked.slice(0, -1).every((r) => r.tiedWithNext)).toBe(true);
  });

  it('reads step 6 output defensively', () => {
    expect(rankingRecords({ characteristics: [{ id: 'CH1', quality: 3, componentIds: ['C1', 4], architectural: 'yes' }] })).toEqual([
      { id: 'CH1', quality: 'unknown', name: 'CH1', sourceRequirementIds: [], componentIds: ['C1'], priority: null, architectural: false },
    ]);
  });
});
