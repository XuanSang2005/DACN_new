import { describe, expect, it } from 'vitest';
import type { DeploymentStatus } from '../../api/types';
import { isStale } from './stale';

const status = (over: { stale?: boolean; upstream?: boolean; computed?: boolean }) => ({
  stale: over.stale ?? false, computedAt: over.computed === false ? null : 't', integration: { stale: over.upstream ?? false } as DeploymentStatus['integration'],
});

describe('isStale', () => {
  it('is out of date when its own input or stage 4.7 changed after it was computed', () => {
    expect(isStale(status({}))).toBe(false);
    expect(isStale(status({ stale: true }))).toBe(true);
    expect(isStale(status({ upstream: true }))).toBe(true);
  });

  it('is not out of date before anything was computed', () => {
    expect(isStale(status({ upstream: true, computed: false }))).toBe(false);
  });
});
