import type { ReactNode } from 'react';
import { nextStep, pendingOf } from '../pipeline/status';
import { stepMeta, type StepKey } from '../pipeline/steps';
import { useRun } from '../run/context';
import { Empty } from '../ui';
import { StepPage } from './StepPage';

interface NotWrittenProps {
  step: StepKey;
  /** For steps 5-7: the revision on screen. */
  rev?: number;
  right?: ReactNode;
  /** What the screen says of a run that ended without this step. */
  title: string;
  lead?: ReactNode;
  children: ReactNode;
}

/** A step's screen while it has no output: the running job is on it, has yet to come to it, or the run ended without it. */
export function NotWritten({ step, rev, right, title, lead, children }: NotWrittenProps) {
  const { detail } = useRun();
  const pending = pendingOf(detail, step);
  const page = { step, right, rawPath: null, ...(rev === undefined ? {} : { rev }) };
  if (pending === null) return <StepPage {...page} title={title} lead={lead}><Empty>{children}</Empty></StepPage>;
  const now = stepMeta(nextStep(detail)!)!;
  const which = `Step ${stepMeta(step)!.n}`;
  const on = rev === undefined ? '' : ` on revision ${rev}`;
  return pending === 'running'
    ? <StepPage {...page} title={`${which} is running${on}`}><Empty>The result shows here as soon as the step is written.</Empty></StepPage>
    : <StepPage {...page} title={`${which} has not started${on}`}><Empty>The pipeline is on step {now.n} · {now.short}.</Empty></StepPage>;
}
