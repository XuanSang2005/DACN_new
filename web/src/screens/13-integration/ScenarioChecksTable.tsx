import type { ScenarioCheck } from '../../api/types';
import { HEAD, NONE, ROW } from '../../records/table';
import { ScrollX } from '../../layout/ScrollX';
import { cx, Sheet } from '../../ui';

const COLS = 'grid-cols-[56px_minmax(120px,1fr)_minmax(120px,1fr)_80px_130px]';
const STATUS_TONE: Record<string, string | undefined> = { unknown: 'text-wait' };
const STATUS_TITLE: Record<string, string | undefined> = {
  carried: 'Its dependencies between quanta are carried by these connectors', no_dependency: 'Its components lie in several quanta, but it names no dependency between them',
};

/** Each step 5 scenario projected on the quanta: those its components lie in, and the connectors its dependencies cross. */
export function ScenarioChecksTable({ checks }: { checks: ScenarioCheck[] }) {
  const shown = checks.filter((c) => c.status !== 'local');
  return (
    <Sheet strip={['Scenario checks', `${checks.filter((c) => new Set(c.quantaPath).size > 1).length} of ${checks.length} in several quanta`]}>
      {shown.length === 0 ? <p className={NONE}>Every scenario stays inside one quantum.</p> : (
        <ScrollX>
          <div role="table" aria-label="Scenario checks" className="min-w-[560px]">
            <div role="row" className={cx(HEAD, COLS)}>
              <span role="columnheader">SCENARIO</span><span role="columnheader">QUANTA</span><span role="columnheader">CONNECTORS</span>
              <span role="columnheader">SYNC</span><span role="columnheader">STATUS</span>
            </div>
            {shown.map((c) => (
              <div role="row" key={c.scenarioId} className={cx(ROW, COLS)}>
                <span role="cell" className="font-mono text-tag font-semibold">{c.scenarioId}</span>
                <span role="cell" className="font-mono text-tag">{[...new Set(c.quantaPath)].join(', ') || '–'}</span>
                <span role="cell" className="font-mono text-tag">{c.connectorIds.join(', ') || '–'}</span>
                <span role="cell" className="font-mono text-tag">{c.syncCrossings}</span>
                <span role="cell" className={cx('font-semibold', STATUS_TONE[c.status])} title={STATUS_TITLE[c.status]}>{c.status.replace('_', ' ')}</span>
              </div>
            ))}
          </div>
        </ScrollX>
      )}
    </Sheet>
  );
}
