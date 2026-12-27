import type { QuantumStatus } from '../../api/types';
import { fmtTime } from '../../pipeline/format';
import { Button, cx, Sheet } from '../../ui';
import { axisRows, groupLines } from './axes';
import { GuardCheck } from './GuardCheck';
import { rationaleAfter } from './review-form';
import { guardVerdict, sameGroups } from './selection';

/** The confirmed selection of this revision and whether the latest recorded round still matches it. */
export function SelectionStatus({ status, names, onStyle }: { status: QuantumStatus; names: Map<string, string>; onStyle: () => void }) {
  const s = status.selection;
  if (!s) return null;
  const stale = status.recheck?.status === 'STALE' ? status.recheck : null;
  // The selection keeps the check's status; whether it breaks a quantum rule is on the check of its round.
  const check = status.rounds.find((r) => r.round === s.round)?.guard;
  const verdict = check && sameGroups(check.groups, s.groups) ? guardVerdict(check).short : s.guardStatus.replace(/_/g, ' ').toLowerCase();
  return (
    <Sheet strip={['Confirmed selection', stale ? 'stale' : 'current']}>
      <div className={cx('grid gap-1.5 border-l-[3px] px-3.5 py-3 text-meta', stale ? 'border-wait' : 'border-accent')}>
        <b>
          Round {s.round} · {s.option ? `option ${s.option}${s.modified ? ' (edited)' : ''}` : 'edited partition'} · k={s.k} · score {s.score} · check: {verdict}
        </b>
        {groupLines(s.groups, names).map((line) => <span key={line}>{line}</span>)}
        <span className="font-mono text-tag text-ink-2">{axisRows(s.vector).map((r) => `${r.label} ${r.value}`).join(' · ')}</span>
        {s.guardWarnings.map((w) => <span key={w} className="text-wait">⚠ {w}</span>)}
        <span className="text-ink-2"><b className="text-ink">{s.actor}</b>, {fmtTime(s.recordedAt)}: {rationaleAfter(s.actor, s.rationale)}</span>
        {stale ? (
          <>
            <span className="font-semibold text-wait">STALE: a later round changed the problem. Stage 4.6 will not take this selection until you confirm one again.</span>
            <GuardCheck guard={stale.guard} title="Recheck on the latest round" />
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-ink-2">CURRENT: it matches the latest recorded round.</span>
            <Button size="sm" variant="accent" onClick={onStyle}>4.6 Style →</Button>
          </div>
        )}
      </div>
    </Sheet>
  );
}
