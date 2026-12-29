import { describe, expect, it } from 'vitest';
import type { Finding } from '../../api/types';
import { blockedBy } from './blocked';

const finding = (severity: Finding['severity']): Finding => ({ ruleId: 'STEP0-SCHEMA', severity, path: '/actors', message: 'm' });
const ready = { chosen: true, invalid: false, ahead: false, check: { ok: true, findings: [] }, failed: false, nameError: null, busy: null };

describe('blockedBy', () => {
  it('says nothing when the run can start', () => {
    expect(blockedBy(ready)).toBeNull();
    expect(blockedBy({ ...ready, check: { ok: true, findings: [finding('warning')] } })).toBeNull();
  });

  it('says how many findings must be fixed, counting only the blocking ones', () => {
    expect(blockedBy({ ...ready, check: { ok: false, findings: [finding('blocking'), finding('blocking'), finding('info')] } })).toBe('Fix 2 findings to run.');
    expect(blockedBy({ ...ready, check: { ok: false, findings: [finding('blocking')] } })).toBe('Fix 1 finding to run.');
  });

  it('names the first thing in the way', () => {
    expect(blockedBy({ ...ready, chosen: false, check: null })).toBe('Choose an input to run.');
    expect(blockedBy({ ...ready, invalid: true, check: null })).toBe('The input is not valid JSON.');
    // The input would run without what the form has: that comes before what is wrong with the input.
    expect(blockedBy({ ...ready, ahead: true, check: { ok: false, findings: [finding('blocking')] } })).toBe('The form has changes that are not in this input: open it and check them first.');
    expect(blockedBy({ ...ready, check: null })).toBe('Checking the input…');
    expect(blockedBy({ ...ready, check: null, failed: true })).toBe('The input could not be checked.');
    expect(blockedBy({ ...ready, nameError: 'Invalid name.' })).toBe('Give the case another name.');
    expect(blockedBy({ ...ready, busy: 'Another run is in progress.' })).toBe('Another run is in progress.');
  });
});
