import type { Bundle } from '../../api/types';
import { TAG } from '../../ui';
import { Flags } from './Flags';
import { fmt3, quantumMembers, styleName } from './names';

interface Props {
  bundles: Bundle[];
  groups: string[][];
  names: Map<string, string>;
}

/** The top bundles: one system style (L1) and the style each quantum gets under it (L2). */
export function BundleList({ bundles, groups, names }: Props) {
  if (bundles.length === 0) return <p className="m-0 px-3.5 py-3 text-ink-2">No bundle was built.</p>;
  return (
    <ol className="m-0 grid list-none gap-px bg-line-2 p-0">
      {bundles.map((b) => (
        <li key={b.id} className="grid gap-1.5 bg-sheet px-3.5 py-2.5">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="font-mono text-tag text-muted">#{b.rank} · {b.id}</span>
            <b className="text-lead">{styleName(b.l1)}</b>
            <span className="font-mono text-tag">
              <span title="B: the system score and the quanta score combined">bundle {fmt3(b.b)}</span>
              {' · '}<span title="U_L1: score of the system style">system {fmt3(b.uL1)}</span>
              {' · '}<span title="Q: mean final score of the quanta">quanta {fmt3(b.q)}</span>
            </span>
            {b.flags.length > 0 && <Flags flags={b.flags} />}
          </div>
          <ul className="m-0 grid list-none gap-1 p-0">
            {b.quanta.map((c) => (
              <li key={c.quantumId} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] items-baseline gap-3 border-l-2 border-line pl-2.5 text-meta">
                <span className="min-w-0">
                  <b className="font-mono">{c.quantumId}</b> <span className="text-ink-2">{quantumMembers(c.quantumId, groups, names)}</span>
                </span>
                {c.best ? (
                  <span className="min-w-0">
                    → <b>{styleName(c.best.style)}</b>
                    {c.forced && <span className="ml-1 font-mono text-tag text-accent">[architect]</span>}
                    <span className="ml-2 font-mono text-tag text-ink-2">
                      fit {fmt3(c.best.fit)} · <span title="C: compatibility with the system style">compat.</span> {fmt3(c.best.c)} · final {fmt3(c.best.final)}
                    </span>
                    {c.flags.length > 0 && <span className="ml-2 wrap-anywhere"><Flags flags={c.flags} /></span>}
                  </span>
                ) : <span className="text-wait">→ no style fits this quantum under this system style</span>}
              </li>
            ))}
          </ul>
        </li>
      ))}
      <li className={`bg-sheet px-3.5 py-1.5 ${TAG}`}>Fit: how the style suits the quantum · compat.: compatibility with the system style · final: fit, lowered when compatibility is low · quanta: mean final · bundle: system and quanta combined</li>
    </ol>
  );
}
