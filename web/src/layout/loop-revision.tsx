import type { ReactNode } from 'react';
import { NotWritten } from './NotWritten';
import { revisionsOf } from '../pipeline/status';
import type { StepKey } from '../pipeline/steps';
import { useRun } from '../run/context';
import { Segments } from '../ui';

// Steps 5 and 6 run once per revision of the model, also on one that a person made; step 7 on those of the pipeline's loop.
// Each has its own screen; this is what the three share: which revision is on screen (kept in the address) and the control
// that changes it.

export type LoopStep = Extract<StepKey, '5-interactions' | '6-characteristics' | '7-restructure'>;

/** Props of a loop step screen: the revision the address asks for, if any. */
export interface LoopScreenProps { rev: number | undefined }

interface LoopRevision {
  /** The revision on screen: the one asked for when the loop ran on it, else the latest. Undefined before the loop ran. */
  rev: number | undefined;
  /** The control for the head of the screen. */
  picker: ReactNode;
}

export function useLoopRevision(step: LoopStep, asked: number | undefined): LoopRevision {
  const { detail, go } = useRun();
  const revs = revisionsOf(detail, '5-interactions');
  const rev = asked !== undefined && revs.includes(asked) ? asked : revs.at(-1);
  if (rev === undefined) return { rev, picker: null };
  // Every revision a person makes adds one: past the width of a phone the row scrolls.
  const picker = revs.length > 1
    ? <div className="no-scrollbar max-w-full overflow-x-auto"><Segments label="Revision" value={rev} options={revs.map((r) => ({ id: r, text: `rev ${r}` }))} onPick={(r) => go(step, r)} /></div>
    : <span className="font-mono text-meta text-ink-2">rev {rev}</span>;
  return { rev, picker };
}

/** A loop step screen before the loop has run on any revision. */
export const LoopNotRun = ({ step }: { step: LoopStep }) => <NotWritten step={step} title="Loop 5–7 has not run">This run has no revisions yet.</NotWritten>;
