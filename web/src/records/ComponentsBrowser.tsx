import { useState } from 'react';
import type { Component } from '../api/types';
import { useRun } from '../run/context';
import { BasisMark, cx, Reqs, TAG } from '../ui';
import { NONE } from './table';

// Components on the left, the chosen one on the right: its purpose, responsibilities and why its
// boundary is where it is.

interface ComponentsBrowserProps {
  components: Component[];
  /** The chosen component, when the caller keeps the choice (the diagram does); else kept here. */
  picked?: string | null;
  onPick?: (id: string) => void;
  /** Open questions per component id, when the caller has them. */
  counts?: Map<string, number>;
}

export function ComponentsBrowser({ components, picked, onPick, counts }: ComponentsBrowserProps) {
  const [own, setOwn] = useState<string | null>(null);
  const current = components.find((c) => c.id === (picked ?? own)) ?? components[0];
  if (!current) return <p className={NONE}>No components yet.</p>;

  return (
    <div className="grid md:grid-cols-[minmax(0,5fr)_minmax(0,8fr)]">
      <ul className="m-0 list-none border-line p-0 md:border-r">
        {components.map((c) => (
          <li key={c.id} className="border-b border-line-2">
            <ComponentRow component={c} on={c.id === current.id} open={counts?.get(c.id) ?? 0} onPick={() => (onPick ? onPick(c.id) : setOwn(c.id))} />
          </li>
        ))}
      </ul>
      <ComponentDetail component={current} />
    </div>
  );
}

interface ComponentRowProps {
  component: Component;
  on: boolean;
  /** Open questions on it. */
  open?: number;
  /** Shown for its id; the id itself by default. */
  shownId?: string;
  /** What a draft did with it, after its labels. */
  mark?: string | undefined;
  onPick: () => void;
}

/** A component in a list of them: its id, its name, the labels of its responsibilities. */
export function ComponentRow({ component: c, on, open = 0, shownId = c.id, mark, onPick }: ComponentRowProps) {
  return (
    <button type="button" aria-current={on} onClick={onPick}
      className={cx('grid w-full grid-cols-[36px_minmax(0,1fr)_auto] items-start gap-2.5 border-0 px-[18px] py-2 text-left', on ? 'bg-accent-soft' : 'bg-sheet hover:bg-wash')}>
      {/* On the name's line: the id's smaller mono text sits 2 px lower to share its baseline. */}
      <span className={cx('pt-0.5 font-mono text-meta font-semibold', on && 'text-accent')}>{shownId}</span>
      <span className="min-w-0">
        <span className={cx('line-clamp-2', on && 'font-semibold')}>{c.name}</span>
        <span className="flex min-h-4 flex-wrap items-center gap-1">
          {c.responsibilities.map((r) => <BasisMark key={r.id} basis={r.basis} />)}
          {c.kind === 'external_system' && <span className="ml-1 font-mono text-tag text-muted">external</span>}
          {mark && <span className="ml-1 font-mono text-tag text-accent">{mark}</span>}
        </span>
      </span>
      {open > 0 && (
        <span title={`${open} open question${open === 1 ? '' : 's'}`} className="grid size-[22px] place-items-center rounded-full bg-wait font-mono text-tag font-semibold text-white">
          {open}
        </span>
      )}
    </button>
  );
}

function ComponentDetail({ component: c }: { component: Component }) {
  const { requirement } = useRun();
  return (
    <div className="grid content-start gap-2.5 px-[18px] pb-4 pt-3">
      <div>
        <div className={TAG}>{c.id} · {c.kind === 'external_system' ? 'EXTERNAL SYSTEM' : 'COMPONENT'}</div>
        <h2 className="m-0 text-lead font-semibold">{c.name}</h2>
        <p className="m-0 mt-1 text-ink-2">{c.purpose}</p>
      </div>
      <div className={TAG}>{c.responsibilities.length} RESPONSIBILIT{c.responsibilities.length === 1 ? 'Y' : 'IES'}</div>
      <ul className="m-0 -mt-1 grid list-none gap-1.5 p-0">
        {c.responsibilities.map((r) => (
          <li key={r.id} className="grid grid-cols-[14px_minmax(0,1fr)_auto] items-baseline gap-2">
            <span className="translate-y-px"><BasisMark basis={r.basis} /></span>
            <span>{r.text}</span>
            <Reqs ids={r.sourceRequirementIds} max={3} requirement={requirement} />
          </li>
        ))}
      </ul>
      {c.boundaryRationale && (
        <details className="border-t border-line pt-2">
          <summary className="cursor-pointer text-meta font-semibold">Boundary rationale</summary>
          <p className="m-0 mt-1 text-ink-2">{c.boundaryRationale}</p>
        </details>
      )}
    </div>
  );
}
