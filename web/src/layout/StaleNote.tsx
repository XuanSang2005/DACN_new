import type { ReactNode } from 'react';

/** The band of a stage (4.6, 4.7, 4.8) whose result no longer fits what it was computed from: why, and what to do. `rule` is the finding's id, when it has one. */
export const StaleNote = ({ rule, children }: { rule?: string; children: ReactNode }) => (
  <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[3px] border-[1.5px] border-bad bg-sheet px-3.5 py-2.5 text-meta">
    <span className="min-w-0 flex-[1_1_320px]"><b className="text-bad">STALE{rule ? ` · ${rule}` : ''}</b> {children}</span>
  </div>
);
