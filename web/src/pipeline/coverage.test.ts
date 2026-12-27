import { describe, expect, it } from 'vitest';
import type { Coverage, Mapping } from '../api/types';
import { coverageDetail, coverageHeadline, coverageOf, coverageShort } from './coverage';

const cov = (over: Partial<Coverage>): Coverage => ({
  targets: 0, mapped: 0, unmapped: 0, covered: 0, partial: 0, notCovered: 0, systemWide: 0, unknown: 0, criterionTargets: 0, criterionCovered: 0, ...over,
});
const mapping = (requirementId: string, criterionIndex: number | null, status: string, componentIds: string[] = []): Mapping => ({
  id: `${requirementId}-${criterionIndex}`, target: { requirementId, criterionIndex }, status,
  primaryResponsibilityIds: [], supportingResponsibilityIds: [], componentIds, uncovered: null,
});

describe('coverage', () => {
  it('mama-crm: every target mapped, one not covered, so the headline says so', () => {
    const v = coverageOf(cov({ targets: 51, mapped: 51, covered: 26, notCovered: 1, systemWide: 24 }));
    expect(coverageHeadline(v)).toBe('50/51 covered · 1 not covered');
    expect(coverageShort(v)).toBe('50/51 covered · 1 gap');
    expect(coverageDetail(v)).toBe('26 by a component · 24 system-wide');
  });

  it('counts a target as linked only when its mapping names a component', () => {
    const mappings = [mapping('R1', null, 'covered', ['C1']), mapping('R2', null, 'system_wide'), mapping('R3', null, 'system_wide', ['C2'])];
    const v = coverageOf(cov({ targets: 3, mapped: 3, covered: 1, systemWide: 2 }), mappings);
    expect(v.linked).toBe(2);
    expect(coverageDetail(v)).toBe('1 by a component · 2 system-wide · 2/3 name a component');
  });

  it('counts partial, unknown and unmapped targets as not covered', () => {
    const v = coverageOf(cov({ targets: 40, mapped: 37, unmapped: 3, covered: 11, partial: 1, systemWide: 22, unknown: 3 }));
    expect(v).toMatchObject({ covered: 33, partial: 1, notCovered: 6, linked: null });
    expect(coverageHeadline(v)).toBe('33/40 covered · 1 partial · 6 not covered');
  });

  it('clinic: acceptance criteria handled system-wide count as covered, like the requirements', () => {
    const mappings = [
      mapping('R1', null, 'covered'), mapping('R1', 0, 'covered'), mapping('R1', 1, 'covered'),
      mapping('R3', null, 'system_wide'), mapping('R3', 0, 'system_wide'), mapping('R3', 1, 'partial'),
    ];
    const c = cov({ targets: 6, mapped: 6, covered: 3, systemWide: 2, partial: 1, criterionTargets: 4, criterionCovered: 2 });
    const v = coverageOf(c, mappings);
    expect(v.criteria).toEqual({ targets: 4, covered: 3 });
    expect(coverageHeadline(v)).toBe('5/6 covered · 1 partial');
    expect(coverageDetail(v)).toContain('acceptance criteria 3/4 covered');
    // Without the mappings, step 4's own count (covered only) is all there is.
    expect(coverageOf(c).criteria).toEqual({ targets: 4, covered: 2 });
  });

  it('a fully covered mapping has no gap', () => {
    const v = coverageOf(cov({ targets: 15, mapped: 15, covered: 9, systemWide: 6 }));
    expect(coverageHeadline(v)).toBe('15/15 covered');
    expect(coverageShort(v)).toBe('15/15 covered');
    expect(v.criteria).toBeNull();
  });
});
