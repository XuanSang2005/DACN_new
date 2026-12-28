import { useRef, useState, type DragEvent } from 'react';
import type { CaseBrief } from '../../api/types';
import { Button, cx, INPUT, Sheet, TAG } from '../../ui';
import type { Candidate } from './useCandidate';

// Where the input of a new run comes from: a dropped .json file, pasted JSON, or a case that is
// already under cases/ (the user's own, or a shared example). A given input also needs the name
// it will be saved under.

interface SourcePickerProps {
  cases: CaseBrief[];
  candidate: Candidate;
  /** Why the name of a given input cannot be used; null when it can. */
  nameError: string | null;
}

export function SourcePicker({ cases, candidate, nameError }: SourcePickerProps) {
  const { source, invalid, pick, give, discard, paste, setPaste, name, setName } = candidate;
  return (
    <Sheet className="grid gap-3 p-3.5">
      <DropZone onFile={async (f) => give(await f.text(), f.name)} pasting={paste !== null} onTogglePaste={() => setPaste(paste === null ? '' : null)} />
      {paste !== null && (
        <div className="grid gap-2">
          <textarea rows={6} aria-label="Structured Solution Architect requirements JSON" placeholder='{ "title": "…", "functional_requirements": [ … ] }'
            value={paste} onChange={(e) => setPaste(e.target.value)} className={cx(INPUT, 'font-mono text-meta')} />
          <div><Button size="sm" variant="ink" disabled={paste.trim() === ''} onClick={() => give(paste, 'Pasted JSON')}>Use this JSON</Button></div>
        </div>
      )}

      {invalid && (
        <div role="alert" className="grid gap-1 rounded-[2px] border-2 border-bad bg-bad-soft px-3 py-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-semibold">New input: {invalid.origin}</span>
            <button type="button" className="text-meta text-accent underline" onClick={discard}>discard</button>
          </div>
          <span className="break-words text-meta text-bad">Not valid JSON: {invalid.message}</span>
        </div>
      )}

      {!invalid && source?.kind === 'given' && (
        <div className="grid gap-1.5 rounded-[2px] border-2 border-accent bg-accent-soft px-3 py-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-semibold">New input: {source.origin}</span>
            <button type="button" className="text-meta text-accent underline" onClick={discard}>discard</button>
          </div>
          <label className="grid gap-1 text-meta text-ink-2">
            Save as case (a–z, 0–9, hyphens)
            <input value={name} onChange={(e) => setName(e.target.value)} aria-invalid={nameError !== null} className={cx(INPUT, 'font-mono', nameError && '!border-bad')} />
          </label>
          {nameError && <span className="text-meta text-bad">{nameError}</span>}
        </div>
      )}

      <div className={TAG}>{source?.kind === 'given' || invalid ? 'OR GO BACK TO AN EXISTING CASE' : 'OR USE AN EXISTING CASE'}</div>
      <div role="radiogroup" aria-label="Existing cases" className="-mt-1 grid max-h-[220px] gap-2 overflow-auto">
        {cases.map((c) => <CaseOption key={c.name} item={c} on={!invalid && source?.kind === 'case' && source.name === c.name} onPick={() => pick(c.name)} />)}
        {cases.length === 0 && <span className="text-ink-2">No cases in cases/ yet.</span>}
      </div>
    </Sheet>
  );
}

function DropZone({ onFile, pasting, onTogglePaste }: { onFile: (file: File) => void; pasting: boolean; onTogglePaste: () => void }) {
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const take = (file: File | undefined) => file && onFile(file);
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    take(e.dataTransfer.files[0]);
  };
  return (
    <div onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}
      className={cx('flex min-h-[72px] flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-[2px] border-[1.5px] border-dashed p-2.5 text-center', over ? 'border-accent bg-accent-soft' : 'border-rule bg-wash')}>
      <span className="text-ink-2">Drop a structured Solution Architect requirements file (.json) here, or</span>
      <input ref={picker} type="file" accept=".json,application/json" className="sr-only" aria-label="Choose a JSON file"
        onChange={(e) => { take(e.target.files?.[0]); e.target.value = ''; }} />
      <Button size="sm" onClick={() => picker.current?.click()}>Choose file</Button>
      <Button size="sm" aria-expanded={pasting} onClick={onTogglePaste}>Paste JSON</Button>
    </div>
  );
}

function CaseOption({ item, on, onPick }: { item: CaseBrief; on: boolean; onPick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onPick}
      className={cx('grid min-h-11 grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-[2px] px-3 py-1.5 text-left', on ? 'border-2 border-accent bg-accent-soft' : 'border border-rule bg-sheet hover:border-ink')}>
      <span aria-hidden className={cx('size-3.5 rounded-full bg-sheet', on ? 'border-4 border-accent' : 'border-[1.5px] border-ink')} />
      <span className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate"><b className="font-semibold">{item.name}</b> · {item.title}</span>
        {item.owned === false && <span className="flex-none rounded-[2px] border border-rule px-1 font-mono text-tag uppercase tracking-[0.06em] text-muted">example</span>}
      </span>
      <span className="font-mono text-meta text-ink-2">{item.requirements} req · {item.runs} run{item.runs === 1 ? '' : 's'}</span>
    </button>
  );
}
