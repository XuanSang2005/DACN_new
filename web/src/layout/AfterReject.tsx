import type { ViewId } from '../pipeline/views';
import { EditModel, WaitingDraft } from './ChangeModel';
import { ReviseFromComment } from './ReviseFromComment';
import { StartAgain } from './StartAgain';

/** The ways on after a rejection: another revision from what the reviewer said, or by hand. When an answer to step 1 was wrong rather than the model, a new run. */
export const AfterReject = ({ editor }: { editor: ViewId }) => (
  <div className="grid gap-2 border-t border-line-2 pt-2.5">
    <ReviseFromComment />
    <EditModel editor={editor} />
    <WaitingDraft />
    <div className="grid justify-items-start gap-1.5 border-t border-line-2 pt-2.5">
      <p className="m-0 text-meta text-ink-2">Was an answer to step 1 wrong, not the model? A new run opens with this run’s answers filled in, for you to change.</p>
      <StartAgain size="sm" variant="quiet">Start a new run with these answers</StartAgain>
    </div>
  </div>
);
