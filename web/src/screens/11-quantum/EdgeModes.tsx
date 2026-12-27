import { EDGE_MODES, type EdgeMode, type ProposalEdge } from '../../api/types';
import { cx, Segments, Sheet } from '../../ui';

interface Props {
  edges: ProposalEdge[];
  modes: Record<string, EdgeMode>;
  /** Edge ids the reviewer changed from the round's prefill. */
  changed: Set<string>;
  names: Map<string, string>;
  readOnly: boolean;
  onChange: (id: string, mode: EdgeMode) => void;
}

const COST = 'A SYNC call cut by a boundary costs points and breaks a quantum rule. An UNKNOWN call that is cut costs as much as a SYNC one, so set every mode you know. An ASYNC call costs a little when it is kept inside one quantum.';

/** Step 3: the mode of every dependency between internal components, prefilled from DACN. */
export function EdgeModes({ edges, modes, changed, names, readOnly, onChange }: Props) {
  const name = (id: string) => names.get(id) ?? id;
  return (
    <Sheet strip={['Step 3 · Interaction modes', `${edges.length} edges${changed.size ? ` · ${changed.size} changed` : ''}`]}>
      <p className="m-0 border-b border-line-2 px-3.5 py-2 text-meta text-ink-2">{COST}</p>
      {edges.length === 0 && <p className="m-0 px-3.5 py-3 text-meta text-muted">No dependency between internal components.</p>}
      <ul className="m-0 grid list-none gap-px bg-line-2 p-0">
        {edges.map((e) => {
          const mode = modes[e.id] ?? e.mode;
          return (
            <li key={e.id} className={cx('grid gap-1.5 bg-sheet px-3.5 py-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center', changed.has(e.id) && 'border-l-[3px] border-accent')}>
              <div className="min-w-0 text-meta">
                <div>
                  <code className="font-mono text-tag text-muted">{e.id}</code> <b>{name(e.source)}</b> → <b>{name(e.target)}</b>
                  {e.capability && <span className="text-ink-2"> · {e.capability}</span>}
                  {changed.has(e.id) && <span className="ml-1.5 font-mono text-tag text-accent">changed</span>}
                </div>
                <div className="text-tag text-muted">
                  suggested <b className="font-mono">{e.dacnMode}</b> · basis {e.basis}
                  {e.sourceRequirementIds.length ? ` · ${e.sourceRequirementIds.join(', ')}` : ' · no source requirement'}
                  {e.rationale ? ` · ${e.rationale}` : ''}
                </div>
              </div>
              {readOnly
                ? <span className="font-mono text-meta font-semibold">{mode}</span>
                : <Segments label={`Mode of ${e.id}`} value={mode} options={EDGE_MODES.map((m) => ({ id: m, text: m }))} onPick={(m) => onChange(e.id, m)} />}
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
