import { useState } from 'react';
import type { Relationship } from '../api/types';
import { useRun } from '../run/context';
import { BasisLegend, BasisMark, cx, Reqs, Segments, useMore } from '../ui';
import { lineNumber } from './diagram/edges';
import { filterDependencies, type BasisFilter } from './filter';
import { FILTER_FROM, TableFilter } from './TableFilter';
import { NONE, TD, TH } from './table';

export const MODE_TITLE: Record<string, string> = {
  sync: 'sync: the consumer waits for the answer',
  async: 'async: the consumer hands the work on and goes on',
  unknown: 'unknown: the input does not show whether the consumer waits',
};
const BASES: BasisFilter[] = ['all', 'explicit', 'inferred', 'unknown'];

interface DependencyTableProps {
  relationships: Relationship[];
  /** Component names by id. */
  names: Map<string, string>;
  /** Rows before the rest folds behind a switch. */
  limit?: number;
}

/** Dependencies between components: who needs whom, for what, whether it waits, and where that comes from. */
export function DependencyTable({ relationships, names, limit = 12 }: DependencyTableProps) {
  const { requirement } = useRun();
  const [query, setQuery] = useState('');
  const [basis, setBasis] = useState<BasisFilter>('all');
  const rows = filterDependencies(relationships, names, query, basis);
  const { shown, more } = useMore(rows, limit);
  if (relationships.length === 0) return <p className={NONE}>No dependencies yet.</p>;
  const count = (b: BasisFilter) => (b === 'all' ? relationships.length : relationships.filter((r) => r.basis === b).length);

  return (
    <div>
      {relationships.length >= FILTER_FROM && (
        <TableFilter label="dependencies" query={query} onQuery={setQuery} shown={rows.length} total={relationships.length}>
          <Segments label="Basis" value={basis} onPick={setBasis} options={BASES.map((b) => ({ id: b, text: `${b} ${count(b)}` }))} />
        </TableFilter>
      )}
      <div className="border-b border-line px-[18px] py-1.5"><BasisLegend /></div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] table-fixed border-collapse">
          <caption className="sr-only">Dependencies between components</caption>
          <colgroup>
            <col className="w-[72px]" />
            <col className="w-[30%]" />
            <col />
            <col className="w-[76px]" />
            <col className="w-[228px]" />
          </colgroup>
          <thead>
            <tr className="border-b border-ink">
              <th scope="col" className={TH}>ID</th>
              <th scope="col" className={TH}>CONSUMER → PROVIDER</th>
              <th scope="col" className={TH}>CAPABILITY</th>
              <th scope="col" className={TH}>MODE</th>
              <th scope="col" className={TH}>SOURCE</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className="border-b border-line-2">
                <td className={cx(TD, 'whitespace-nowrap font-mono text-tag font-medium')}>
                  <span className="inline-flex items-center gap-1.5"><BasisMark basis={r.basis} />{lineNumber(r.id)}</span>
                </td>
                <td className={cx(TD, 'font-semibold')}>
                  {names.get(r.from) ?? r.from} <span aria-hidden className="text-accent">→</span> {names.get(r.to) ?? r.to}
                </td>
                <td className={cx(TD, 'text-ink-2')}>{r.capability}</td>
                <td title={MODE_TITLE[r.mode ?? 'unknown']} className={cx(TD, 'font-mono text-tag', (r.mode ?? 'unknown') === 'unknown' ? 'text-muted' : 'font-medium text-ink')}>
                  {r.mode ?? 'unknown'}
                </td>
                <td className={TD}><Reqs ids={r.sourceRequirementIds} max={3} requirement={requirement} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length === 0 && <p className={NONE}>No dependency matches the filter.</p>}
      {more}
    </div>
  );
}
