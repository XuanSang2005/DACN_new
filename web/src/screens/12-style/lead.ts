import type { StyleRecommendation } from '../../api/types';

// How sure the 4.6 result is, in words: the engine ranks the bundles by their score B, and a lead of a few
// hundredths, or a ranking where every style rests on low evidence, is not a recommendation to lean on. The
// numbers are the engine's; only the headline changes.

/** Below this gap between the first two bundles, the lead is weak. */
export const WEAK_LEAD = 0.05;
/**
 * Below this gap, there is no winner at all. The stage reports the same as the finding STEP12-NO-CLEAR-WINNER, by
 * NO_WINNER in src/steps/12-style/rank.ts, which the web cannot import: change both together.
 */
export const NO_WINNER = 0.01;
/** The stage's margin for float rounding (EPS in the same file), so both agree on a gap of exactly 0.01. */
const EPS = 1e-9;

export interface LeadVerdict {
  kind: 'clear' | 'weak' | 'none';
  /** `Recommended`, `Weak lead (Δ0.012, low evidence)`, `No clear winner (Δ0.006, low evidence)`. */
  headline: string;
  /** The gap between the first two bundles; null with fewer than two. */
  delta: number | null;
  lowEvidence: boolean;
}

export function leadVerdict(rec: StyleRecommendation): LeadVerdict {
  const [first, second] = rec.bundles;
  const delta = first && second ? first.b - second.b : null;
  const leader = first ? rec.l1.find((r) => r.style === first.l1) : undefined;
  const lowEvidence = !!leader?.flags.includes('LOW_EVIDENCE');
  const kind = delta !== null && delta < NO_WINNER - EPS ? 'none' : (delta !== null && delta < WEAK_LEAD) || lowEvidence ? 'weak' : 'clear';
  const why = [delta !== null ? `Δ${delta.toFixed(3)}` : '', lowEvidence ? 'low evidence' : ''].filter(Boolean).join(', ');
  const headline = kind === 'clear' ? 'Recommended' : `${kind === 'none' ? 'No clear winner' : 'Weak lead'}${why ? ` (${why})` : ''}`;
  return { kind, headline, delta, lowEvidence };
}
