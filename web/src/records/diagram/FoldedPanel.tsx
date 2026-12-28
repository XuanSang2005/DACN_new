import type { Relationship } from '../../api/types';
import { BasisMark } from '../../ui';
import { lineNumber } from './edges';
import { Panel } from './Panel';

// The dependencies on one component that have no line in the drawing, opened from the canvas's
// legend. Each opens its record.

interface FoldedPanelProps {
  /** The component they lead to. */
  to: string;
  dependencies: Relationship[];
  /** Component names by id. */
  names: Map<string, string>;
  onPick: (id: string) => void;
  onClose: () => void;
}

export function FoldedPanel({ to, dependencies, names, onPick, onClose }: FoldedPanelProps) {
  const name = names.get(to) ?? to;
  return (
    <Panel label={`Dependencies on ${name} without a line`} tag={`${dependencies.length} NOT DRAWN`} onClose={onClose}>
      <h3 className="m-0 text-body font-semibold">
        <span aria-hidden className="text-accent">→</span><span className="sr-only">Into</span> {name}
      </h3>
      <ul className="m-0 list-none p-0">
        {dependencies.map((r) => (
          <li key={r.id} className="border-t border-line-2">
            <button type="button" onClick={() => onPick(r.id)} aria-label={`Dependency ${r.id}: ${names.get(r.from) ?? r.from}, ${r.capability}`}
              className="grid w-full grid-cols-[42px_minmax(0,1fr)] items-baseline gap-2 border-0 bg-transparent px-0 py-1.5 text-left hover:bg-wash">
              <span className="inline-flex items-center gap-1.5 font-mono text-tag font-medium"><BasisMark basis={r.basis} />{lineNumber(r.id)}</span>
              <span className="min-w-0">
                <span className="block text-meta font-semibold">{names.get(r.from) ?? r.from}</span>
                <span className="block text-meta text-ink-2">{r.capability}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
