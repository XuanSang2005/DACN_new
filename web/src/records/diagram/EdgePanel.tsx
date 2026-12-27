import type { Relationship } from '../../api/types';
import { useRun } from '../../run/context';
import { BasisMark, Reqs, TAG } from '../../ui';
import { Panel } from './Panel';

// The record of the dependency picked in the diagram: what it is for, whether the consumer waits,
// where it comes from.

interface EdgePanelProps {
  relationship: Relationship;
  /** The number on its line, when that is not the one of its id. */
  drawnAs: string | null;
  /** Component names by id. */
  names: Map<string, string>;
  onClose: () => void;
}

const MODE: Record<string, string> = {
  sync: 'the consumer waits for the answer',
  async: 'the consumer hands the work on and goes on',
  unknown: 'the input does not show whether the consumer waits',
};

export function EdgePanel({ relationship: r, drawnAs, names, onClose }: EdgePanelProps) {
  const { requirement } = useRun();
  return (
    <Panel label={`Dependency ${r.id}`} tag={`DEPENDENCY ${r.id}${drawnAs ? ` · LINE ${drawnAs}` : ''}`} onClose={onClose}>
      <h3 className="m-0 text-body font-semibold">
        {names.get(r.from) ?? r.from} <span aria-hidden className="text-accent">→</span><span className="sr-only">needs</span> {names.get(r.to) ?? r.to}
      </h3>
      <p className="m-0 text-ink-2">{r.capability}</p>
      <dl className="m-0 grid grid-cols-[64px_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1 text-meta">
        <dt className={TAG}>MODE</dt>
        <dd className="m-0">
          <span className="font-mono font-semibold">{r.mode ?? 'unknown'}</span>
          {MODE[r.mode ?? 'unknown'] && <span className="text-ink-2">: {MODE[r.mode ?? 'unknown']}</span>}
        </dd>
        <dt className={TAG}>BASIS</dt>
        <dd className="m-0 inline-flex items-center gap-1.5"><BasisMark basis={r.basis} />{r.basis}</dd>
        <dt className={TAG}>SOURCE</dt>
        <dd className="m-0"><Reqs ids={r.sourceRequirementIds} max={4} requirement={requirement} /></dd>
      </dl>
      {r.rationale && <p className="m-0 max-h-[120px] overflow-auto border-t border-line-2 pt-1.5 text-meta text-ink-2" tabIndex={0}>{r.rationale}</p>}
    </Panel>
  );
}
