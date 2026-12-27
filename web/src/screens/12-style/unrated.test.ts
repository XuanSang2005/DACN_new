import { describe, expect, it } from 'vitest';
import type { Finding } from '../../api/types';
import { splitUnrated } from './unrated';

const unrated = (scope: string, name: string, path = scope === 'system' ? '/system/characteristics' : `/quanta/${scope}/characteristics`): Finding =>
  ({ ruleId: 'STEP12-UNKNOWN-CHARACTERISTIC', severity: 'warning', path: `${path}/${name}`, message: 'x', recordId: scope });
const tie: Finding = { ruleId: 'STEP12-NO-CLEAR-WINNER', severity: 'warning', path: '/bundles/0', message: 'y', recordId: 'B1' };

describe('splitUnrated', () => {
  it('names a quality once with one quantum, although the stage reports it for the quantum and for the system', () => {
    const { qualities, rest } = splitUnrated([unrated('Q1', 'data_integrity'), unrated('Q1', 'privacy'), unrated('system', 'data_integrity'), unrated('system', 'privacy'), tie]);
    expect(qualities).toEqual([{ name: 'data_integrity', scopes: ['Q1', 'system'] }, { name: 'privacy', scopes: ['Q1', 'system'] }]);
    expect(rest).toEqual([tie]);
  });

  it('keeps every quantum the quality is unrated for, and a quality unrated for the system style only', () => {
    const { qualities } = splitUnrated([unrated('Q1', 'privacy'), unrated('Q3', 'privacy'), unrated('system', 'privacy'), unrated('system', 'security')]);
    expect(qualities).toEqual([{ name: 'privacy', scopes: ['Q1', 'Q3', 'system'] }, { name: 'security', scopes: ['system'] }]);
  });

  it('reads the findings of results from before the system scope had its own path', () => {
    expect(splitUnrated([unrated('system', 'security', '/characteristics')]).qualities).toEqual([{ name: 'security', scopes: ['system'] }]);
    expect(splitUnrated([])).toEqual({ qualities: [], rest: [] });
  });
});
