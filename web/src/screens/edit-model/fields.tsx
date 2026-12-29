import type { ReactNode } from 'react';
import type { Basis, Component, RelationshipMode } from '../../api/types';
import { cx, INPUT, Segments, TAG } from '../../ui';
import { settledBasis } from './apply';

// The fields the forms of the editor are made of.

/** Selects and one-line inputs share the height of a button. */
export const FIELD = cx(INPUT, 'h-[38px] py-0');
/** Room for what the server takes; the texts of a model are far shorter. */
export const LONGEST = { name: 160, text: 1000 };

export const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="grid min-w-0 gap-1">
    <span className={TAG}>{label}</span>
    {children}
  </label>
);

interface ChoiceProps<T extends string> { label: string; value: T; options: { id: T; text: string }[]; hint?: string; onPick: (id: T) => void }

/** One out of a few, with a line that says what the chosen one means. */
export const Choice = <T extends string>({ label, value, options, hint, onPick }: ChoiceProps<T>) => (
  <div className="grid justify-items-start gap-1">
    <span className={TAG}>{label.toUpperCase()}</span>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <Segments label={label} value={value} options={options} onPick={onPick} />
      {hint && <span className="text-meta text-ink-2">{hint}</span>}
    </div>
  </div>
);

const MEANS: Record<Basis, string> = { explicit: 'stated in a requirement', inferred: 'derived', unknown: 'needs your confirmation' };

interface LabelFieldProps { value: Basis; sources: string[]; /** A record that is added is not unknown: the person who adds it says so. */ adding: boolean; onPick: (basis: Basis) => void }

/** How a record is grounded. Explicit is offered only with a requirement that can state it. */
export function LabelField({ value, sources, adding, onPick }: LabelFieldProps) {
  const options: Basis[] = [...(sources.length > 0 ? ['explicit' as const] : []), 'inferred', ...(adding ? [] : ['unknown' as const])];
  const shown = settledBasis(value, sources);
  return <Choice label="Label" value={shown} options={options.map((id) => ({ id, text: id }))} onPick={onPick}
    hint={`${MEANS[shown]}${sources.length === 0 ? '; explicit needs a requirement' : ''}`} />;
}

const WAITS: Record<RelationshipMode, string> = { sync: 'the consumer waits for the answer', async: 'the consumer hands the work on and goes on', unknown: 'the input does not show whether the consumer waits' };

export const ModeField = ({ value, onPick }: { value: RelationshipMode; onPick: (mode: RelationshipMode) => void }) => (
  <Choice label="Mode" value={value} options={(['sync', 'async', 'unknown'] as const).map((id) => ({ id, text: id }))} hint={WAITS[value]} onPick={onPick} />
);

/** The id shown for a component: one the draft added has none yet. */
export const shownId = (id: string) => (/^NEW\d+$/.test(id) ? 'new' : id);

interface ComponentSelectProps {
  label: string;
  value: string;
  components: Component[];
  /** Shown while none is chosen. */
  choose?: string;
  /** The first field of its form: it takes the focus when the form opens. */
  first?: boolean;
  onPick: (id: string) => void;
}

export const ComponentSelect = ({ label, value, components, choose, first = false, onPick }: ComponentSelectProps) => (
  <Field label={label}>
    <select autoFocus={first} className={FIELD} value={value} onChange={(e) => onPick(e.target.value)}>
      {choose && <option value="">{choose}</option>}
      {components.map((c) => <option key={c.id} value={c.id}>{shownId(c.id)} · {c.name}</option>)}
    </select>
  </Field>
);
