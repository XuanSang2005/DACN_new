import { useState } from 'react';
import { BottomBar, Scroll } from '../../layout/Page';
import { StartAgain } from '../../layout/StartAgain';
import { failureOf } from '../../layout/failure';
import { useRun, type Drafts } from '../../run/context';
import { Empty, PageHead, Sheet } from '../../ui';
import { AnswerBar, SendButton } from './AnswerBar';
import { ClarifyFailed } from './ClarifyFailed';
import { QuestionCard } from './QuestionCard';
import { QuestionList, Recorded } from './QuestionList';
import { useAnswers } from './useAnswers';
import { fmtRun, plural } from '../../pipeline/format';
import { pendingOf } from '../../pipeline/status';

// Step 1: the questions the LLM asks the Solution Architect. The list is on the left, one question at a time on
// the right with three proposed answers and "Other", and the bar at the bottom sends the answers
// and starts steps 2-9. A question left unanswered goes on with its recommended option, marked
// as an assumption.

export function ClarifyScreen() {
  const { detail, drafts } = useRun();
  const answers = useAnswers();
  const { groups, asked, recorded, editable } = answers;
  /** This run was started from another one: which, and why. */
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
        {editable ? <BottomBar><SendButton answers={answers} text="Run steps 2–9" /></BottomBar>
          : failureOf(detail)?.recovery === 'start-again' && <BottomBar><StartAgain size="lg">Start a new run</StartAgain></BottomBar>}
      </>
    );
  }

  return (
    <>
      <Scroll className="grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-start lg:gap-x-6">
        <div className="grid min-w-0 gap-3">
          {head}
          {carried && <StartedFrom carried={carried} />}
          <QuestionList groups={groups} recorded={recorded} currentId={current.id} isAnswered={answers.isAnswered} assumedFor={answers.assumedFor} onPick={setPicked} />
        </div>
        <QuestionCard issue={current} index={index} total={asked.length} value={answers.valueOf(current)} editable={editable} assumed={answers.assumedFor(current)} maybe={answers.maybeFor(current)}
          onType={(text) => answers.type(current, text)} prev={asked[index - 1]} next={asked[index + 1]} onPick={setPicked} />
      </Scroll>
      <AnswerBar answers={answers} />
    </>
  );
}

/** Why this run was started from another one, and what that means for the answers filled in (run/start-again.ts). */
function StartedFrom({ carried: { run, after, change, answers } }: { carried: NonNullable<Drafts['carried']> }) {
  const from = fmtRun(run);
  return (
    <p className="m-0 border-l-2 border-accent pl-2.5 text-ink-2">
      {after === 'failed' ? `Started again after the run of ${from} stopped before it was done.`
        : after === 'done' ? `Started from the run of ${from}.`
        : <>Started again after the model of {from} was rejected{change ? <>: <b className="font-semibold text-ink">{change}</b></> : '.'}</>}
      {answers.length > 0 && ' Its answers are filled in.'}
      {after !== 'failed' && ' The same answers give the same model, so change or add one.'}
    </p>
  );
}
