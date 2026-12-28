import type { Finding } from '../../api/types';

export const UNKNOWN_CHARACTERISTIC = 'STEP12-UNKNOWN-CHARACTERISTIC';

/** A quality no source rates, with the scopes whose styles it cannot tell apart: quantum ids, and `system` for the system style. */
export interface UnratedQuality { name: string; scopes: string[] }

/**
 * The unrated qualities, each once, and the other findings. The stage reports a quality for every quantum that has it
 * and again for the system, so its findings count one quality twice even with a single quantum.
 */
export function splitUnrated(findings: Finding[]): { qualities: UnratedQuality[]; rest: Finding[] } {
  const scopes = new Map<string, string[]>();
  const rest: Finding[] = [];
  for (const f of findings) {
    if (f.ruleId !== UNKNOWN_CHARACTERISTIC) {
      rest.push(f);
      continue;
    }
    const name = f.path.slice(f.path.lastIndexOf('/') + 1);
    scopes.set(name, [...(scopes.get(name) ?? []), f.recordId ?? 'system']);
  }
  return { qualities: [...scopes].map(([name, on]) => ({ name, scopes: on })), rest };
}
