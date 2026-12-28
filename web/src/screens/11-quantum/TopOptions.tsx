import type { RoundView } from '../../api/types';
import { ScrollX } from '../../layout/ScrollX';
import { cx, Sheet } from '../../ui';
import { ACCEPTANCE_NOTE, Verdict } from './Acceptability';
import { AXES, ORIGIN, SCORE_NOTE, shortId } from './axes';

/** The top candidate partitions of the round (revised Pareto: acceptable frontier first, by score + tax), the leader first. */
export function TopOptions({ round, names }: { round: RoundView; names: Map<string, string> }) {
  const options = round.options;
  if (!options) return null;
  const leader = options.leader?.id;
  const tied = options.tiedWithLeader;
  const acceptance = options.acceptance;
  // Only the partitions the search kept were ranked: the counts and the leader are not proven over every partition.
  const pool = acceptance?.scope === 'FOUND_POOL';
  // The count is out of every feasible partition only when the search counted them (not a bounded search, not a kept pool).
  const exact = !pool && round.analysis?.feasibleCount != null;
  const counted = acceptance ? ` · ${acceptance.acceptable} of ${acceptance.candidates} ${exact ? 'acceptable' : 'examined are acceptable'}` : '';
  return (
    <Sheet strip={['Candidates', <>{options.top.length} shown{counted}{leader && <> · <span title={`Partition ${leader}`}>{pool ? 'best found' : 'leader'} ★</span></>}</>]}>
      <div className="grid gap-2 px-3.5 py-3">
        {pool && (
          <p role="status" className="m-0 border-l-2 border-wait pl-2 text-meta text-ink-2">
            Not proven: this ranking covers only the {acceptance.candidates} partitions the search kept for their plain costs, which do not
            count the tax. An acceptable partition with a lower score + tax may exist outside them, so the leader is the best found.
          </p>
        )}
        {tied > 1 && (
          <p role="status" className="m-0 border-l-2 border-wait pl-2 text-meta text-ink-2">
            {tied} candidates tie with the leader on every axis and the tax, so the leader is only the tie-break: fewer quanta, then the
            partition id, which means nothing. Apply characteristics or set ASYNC edges in a new round so the search can tell them apart.
          </p>
        )}
        {options.top.length === 0 && <p className="m-0 text-meta text-muted">No candidate: no partition satisfies the hard rules.</p>}
        {options.top.length > 0 && (
          <ScrollX>
            <table className="w-full border-collapse text-meta">
              <thead>
                <tr className="border-b border-line text-left align-bottom font-mono text-tag uppercase tracking-[0.07em] text-muted [&>th]:py-1 [&>th]:pr-2 [&>th]:font-normal">
                  <th>#</th><th>Option</th><th>Origin</th><th>Quanta</th>
                  <th>Verdict</th><th className="text-right">Score</th>
                  {AXES.map((axis) => <th key={axis.key} title={`${axis.label}: ${axis.hint}`} className="whitespace-nowrap text-right">{axis.short}</th>)}
                </tr>
              </thead>
              <tbody>
                {options.top.map((o) => (
                  <tr key={o.id} className={cx('border-b border-line align-top', o.id === leader && 'bg-accent-soft')}>
                    <td className="py-1 pr-2 font-mono">{o.rank}</td>
                    <td className="pr-2 font-mono" title={o.id}>{shortId(o.id)}{o.id === leader ? ' ★' : ''}{o.pareto ? '' : <span className="block text-tag text-muted">off frontier</span>}</td>
                    <td className="pr-2">{ORIGIN[o.origin]}</td>
                    <td className="pr-2">
                      {o.groups.map((g, i) => (
                        <div key={i}><span className="font-mono text-tag text-muted">Q{i + 1}</span> {g.map((id) => names.get(id) ?? id).join(', ')}</div>
                      ))}
                      {o.rationale && <div className="line-clamp-3 text-tag text-ink-2" title={o.rationale}>LLM: {o.rationale}</div>}
                    </td>
                    <td className="pr-2"><Verdict a={o.acceptability} /></td>
                    <td className="pr-2 text-right font-mono font-semibold">{o.score}</td>
                    {AXES.map((axis) => <td key={axis.key} className={cx('pr-2 text-right font-mono', !o.vector[axis.key] && 'text-muted')}>{o.vector[axis.key]}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollX>
        )}
        {acceptance?.acceptable === 0 && (
          <p role="status" className="m-0 border-l-2 border-bad pl-2 text-meta text-ink-2">
            {pool ? 'No partition examined is acceptable' : 'No partition is acceptable'}: every one cuts a SYNC dependency or mixes
            characteristic sets. Change a SYNC edge to ASYNC or a keep-apart rule in a new round.
          </p>
        )}
        <p className="m-0 text-tag text-muted">★ leader (ranking SYNC first); an LLM partition beyond the first rows keeps its rank. {SCORE_NOTE} {ACCEPTANCE_NOTE}</p>
      </div>
    </Sheet>
  );
}
