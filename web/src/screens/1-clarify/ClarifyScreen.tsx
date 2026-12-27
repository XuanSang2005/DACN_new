import { useState } from 'react';
import { BottomBar, Scroll } from '../../layout/Page';
import { useRun } from '../../run/context';
import { Button, cx, Empty, PageHead, Sheet } from '../../ui';
import { ClarifyFailed } from './ClarifyFailed';
import { QuestionCard } from './QuestionCard';
import { QuestionList, Recorded } from './QuestionList';
import { useAnswers, type Answers } from './useAnswers';
import { fmtRun, plural } from '../../pipeline/format';
import { pendingOf } from '../../pipeline/status';

// Step 1: the questions the LLM asks the Solution Architect. The list is on the left, one question at a time on
// the right with three proposed answers and "Other", and the bar at the bottom sends the answers
// and starts steps 2-9. A question left unanswered goes on with its recommended option, marked
// as an assumption.

export function ClarifyScreen() {
  const { detail, drafts } = useRun();
  const answers = useAnswers();
  const { asked, recorded, editable } = answers;
  /** This run was started again after a rejection: what had to change. */
  const carried = editable ? drafts.carried : undefined;
  const [picked, setPicked] = useState<string | null>(null);
  const index = Math.max(0, asked.findIndex((i) => i.id === picked));
  const current = asked[index];
  const row = detail.summary?.rows.find((r) => r.step === '1-clarify');
  // A failed step 1 asked nothing: it is not "no questions".
  const failed = row?.ok === false;
  const ran = row?.ok === true;
  const pending = pendingOf(detail, '1-clarify');

  const head = (
    <PageHead tag="Step 1 · Clarify · report 4.2"
      title={failed ? 'Clarification did not run' : asked.length ? `${plural(asked.length, 'question')} for the Solution Architect` : ran ? 'No questions for the Solution Architect' : pending === 'running' ? 'Step 1 is running' : 'Clarify has not run'}
      lead={failed
        ? 'Step 1 stopped before it could ask anything. The LLM normally asks where business facts are missing and proposes three answers to each question.'
        : editable
        ? 'The LLM asks where business facts are missing and proposes three answers to each question. The pipeline waits here until you send.'
        : 'The LLM asks where business facts are missing and proposes three answers to each question. A question the Solution Architect has not answered stays an open question of the model, even when the pipeline went on with an assumed answer.'} />
  );

  if (failed) return <Scroll>{head}<ClarifyFailed /></Scroll>;

  if (!current) {
    return (
      <>
        <Scroll>
          {head}
          <Empty>{pending === 'running' ? 'The questions show here as soon as the step is written.' : pending === 'ahead' ? 'The input is checked first.' : 'No questions to answer.'}</Empty>
          {recorded.length > 0 && <Sheet><Recorded issues={recorded} /></Sheet>}
        </Scroll>
        {editable && <BottomBar><SendButton answers={answers} text="Run steps 2–9" /></BottomBar>}
      </>
    );
  }

  return (
    <>
      <Scroll className="grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-start lg:gap-x-6">
        <div className="grid min-w-0 gap-3">
          {head}
          {carried && (
            <p className="m-0 border-l-2 border-accent pl-2.5 text-ink-2">
              Started again after the model of {fmtRun(carried.run)} was rejected{carried.change ? <>: <b className="font-semibold text-ink">{carried.change}</b></> : '.'}
              {' '}{carried.answers.length > 0 ? 'Its answers are filled in. ' : ''}The same answers give the same model, so change or add one.
            </p>
          )}
          <QuestionList asked={asked} recorded={recorded} currentId={current.id} isAnswered={answers.isAnswered} assumedFor={answers.assumedFor} onPick={setPicked} />
        </div>
        <QuestionCard issue={current} index={index} total={asked.length} value={answers.valueOf(current)} editable={editable} assumed={answers.assumedFor(current)}
          onType={(text) => answers.type(current, text)} prev={asked[index - 1]} next={asked[index + 1]} onPick={setPicked} />
      </Scroll>
      <AnswerBar answers={answers} />
    </>
  );
}

/** Under the questions: how many are answered, and the button that sends them. */
function AnswerBar({ answers }: { answers: Answers }) {
  const { asked, editable, isAnswered, assumedFor, error } = answers;
  const count = asked.filter(isAnswered).length;
  const assumed = asked.filter((i) => assumedFor(i) !== null).length;
  const rest = editable
    ? assumed > 0 ? `${plural(assumed, 'unanswered question')} will take the recommended option as an assumed answer, not confirmed by the Solution Architect.` : 'Send any time; questions left blank become open questions.'
    : assumed > 0 ? `${plural(assumed, 'question')} took the recommended option as an assumed answer. To answer more, start a new run.` : 'This run is past the answering step; to answer more, start a new run.';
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
      {editable && <SendButton answers={answers} text="Send and run steps 2–9" />}
    </BottomBar>
  );
}

function SendButton({ answers, text }: { answers: Answers; text: string }) {
  const { detail } = useRun();
  return (
    <Button variant="accent" size="lg" disabled={answers.sending || detail.job !== null} onClick={answers.submit} className="ml-auto">
      {answers.sending ? 'Sending…' : text} <span aria-hidden>→</span>
    </Button>
  );
}
