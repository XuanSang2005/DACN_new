import type { ReactNode } from 'react';
import { fmtTime } from '../pipeline/format';
import { cx } from '../ui';

// A human decision as every gate shows it (4.4, 4.6, 4.7, 4.8): what was decided on the result on screen, when and
// why. Once there is one, the controls to decide again fold away, so deciding twice is a deliberate step.

interface DecisionStateProps {
  text: string;
  /** Waiting for the user, approved, or rejected. */
  state: 'waiting' | 'approved' | 'rejected';
  /** When it was recorded (ISO), and the reviewer's comment. */
  at?: string;
  comment?: string | null;
}

export function DecisionState({ text, state, at, comment }: DecisionStateProps) {
  return (
    <div>
      <h2 className={cx('m-0 flex items-center gap-2 text-head font-semibold tracking-[-0.01em]', state === 'rejected' && 'text-bad')}>
        {state === 'approved' ? <span aria-hidden>✓</span> : <span aria-hidden className={cx('size-2.5 flex-none rounded-full', state === 'rejected' ? 'bg-bad' : 'bg-wait')} />}
        {text}
      </h2>
      {at && <p className="m-0 mt-0.5 text-meta text-ink-2">{fmtTime(at) ?? at}{comment ? ` · ${comment}` : ''}</p>}
    </div>
  );
}

/** `label`: what else can be changed there, when it is more than the decision (the review of the model). `open`: something in it has to be seen. */
export const ChangeDecision = ({ label = 'Change decision', open = false, children }: { label?: string; open?: boolean; children: ReactNode }) => (
  <details open={open} className="border-t border-line-2 pt-2">
    <summary className="cursor-pointer text-meta font-semibold text-ink-2">{label}</summary>
    <div className="mt-2 grid gap-2.5">{children}</div>
  </details>
);

/** Every decision recorded so far, newest first. */
export const DecisionHistory = ({ count, children }: { count: number; children: ReactNode }) => (
  <details>
    <summary className="cursor-pointer text-meta font-semibold">History ({count})</summary>
    <ol className="m-0 mt-1.5 grid list-none gap-1.5 p-0">{children}</ol>
  </details>
);
