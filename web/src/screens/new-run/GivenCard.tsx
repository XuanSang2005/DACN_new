import { Button, cx, INPUT } from '../../ui';
import { ahead, holds } from './form-draft';
import { isObject } from './json';
import type { Candidate } from './useCandidate';
import type { InputFormState } from './useInputForm';

interface GivenCardProps {
  candidate: Candidate;
  form: InputFormState;
  /** Why the name cannot be used; null when it can. */
  nameError: string | null;
}

/** The input the user gave: where it came from, the way into the form, and the name it is saved under. */
export function GivenCard({ candidate, form, nameError }: GivenCardProps) {
  const { source, invalid, discard, name, setName } = candidate;
  if (invalid) {
    return (
      <div role="alert" className="grid gap-1 rounded-[2px] border-2 border-bad bg-bad-soft px-3 py-2.5">
        <Head origin={invalid.origin} onDiscard={discard} />
        <span className="break-words text-meta text-bad">Not valid JSON: {invalid.message}</span>
      </div>
    );
  }
  if (source?.kind !== 'given') return null;
  const { raw, origin } = source;
  const here = holds(form.draft, source);
  const unsent = ahead(form.draft, source);
  return (
    <div className="grid gap-2 rounded-[2px] border-2 border-accent bg-accent-soft px-3 py-2.5">
      <Head origin={origin} onDiscard={discard} />
      {isObject(raw) && (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <Button size="sm" autoFocus={here} onClick={() => form.openGiven(source)}>{unsent ? 'Go on in the form' : 'Open in the form'}</Button>
          <span className={cx('text-meta', unsent ? 'text-bad' : 'text-ink-2')}>
            {unsent ? 'It has changes that are not in this input yet.' : form.draft && !here ? 'It takes the place of what you typed there.' : 'To change or complete it field by field.'}
          </span>
        </div>
      )}
      <label className="grid gap-1 text-meta text-ink-2">
        Save as case (a–z, 0–9, hyphens)
        <input value={name} onChange={(e) => setName(e.target.value)} aria-invalid={nameError !== null} className={cx(INPUT, 'font-mono', nameError && '!border-bad')} />
      </label>
      {nameError && <span className="text-meta text-bad">{nameError}</span>}
    </div>
  );
}

const Head = ({ origin, onDiscard }: { origin: string; onDiscard: () => void }) => (
  <div className="flex flex-wrap items-baseline justify-between gap-2">
    <span className="font-semibold">New input: {origin}</span>
    <button type="button" className="text-meta text-accent underline" onClick={onDiscard}>discard</button>
  </div>
);
