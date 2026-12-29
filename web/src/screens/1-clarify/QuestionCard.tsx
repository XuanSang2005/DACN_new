import { useEffect, useRef } from 'react';
import type { Issue } from '../../api/types';
import { label } from '../../pipeline/format';
import { useRun } from '../../run/context';
import { Button, Req, Sheet, TAG } from '../../ui';
import { AnswerChoice } from './AnswerChoice';
import { neededText } from './question-groups';

interface QuestionCardProps {
  issue: Issue;
  /** Position among the asked questions, 0-based, and how many there are. */
  index: number;
  total: number;
  value: string;
  /** False once the run no longer takes answers: the answer is shown, not edited. */
  editable: boolean;
  /** The option the run goes on with when the Solution Architect gives no answer; null when nothing is assumed. */
  assumed: string | null;
  /** Answers given to a question worded differently that may settle this one. */
  maybe: string[];
  onType: (text: string) => void;
  /** The neighbours, for the two buttons; undefined at either end. */
  prev?: Issue;
  next?: Issue;
  onPick: (id: string) => void;
}

/** One question with why it is asked, the requirement it comes from, and the choice of answers. */
export function QuestionCard({ issue, index, total, value, editable, assumed, maybe, onType, prev, next, onPick }: QuestionCardProps) {
  const sources = issue.requirementIds;
  const title = useRef<HTMLHeadingElement>(null);
  const shown = useRef(issue.id);
  // Another question starts at its own text: "Next" sits under the answers, so the page may be scrolled past it.
  useEffect(() => {
    if (shown.current === issue.id) return;
    shown.current = issue.id;
    title.current?.scrollIntoView({ block: 'nearest' });
  }, [issue.id]);
  return (
    <Sheet strip={[`${issue.id} · ${label(issue.kind)} · ${neededText(issue)}`, `${index + 1} / ${total}`]}>
      <div className="grid gap-3 px-[18px] pb-[18px] pt-4">
        {/* The margin keeps the strip above the title in view when it is scrolled to. */}
        <h2 ref={title} className="m-0 scroll-mt-14 text-head font-semibold tracking-[-0.015em]">{issue.question}</h2>
        <p className="m-0 text-ink-2"><b className="font-semibold text-ink">Why we ask.</b> {issue.summary}</p>
        {sources.slice(0, 2).map((id) => <SourceRequirement key={id} id={id} />)}
        {sources.length > 2 && <OtherSources ids={sources.slice(2)} />}

        <AnswerChoice key={issue.id} issue={issue} value={value} editable={editable} assumed={assumed} onType={onType} />
        {maybe.map((answer) => (
          <p key={answer} className="m-0 border-l-2 border-wait pl-2.5 text-ink-2">
            <b className="font-semibold text-ink">May already be answered.</b> Asked differently about the same requirement, the Solution Architect said: “{answer}”
          </p>
        ))}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button disabled={!prev} onClick={() => prev && onPick(prev.id)}><span aria-hidden>←</span> {prev?.id ?? 'Previous'}</Button>
          <Button variant="ink" disabled={!next} onClick={() => next && onPick(next.id)}>
            {next ? `Next: ${next.id}` : 'No more questions'} <span aria-hidden>→</span>
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

/** The requirement a question comes from, in full: title, text, acceptance criteria. */
function SourceRequirement({ id }: { id: string }) {
  const { inputRead, requirement } = useRun();
  const r = requirement(id);
  return (
    <div className="rounded-[2px] border border-line bg-wash px-3.5 pb-3 pt-2.5">
      <div className={TAG}>SOURCE · {id}</div>
      {!r ? <div className="text-ink-2">{inputRead ? 'Not in the input.' : 'Loading the requirement…'}</div> : (
        <>
          {r.title && <div className="font-semibold">{r.title}</div>}
          <div className="text-ink-2">{r.text}</div>
          {r.acceptance_criteria.length > 0 && (
            <ul className="m-0 mt-1 list-disc pl-[18px] text-ink-2">{r.acceptance_criteria.map((c, k) => <li key={k}>{c}</li>)}</ul>
          )}
        </>
      )}
    </div>
  );
}

function OtherSources({ ids }: { ids: string[] }) {
  const { requirement } = useRun();
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-meta text-ink-2">
      Other sources: {ids.map((id) => <Req key={id} id={id} requirement={requirement} />)}
    </div>
  );
}
