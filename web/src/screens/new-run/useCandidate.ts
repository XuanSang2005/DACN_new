import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, problemOf } from '../../api/client';
import type { Finding, SystemInput } from '../../api/types';
import { asInput } from '../../records/input';
import { useSavedDraft } from '../../run/saved-draft';
import { slug } from './case-name';
import { readGiven } from './given';

// The input a new run would take: where it comes from, what it contains, and what step 0 says. What the user gave
// (a dropped file, pasted text) and the name for it are kept as a draft (run/saved-draft.ts), so a reload does not lose them.

/** A case already under cases/, or an input the user just gave (a dropped file, pasted JSON). */
export type Source = { kind: 'case'; name: string } | { kind: 'given'; raw: unknown; origin: string };
export interface Check { ok: boolean; findings: Finding[] }
/** An input the user gave that is not JSON: where it came from and the parser's message. */
export interface Invalid { origin: string; message: string }

export interface Candidate {
  source: Source | null;
  /** The last input given was not JSON: nothing can start until another is given or picked. */
  invalid: Invalid | null;
  /** Takes a case of the list. */
  pick: (caseName: string) => void;
  /** Takes the text of an input; `origin` says where from (a file name, "Pasted JSON"). */
  give: (text: string, origin: string) => void;
  /** Drops what was given, and the text in the paste box, and goes back to the case of the address. */
  discard: () => void;
  /** The text in the paste box; null while it is closed. */
  paste: string | null;
  setPaste: (text: string | null) => void;
  /** The name a given input will be saved under. */
  name: string;
  setName: (name: string) => void;
  /** The input read for the preview; null while loading or when it is not an object. */
  input: SystemInput | null;
  /** Step 0's verdict; null while it is being checked. */
  check: Check | null;
  setCheck: (check: Check) => void;
  /** The input could not be loaded or checked. */
  error: string | null;
}

interface Draft {
  given: { text: string; origin: string } | null;
  paste: string | null;
  name: string;
}
const NOTHING: Draft = { given: null, paste: null, name: '' };

/** `caseName` is the case in the address: the source until the user picks another or gives an input of their own. */
export function useCandidate(caseName: string | null): Candidate {
  const [{ given, paste, name }, setDraft] = useSavedDraft<Draft>('new-run', '1', () => NOTHING);
  const [picked, setPicked] = useState<string | null>(null);
  const [raw, setRaw] = useState<unknown>(null);
  /** Kept with the source it is about, so the verdict on one input is never read as the verdict on the next. */
  const [checked, setChecked] = useState<{ source: Source; verdict: Check } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setPicked(null), [caseName]);

  const read = useMemo(() => (given ? readGiven(given.text, given.origin) : null), [given]);
  const fromList = picked ?? caseName;
  const source = useMemo<Source | null>(
    () => (given && read?.ok ? { kind: 'given', raw: read.value, origin: given.origin } : fromList ? { kind: 'case', name: fromList } : null),
    [given, read, fromList],
  );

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
      .catch((cause: unknown) => live && setError(problemOf(cause)));
    return () => {
      live = false;
    };
  }, [source]);

  const change = useCallback((next: Partial<Draft>) => setDraft((d) => ({ ...d, ...next })), [setDraft]);
  const check = checked !== null && checked.source === source ? checked.verdict : null;
  // The pasted text stays in the box until step 0 takes it, so what the findings name can be fixed in place.
  const passed = source?.kind === 'given' && check?.ok === true;
  useEffect(() => {
    if (passed) change({ paste: null });
  }, [passed, change]);

  return {
    source,
    invalid: read && !read.ok ? read.invalid : null,
    pick: (next) => {
      change({ given: null });
      setPicked(next);
    },
    give: (text, origin) => {
      const next = readGiven(text, origin);
      change({ given: { text, origin }, ...(next.ok ? { name: slug(asInput(next.value)?.title ?? '') || 'new-case' } : {}) });
    },
    discard: () => {
      change(NOTHING);
      setPicked(null);
    },
    paste,
    setPaste: (text) => change({ paste: text }),
    name,
    setName: (next) => change({ name: next }),
    input: useMemo(() => asInput(raw), [raw]),
    check,
    setCheck: (verdict) => source && setChecked({ source, verdict }),
    error,
  };
}
