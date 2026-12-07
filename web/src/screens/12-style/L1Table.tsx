import type { L1Row, Style } from '../../api/types';
import { HEAD, NONE, ROW } from '../../records/table';
import { ScrollX } from '../../layout/ScrollX';
import { cx } from '../../ui';
import { Flags } from './Flags';
import { fmt3, styleName } from './names';

const COLS = 'grid-cols-[44px_minmax(150px,2fr)_repeat(2,72px)_minmax(110px,1.4fr)]';

/** The system styles (L1) ranked by U_L1 (the weighted characteristic utility), with the evidence N and the engine's flags. */
export function L1Table({ rows, top3 }: { rows: L1Row[]; top3: Style[] }) {
  if (rows.length === 0) return <p className={NONE}>No system style was ranked.</p>;
  return (
    <ScrollX>
      <div role="table" aria-label="System styles (L1) ranked" className="min-w-[540px]">
        <div role="row" className={cx(HEAD, COLS)}>
          <span role="columnheader">RANK</span>
          <span role="columnheader">STYLE</span>
          <span role="columnheader" title="Utility of the system style from the weighted characteristics">SCORE</span>
          <span role="columnheader" title="Evidence behind the score">EVIDENCE</span>
          <span role="columnheader">CAVEATS</span>
        </div>
        {rows.map((r) => (
          <div role="row" key={r.style} className={cx(ROW, COLS, top3.includes(r.style) && 'bg-accent-soft')}>
            <span role="cell" className="font-mono text-tag font-semibold">{r.rank}</span>
            <span role="cell" className="font-semibold">
              {styleName(r.style)}{top3.includes(r.style) && <span className="ml-1.5 font-mono text-tag text-accent">top 3</span>}
            </span>
            <span role="cell" className="font-mono text-tag font-semibold">{fmt3(r.uL1)}</span>
            <span role="cell" className="font-mono text-tag">{fmt3(r.n)}</span>
            <span role="cell"><Flags flags={r.flags} /></span>
          </div>
        ))}
      </div>
    </ScrollX>
  );
}
