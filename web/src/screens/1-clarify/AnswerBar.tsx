import { BottomBar } from '../../layout/Page';
import { StartAgain } from '../../layout/StartAgain';
import { andList, plural } from '../../pipeline/format';
import { useRun } from '../../run/context';
import { Button, cx } from '../../ui';
import type { Answers } from './useAnswers';

/** Under the questions: how many are answered, and the way on: send them, or start a new run with them once the run is past this step. */
export function AnswerBar({ answers }: { answers: Answers }) {
  const { detail } = useRun();
  const { asked, editable, isAnswered, assumedFor, maybeFor, error } = answers;
  const count = asked.filter(isAnswered).length;
  const assumed = asked.filter((i) => assumedFor(i) !== null).length;
  const maybe = asked.filter((i) => maybeFor(i).length > 0).map((i) => i.id);
  const rest = editable
    ? assumed > 0 ? `${plural(assumed, 'unanswered question')} will take the recommended option as an assumed answer, not confirmed by the Solution Architect.` : 'Send any time; questions left blank become open questions.'
    : `${assumed > 0 ? `${plural(assumed, 'question')} took the recommended option as an assumed answer.` : ''}${maybe.length > 0 ? ` An earlier answer, to a question worded differently, may settle ${andList(maybe)}.` : ''}`;
  return (
    <BottomBar>
      <div role="img" aria-label={`Solution Architect answered ${count} of ${asked.length} questions; ${assumed} assumed`} className="flex flex-none flex-wrap gap-[3px]">
        {asked.map((i) => (
          <span key={i.id} className={cx('h-2.5 w-[22px] border-[1.5px]', isAnswered(i) ? 'border-accent bg-accent' : assumedFor(i) ? 'border-dashed border-accent bg-accent-soft' : 'border-rule bg-sheet')} />
        ))}
      </div>
      <span className="min-w-0 flex-[1_1_240px]">
        <b className="font-semibold">Solution Architect answered {count}/{asked.length}.</b>{' '}
        <span className="text-ink-2">{rest}</span>
      </span>
      {error && <span role="alert" className="text-bad">{error}</span>}
      {editable ? <SendButton answers={answers} text="Send and run steps 2–9" />
        : detail.state !== 'running' && (
          <span className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1">
            <StartAgain size="lg">{count > 0 ? 'Start a new run with these answers' : 'Start a new run to answer'}</StartAgain>
          </span>
        )}
    </BottomBar>
  );
}

export function SendButton({ answers, text }: { answers: Answers; text: string }) {
  const { detail } = useRun();
  return (
    <Button variant="accent" size="lg" disabled={answers.sending || detail.job !== null} onClick={answers.submit} className="ml-auto">
      {answers.sending ? 'Sending…' : text} <span aria-hidden>→</span>
    </Button>
  );
}
