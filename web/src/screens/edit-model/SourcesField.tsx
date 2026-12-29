import { useState } from 'react';
import { FILTER_FROM } from '../../records/TableFilter';
import { matches } from '../../records/filter';
import { useRun } from '../../run/context';
import { cx, INPUT, TAG } from '../../ui';

/** The requirements a record rests on, ticked in the list of all of them with their text. Those it cites already come first. */
export function SourcesField({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const { input } = useRun();
  const [cited] = useState(value);
  const [query, setQuery] = useState('');
  const all = input ? [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints] : [];
  const shown = [...all.filter((r) => cited.includes(r.id)), ...all.filter((r) => !cited.includes(r.id))].filter((r) => matches(query, [r.id, r.title, r.text]));
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className={cx(TAG, 'mb-1 p-0')}>REQUIREMENTS IT RESTS ON · {value.length}</legend>
      {all.length >= FILTER_FROM && (
        // Enter looks for a requirement and Escape clears the search: neither is for the form around it.
        <input type="search" aria-label="Find a requirement" placeholder="Find a requirement: id or text…" className={cx(INPUT, 'mb-1 h-control py-0 text-meta')}
          value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault();
            if (e.key !== 'Escape') return;
            e.stopPropagation();
            setQuery('');
          }} />
      )}
      <ul className="m-0 max-h-[174px] list-none overflow-y-auto border border-line bg-sheet p-0">
        {shown.map((r) => (
          <li key={r.id} className="border-b border-line-2 last:border-b-0">
            <label title={r.text} className="grid cursor-pointer grid-cols-[14px_88px_minmax(0,1fr)] items-center gap-2 px-2.5 py-1 hover:bg-hover">
              <input type="checkbox" className="accent-accent" checked={value.includes(r.id)}
                onChange={() => onChange(value.includes(r.id) ? value.filter((id) => id !== r.id) : [...value, r.id])} />
              <span className="whitespace-nowrap font-mono text-tag font-medium">{r.id}</span>
              <span className="truncate text-meta text-ink-2">{r.text}</span>
            </label>
          </li>
        ))}
        {shown.length === 0 && <li className="px-2.5 py-1.5 text-meta text-ink-2">No requirement matches.</li>}
      </ul>
    </fieldset>
  );
}
