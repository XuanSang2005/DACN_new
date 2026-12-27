import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import type { Finding, SystemInput } from '../../api/types';
import { asInput } from '../../records/input';

// The input a new run would take: where it comes from, what it contains, and what step 0 says.

/** A case already under cases/, or an input the user just gave (a dropped file, pasted JSON). */
export type Source = { kind: 'case'; name: string } | { kind: 'given'; raw: unknown; origin: string };
export interface Check { ok: boolean; findings: Finding[] }
/** An input the user gave that is not JSON: where it came from and the parser's message. */
export interface Invalid { origin: string; message: string }

export interface Candidate {
  source: Source | null;
  setSource: (source: Source | null) => void;
  /** The input read for the preview; null while loading or when it is not an object. */
  input: SystemInput | null;
  /** Step 0's verdict; null while it is being checked. */
  check: Check | null;
  setCheck: (check: Check) => void;
  error: string | null;
  setError: (error: string | null) => void;
}

/** `caseName` is the case in the address: the source until the user gives an input of their own. */
export function useCandidate(caseName: string | null): Candidate {
  const [source, setSource] = useState<Source | null>(caseName ? { kind: 'case', name: caseName } : null);
  const [raw, setRaw] = useState<unknown>(null);
  /** Kept with the source it is about, so the verdict on one input is never read as the verdict on the next. */
  const [checked, setChecked] = useState<{ source: Source; verdict: Check } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSource((s) => (s?.kind === 'given' ? s : caseName ? { kind: 'case', name: caseName } : null));
  }, [caseName]);

  // The input of the chosen source, then step 0 on it.
  useEffect(() => {
    let live = true;
    setError(null);
    if (!source) {
      setRaw(null);
      return;
    }
    const loaded = source.kind === 'case' ? api.caseInput(source.name) : Promise.resolve(source.raw);
    loaded
      .then(async (value) => {
        if (!live) return;
        setRaw(value);
        const result = await api.checkInput(value);
        if (live) setChecked({ source, verdict: result });
      })
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [source]);

  const input = useMemo(() => asInput(raw), [raw]);
  const check = checked !== null && checked.source === source ? checked.verdict : null;
  const setCheck = (verdict: Check) => source && setChecked({ source, verdict });
  return { source, setSource, input, check, setCheck, error, setError };
}
