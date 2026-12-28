import type { Connector } from '../../api/types';
import { HEAD, NONE, ROW } from '../../records/table';
import { ScrollX } from '../../layout/ScrollX';
import { cx, Sheet } from '../../ui';
import { KIND, SAGA_RATINGS } from './labels';

const COLS = 'grid-cols-[62px_96px_88px_minmax(190px,1.4fr)_minmax(150px,1fr)_minmax(150px,1fr)]';
const UNKNOWN = 'text-wait';

function Triple({ c }: { c: Connector }) {
  const part = (v: string) => <span className={v === 'unknown' ? UNKNOWN : undefined}>{v}</span>;
  return <>{part(c.communication)} · {part(c.consistency)} · {part(c.coordination)}</>;
}

function Saga({ name }: { name: string | null }) {
  if (!name) return <span className="text-muted">no saga cell while a dimension is unknown</span>;
  const r = SAGA_RATINGS[name];
  return (
    <span>
      <b>{name}</b>
      {r && <span className="text-ink-2" title="Ratings from a secondary source; verify against Hard Parts ch. 12"> · coupling {r[0]}, complexity {r[1]}, scalability {r[2]}*</span>}
    </span>
  );
}

/** The connectors between quanta: kind, the three dynamic-coupling dimensions, the saga cell, what they carry and where it comes from. */
export function ConnectorTable({ connectors }: { connectors: Connector[] }) {
  return (
    <Sheet strip={['Connectors', `${connectors.length}`]}>
      {connectors.length === 0 ? <p className={NONE}>No connector: no relationship or store crosses two quanta.</p> : (
        <ScrollX>
          <div role="table" aria-label="Connectors between quanta" className="min-w-[838px]">
            <div role="row" className={cx(HEAD, COLS)}>
              <span role="columnheader">ID</span>
              <span role="columnheader">FROM → TO</span>
              <span role="columnheader">KIND</span>
              <span role="columnheader" title="communication · consistency · coordination">COMM · CONS · COORD</span>
              <span role="columnheader">CARRIES</span>
              <span role="columnheader">SOURCES</span>
            </div>
            {connectors.map((c) => (
              <div key={c.id} className="border-b border-line-2">
                <div role="row" className={cx(ROW, COLS, 'border-b-0')}>
                  <span role="cell" className="whitespace-nowrap font-mono text-tag font-semibold">
                    {c.id}{c.evidence === 'unknown' && <span className={UNKNOWN} title="Every dependency it carries is unknown: it needs Solution Architect confirmation"> (?)</span>}
                  </span>
                  <span role="cell" className="font-mono text-tag">{c.fromQuantum} → {c.toQuantum}</span>
                  <span role="cell" className={cx('font-semibold', c.kind === 'unknown' && UNKNOWN)}>{KIND[c.kind]}</span>
                  <span role="cell" className="font-mono text-tag"><Triple c={c} /></span>
                  <span role="cell" className="font-mono text-tag">{[...c.relationshipIds, ...c.storeIds].join(', ') || '–'}</span>
                  <span role="cell" className={cx('font-mono text-tag', !c.sourceRequirementIds.length && UNKNOWN)}>{c.sourceRequirementIds.join(', ') || 'none'}</span>
                </div>
                <div className="grid gap-0.5 px-[18px] pb-2 text-meta">
                  <span>Saga: <Saga name={c.saga} /></span>
                  <span className="text-ink-2">{c.basis}</span>
                </div>
              </div>
            ))}
          </div>
        </ScrollX>
      )}
      {connectors.some((c) => c.saga) && <p className="m-0 px-[18px] py-2 text-tag text-muted">* Saga ratings from a secondary source (DEV Community summary of Hard Parts ch. 12); verify against the book.</p>}
    </Sheet>
  );
}
