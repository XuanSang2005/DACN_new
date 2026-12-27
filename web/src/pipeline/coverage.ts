import type { Coverage, Mapping } from '../api/types';
import { plural } from './format';

// How much of the requirements a mapping covers, written the same way on every screen (step 4, the result's
// stat card, the track). A link is not coverage: a target counts as covered when the mapping judged it
// `covered` (by a component) or `system_wide` (handled by the whole system); partial, not covered, unknown
// and unmapped targets are not covered. Code computed the counts in step 4; nothing is recounted here except
// the acceptance criteria, which step 4 counts as `covered` only.

export interface CoverageView {
  targets: number;
  /** Covered by a component or system-wide. */
  covered: number;
  byComponent: number;
  systemWide: number;
  partial: number;
  /** Not covered, unknown or not mapped at all. */
  notCovered: number;
  /** Mapped to at least one component, whatever the status; null when only the counts are known. */
  linked: number | null;
  /** Acceptance criteria, with the same meaning of covered; null when the input has none. */
  criteria: { targets: number; covered: number } | null;
}

const COVERED = new Set(['covered', 'system_wide']);

export function coverageOf(c: Coverage, mappings?: Mapping[]): CoverageView {
  const covered = c.covered + c.systemWide;
  const criteriaCovered = mappings
    ? mappings.filter((m) => m.target.criterionIndex !== null && COVERED.has(m.status)).length
    : c.criterionCovered;
  return {
    targets: c.targets,
    covered,
    byComponent: c.covered,
    systemWide: c.systemWide,
    partial: c.partial,
    notCovered: Math.max(0, c.targets - covered - c.partial),
    linked: mappings ? mappings.filter((m) => m.componentIds.length > 0).length : null,
    criteria: c.criterionTargets ? { targets: c.criterionTargets, covered: criteriaCovered } : null,
  };
}

/** `50/51 covered · 1 not covered`, `33/34 covered · 1 partial`, `15/15 covered`. */
export function coverageHeadline(v: CoverageView): string {
  const gaps = [v.partial ? `${v.partial} partial` : '', v.notCovered ? `${v.notCovered} not covered` : ''].filter(Boolean);
  return [`${v.covered}/${v.targets} covered`, ...gaps].join(' · ');
}

/** The secondary line: how the covered targets split, the links, and the acceptance criteria. */
export function coverageDetail(v: CoverageView): string {
  const parts = [`${v.byComponent} by a component`, `${v.systemWide} system-wide`];
  if (v.linked !== null) parts.push(`${v.linked}/${v.targets} name a component`);
  if (v.criteria) parts.push(`acceptance criteria ${v.criteria.covered}/${v.criteria.targets} covered`);
  return parts.join(' · ');
}

/** The short line under the mapping station: `50/51 covered`, with what is missing. */
export function coverageShort(v: CoverageView): string {
  const open = v.partial + v.notCovered;
  return open ? `${v.covered}/${v.targets} covered · ${plural(open, 'gap')}` : `${v.covered}/${v.targets} covered`;
}
