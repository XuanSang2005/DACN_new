import { plural } from '../../pipeline/format';
import type { Check } from './useCandidate';

// Why a run cannot start now, in the words that stand beside the button; null when it can.

interface Candidate {
  /** An input was chosen or given. */
  chosen: boolean;
  /** The last input given was not JSON. */
  invalid: boolean;
  /** Step 0's verdict; null while it is being checked. */
  check: Check | null;
  /** The input could not be loaded or checked. */
  failed: boolean;
  /** Why the name of a new case cannot be used. */
  nameError: string | null;
  /** Another run is in progress. */
  busy: string | null;
}

export function blockedBy({ chosen, invalid, check, failed, nameError, busy }: Candidate): string | null {
  if (invalid) return 'The input is not valid JSON.';
  if (!chosen) return 'Choose an input to run.';
  if (failed) return 'The input could not be checked.';
  if (!check) return 'Checking the input…';
  if (!check.ok) return `Fix ${plural(check.findings.filter((f) => f.severity === 'blocking').length, 'finding')} to run.`;
  if (nameError) return 'Give the case another name.';
  return busy;
}
