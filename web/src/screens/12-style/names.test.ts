import { describe, expect, it } from 'vitest';
import { assumptionText, fmt3, quantumMembers, reasonLabel, sharePct, styleName } from './names';

describe('stage 4.6 names', () => {
  it('writes style ids as readable names', () => {
    expect(styleName('event_driven')).toBe('Event-driven');
    expect(styleName('orchestration_soa')).toBe('Orchestration-driven SOA');
    expect(styleName('modular_monolith')).toBe('Modular monolith');
    expect(styleName('cell_based')).toBe('Cell-based');
    expect(styleName(null)).toBe('–');
  });
  it('keeps scores to 3 decimals and words AGREE only', () => {
    expect(fmt3(0.12345)).toBe('0.123');
    expect(fmt3(1)).toBe('1.000');
    expect(fmt3(null)).toBe('–');
    expect(reasonLabel('AGREE')).toBe('Agree with the card');
    expect(reasonLabel('RC3')).toBe('RC3');
  });
  it('rounds a share down, so one below a limit never reads as the limit', () => {
    expect([0.499, 0.5, 1 / 3, 0.29].map(sharePct)).toEqual(['49 %', '50 %', '33 %', '29 %']);
  });
  it('writes the assumptions of the stage in words, and leaves one it does not know as it is', () => {
    expect(assumptionText('QUANTUM_IS_DEPLOYMENT_UNIT')).toBe('Each quantum is deployed as one unit.');
    expect(assumptionText('DISTRIBUTED_WITH_ONE_QUANTUM: Two teams: one per part.')).toBe('The distributed styles are ranked although there is one quantum. Reason given: Two teams: one per part.');
    expect(assumptionText('SOMETHING_NEW')).toBe('SOMETHING_NEW');
  });
  it('names the components of a quantum from the profile groups', () => {
    const names = new Map([['C1', 'Booking'], ['C2', 'Billing']]);
    expect(quantumMembers('Q2', [['C3'], ['C1', 'C2']], names)).toBe('Booking, Billing');
    expect(quantumMembers('Q1', [['C3']], names)).toBe('C3');
    expect(quantumMembers('Q9', [['C3']], names)).toBe('');
    expect(quantumMembers('X', [['C3']], names)).toBe('');
  });
});
