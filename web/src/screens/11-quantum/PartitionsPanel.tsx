import type { RoundView } from '../../api/types';
import { fmtTime } from '../../pipeline/format';
import { Button, FindingList, Sheet } from '../../ui';
import { Verdict } from './Acceptability';
import { ActionNote } from './ActionNote';
import { groupLines } from './axes';
import type { QuantumActions } from './useQuantum';

interface Props { round: RoundView; current: boolean; names: Map<string, string>; q: QuantumActions }

/** One LLM call per round proposing partitions; the kept ones join the solver's candidates. */
export function PartitionsPanel({ round, current, names, q }: Props) {
  const done = round.partitions;
  const infeasible = round.analysis?.search.status === 'INFEASIBLE';
  const llm = round.options?.llm ?? [];
  // Every kept LLM partition is a row of the candidates (acceptable) or of the rejected ones (unacceptable).
  const top = new Map((round.options?.top ?? []).map((o) => [o.id, o]));
  const rejected = new Map((round.options?.rejected ?? []).map((o) => [o.id, o]));
  return (
    <Sheet strip={['LLM partitions', done ? `${done.summary.llmValid} of ${done.summary.llmProposed} kept · ${fmtTime(done.at) ?? ''}` : 'not asked']}>
      <div className="grid gap-2 px-3.5 py-3 text-meta">
        {!done && current && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={q.locked || infeasible} onClick={() => void q.partitions()}>Ask the LLM for partitions</Button>
            <span className="text-muted">{infeasible ? 'Not possible: no partition satisfies the hard rules.' : 'Once per round. The search already gave its candidates; this adds the LLM’s.'}</span>
          </div>
        )}
        {!done && !current && <p className="m-0 text-muted">The LLM was not asked for partitions in this round.</p>}
        <ActionNote q={q} action="partitions" slow="10–40 s" />
        {done && (
          <p className="m-0 text-ink-2">
            {done.summary.llmAgreesWithLeader ? 'The LLM proposed the leader the search found. ' : ''}
            {done.summary.agreements.length ? `The search found these too: ${done.summary.agreements.join(', ')}. ` : ''}
            {done.summary.llmOnly.length ? `Found by the LLM only: ${done.summary.llmOnly.join(', ')}.` : ''}
            {done.summary.llmValid === 0 ? 'No proposal of the LLM was kept.' : ''}
          </p>
        )}
        {done && llm.length > 0 && (
          <ul className="m-0 grid list-none gap-2 p-0">
            {llm.map((o) => {
              const offered = top.get(o.id);
              const shown = offered ?? rejected.get(o.id);
              return (
                <li key={o.id} className="grid gap-0.5 border-l-2 border-accent pl-2">
                  <span>
                    <b>{o.title ?? o.llmIds.join(', ')}</b>
                    <span className="font-mono text-tag text-muted"> {o.llmIds.join(', ')}{o.origin === 'BOTH' ? ` = search ${o.id}` : ''}</span>
                    {offered && <span className="text-ink-2"> · rank {offered.rank} · score {offered.score}</span>}
                    {!offered && shown && <span className="text-bad"> · unacceptable · score {shown.score}</span>}
                    {!shown && <span className="text-muted"> · not listed among the candidates of this round</span>}
                  </span>
                  {shown && groupLines(shown.groups, names).map((line) => <span key={line} className="text-ink-2">{line}</span>)}
                  {!offered && shown && <Verdict a={shown.acceptability} />}
                  {o.rationale && <span>{o.rationale}</span>}
                  {o.tradeoff && <span className="text-ink-2">Trade-off: {o.tradeoff}</span>}
                </li>
              );
            })}
          </ul>
        )}
        {done && done.findings.length > 0 && (
          <details>
            <summary className="cursor-pointer text-ink-2">Dropped or corrected ({done.findings.length})</summary>
            <FindingList findings={done.findings} />
          </details>
        )}
      </div>
    </Sheet>
  );
}
