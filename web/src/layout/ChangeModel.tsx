import { useState, type ReactNode } from 'react';
import { plural } from '../pipeline/format';
import type { ViewId } from '../pipeline/views';
import { useRun } from '../run/context';
import { waitingChanges } from '../run/model-draft';
import { Button } from '../ui';
import { ReviseFromComment } from './ReviseFromComment';

interface ChangeModelProps {
  /** The address of the model editor that leads back to this screen (pipeline/views.ts `EDITORS`). */
  editor: ViewId;
  /** The comment is open. */
  saying: boolean;
  onSaying: (saying: boolean) => void;
  /** What else can be done with the comment (reject the revision with it). */
  other?: ReactNode;
}

/** The two ways to another revision of the model: by hand, or in words that the platform carries out. */
export function ChangeModel({ editor, saying, onSaying, other }: ChangeModelProps) {
  /** Opened here and now, not by a comment that failed: then the user goes on typing in it. */
  const [opened, setOpened] = useState(false);
  const say = () => {
    setOpened(true);
    onSaying(!saying);
  };
  return (
    <>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-2">
        <EditModel editor={editor} />
        <Button size="sm" aria-expanded={saying} onClick={say}>Say what must change</Button>
      </div>
      <WaitingDraft />
      {saying && <ReviseFromComment focus={opened} other={other} />}
    </>
  );
}

export function EditModel({ editor }: { editor: ViewId }) {
  const { go } = useRun();
  return <Button size="sm" onClick={() => go(editor)}>Edit the model</Button>;
}

/** Changes made in the editor that are not saved yet, so that they are not forgotten there. */
export function WaitingDraft() {
  const { caseName, run } = useRun();
  const n = waitingChanges(caseName, run);
  return n === 0 ? null : <p className="m-0 text-meta text-wait">{plural(n, 'change waits', 'changes wait')} in the editor, not saved yet.</p>;
}
