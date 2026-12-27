import type { GuardResult } from '../../api/types';
import { cx } from '../../ui';
import { axisRows } from './axes';
import { guardVerdict } from './selection';

const BORDER = { ok: 'border-accent', warn: 'border-wait', bad: 'border-bad' } as const;
const TEXT = { ok: 'text-ink', warn: 'text-wait', bad: 'text-bad' } as const;

/** One guard result: blocking rules, warnings, the score and what changed against the base option. */
export function GuardCheck({ guard, title }: { guard: GuardResult; title?: string }) {
  const verdict = guardVerdict(guard);
  return (
    <div role="status" className={cx('grid gap-1 border-l-[3px] pl-2.5 text-meta', BORDER[verdict.tone])}>
      <b className={TEXT[verdict.tone]}>
        {title ? `${title}: ` : ''}{verdict.text} · k={guard.k}{guard.score !== undefined ? ` · score ${guard.score}` : ''}
        {guard.baseOption ? ` · from option ${guard.baseOption}${guard.modified ? ' (edited)' : ''}` : ''}
      </b>
      {guard.blocking.map((m) => <span key={m} className="text-bad">✕ {m}</span>)}
      {guard.warnings.map((m) => <span key={m} className="text-wait">⚠ {m}</span>)}
      {guard.vector && (
        <span className="font-mono text-tag text-ink-2">{axisRows(guard.vector).map((r) => `${r.label} ${r.value}`).join(' · ')}</span>
      )}
      {guard.deltaVsBase && guard.deltaVsBase.length > 0 && <span className="text-ink-2">Against option {guard.baseOption}: {guard.deltaVsBase.join('; ')}</span>}
    </div>
  );
}
