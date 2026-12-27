import type { Acceptability, RoundView, ViolationKind } from '../../api/types';
import { Sheet } from '../../ui';
import { ORIGIN, shortId } from './axes';

// The revised Pareto (src/steps/11-quantum/costs.ts `acceptability`): what makes a partition unacceptable,
// what is taxed, and the partitions Studio or the LLM offered that the revised ranking rejects.

export const VIOLATION: Record<ViolationKind, string> = {
  SYNC_CUT: 'SYNC cut',
  AVOIDABLE_MIX: 'Avoidable characteristic mix',
  UNKNOWN_CUT: 'UNKNOWN cut (taxed as SYNC)',
  FORCED_MIX: 'Mix forced by SYNC',
  UNKNOWN_MIX: 'Mix kept by an UNKNOWN dependency (set its mode to split)',
  ASYNC_KEPT: 'ASYNC seam kept inside',
};

export const ACCEPTANCE_NOTE =
  'Unacceptable: a SYNC dependency across quanta, or one quantum holding SYNC clusters with different characteristic sets that '
  + 'no dependency inside it joins. Taxed: an UNKNOWN dependency across quanta (× SYNC weight). Sets joined only by UNKNOWN '
  + 'dependencies may share a quantum: an unknown mode is no basis for a split. Ranking: acceptable first, then fewer '
  + 'SYNC calls cut, then fewer ASYNC calls kept inside, then score + tax, then fewer quanta.';

/** Verdict, taxed score and the violations of one option. */
export function Verdict({ a }: { a?: Acceptability }) {
  if (!a) return <span className="text-tag text-muted">—</span>;
  const shown = a.violations.filter((v) => v.unacceptable || v.tax > 0 || v.kind === 'UNKNOWN_MIX');
  const notes = a.violations.length - shown.length;
  return (
    <div className="grid gap-0.5">
      <span className={a.acceptable ? 'text-tag font-semibold text-ink' : 'text-tag font-semibold text-bad'}>
        {a.acceptable ? 'Acceptable' : 'Unacceptable'}{a.tax ? ` · tax ${a.tax}` : ''}
      </span>
      {shown.map((v, i) => (
        <span key={i} className="text-tag text-ink-2">{VIOLATION[v.kind]}: {v.subject} (Q{v.quanta.join('/Q')})</span>
      ))}
      {notes > 0 && <span className="text-tag text-muted">{notes} note{notes === 1 ? '' : 's'} already in the score</span>}
    </div>
  );
}

/** Partitions the plain cost frontier (at most three) or the LLM (every one) offered that the revised ranking rejects, with the reason. */
export function RejectedOptions({ round, names }: { round: RoundView; names: Map<string, string> }) {
  const options = round.options;
  if (!options || !options.rejected.length) return null;
  return (
    <Sheet strip={['Rejected', `${options.rejected.length} unacceptable`]}>
      <div className="grid gap-2 px-3.5 py-3">
        <p className="m-0 text-meta text-ink-2">
          These partitions sit on the plain cost frontier or were proposed by the LLM, but they break a quantum rule, so every acceptable
          one ranks before them. A count option can still show one, marked unacceptable, when no acceptable partition with its number of
          quanta was found.
        </p>
        {options.rejected.map((o) => (
          <div key={o.id} className="border-l-2 border-bad pl-2">
            <div className="text-meta"><span className="font-mono" title={o.id}>{shortId(o.id)}</span> · {ORIGIN[o.origin]} · score {o.score}</div>
            {o.groups.map((g, i) => (
              <div key={i} className="text-meta"><span className="font-mono text-tag text-muted">Q{i + 1}</span> {g.map((id) => names.get(id) ?? id).join(', ')}</div>
            ))}
            <Verdict a={o.acceptability} />
          </div>
        ))}
      </div>
    </Sheet>
  );
}
