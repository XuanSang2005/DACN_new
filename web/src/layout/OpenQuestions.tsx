import type { OpenQuestion } from '../api/types';
import { useRun } from '../run/context';
import { cx, Sheet, useFade } from '../ui';

// The Solution Architect questions that are still unanswered and so may change the model: those of step 1, and those
// steps 6 and 7 raised on the way, which are not in Clarify. A question the pipeline went on with by assuming its
// recommended option shows that assumption. Focusing a component in the diagram narrows the list to the questions that touch it.

interface OpenQuestionsProps {
  /** Component names by id. */
  names: Map<string, string>;
  /** The component focused in the diagram, if any. */
  focus: string | null;
  onFocus: (id: string | null) => void;
  /** Sizes the sheet in its column. */
  className?: string;
}

/** Fades the last lines out while more of the list is below, so a cut line reads as "scroll for more". */
const FADE = '[mask-image:linear-gradient(to_bottom,black_calc(100%-40px),transparent)]';
const LINK = 'border-0 bg-transparent p-0 font-semibold underline underline-offset-2';

export function OpenQuestions({ names, focus, onFocus, className }: OpenQuestionsProps) {
  const { detail, go } = useRun();
  // Runs made before run-case wrote openQuestions have none to show; that is not the same as zero.
  const recorded = detail.model?.openQuestions !== undefined;
  const open = detail.model?.openQuestions ?? [];
  const shown = focus ? open.filter((q) => q.componentIds.includes(focus)) : open;
  const assumedCount = open.filter((q) => q.assumedAnswer).length;
  const fade = useFade<HTMLUListElement>(shown.length);
  const nothing = !recorded ? 'This run predates open questions in model.json, so which questions are still open is unknown. See the questions in Clarify.'
    : open.length === 0 ? 'No questions left; the diagram needs nothing more from the Solution Architect.'
    : 'No questions touch this component.';

  return (
    <Sheet className={cx('flex flex-col', className ?? 'min-h-0 xl:flex-shrink')}>
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-2.5 gap-y-1 border-b border-line px-3.5 pb-2 pt-2.5">
        <h2 className="m-0 text-lead font-semibold">
          {recorded ? <><span className={open.length ? 'text-wait' : ''}>{open.length}</span> open question{open.length === 1 ? '' : 's'} for the Solution Architect</> : 'Open questions for the Solution Architect'}
          {assumedCount > 0 && <span className="ml-2 font-mono text-tag font-normal text-wait">{assumedCount} assumed</span>}
        </h2>
        <button type="button" onClick={() => go('1-clarify')} className={`${LINK} text-meta`}>See in Clarify</button>
      </div>
      {focus && (
        <div className="flex items-center justify-between gap-2 border-b border-line bg-accent-soft px-3.5 py-1.5 text-meta">
          <span>Filtered by <b className="font-semibold">{focus} {names.get(focus)}</b>: {shown.length} shown</span>
          <button type="button" onClick={() => onFocus(null)} className={`${LINK} text-accent`}>clear filter</button>
        </div>
      )}
      {shown.length === 0 ? <p className="m-0 px-3.5 py-3 text-ink-2">{nothing}</p> : (
        // Scrolls on its own, so it takes keyboard focus (arrow keys scroll it) and has a name.
        <ul ref={fade.ref} onScroll={fade.update} tabIndex={0} aria-label={focus ? `Open questions touching ${focus}` : 'Open questions'}
          className={cx('m-0 max-h-[340px] min-h-0 list-none overflow-auto p-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent xl:max-h-none', fade.more && FADE)}>
          {shown.map((q) => <QuestionItem key={q.id} question={q} />)}
        </ul>
      )}
    </Sheet>
  );
}

function QuestionItem({ question: q }: { question: OpenQuestion }) {
  const from = q.requirementIds.join(' ') || 'no source';
  const touches = q.componentIds.length ? ` → ${q.componentIds.join(' · ')}` : '';
  return (
    <li className="grid grid-cols-[40px_minmax(0,1fr)] gap-2.5 border-b border-line-2 px-3.5 py-2">
      <span className="h-[22px] self-start rounded-[2px] border-[1.5px] border-wait text-center font-mono text-meta font-semibold leading-[19px] text-wait">{q.id}</span>
      <span className="min-w-0">
        <span className="clamp-2" title={q.question}>{q.question}</span>
        {q.assumedAnswer && <span className="mt-0.5 block text-meta text-wait" title={q.assumedAnswer}>Assumed: {q.assumedAnswer}</span>}
        <span className="mt-px block font-mono text-tag text-muted">{from}{touches}</span>
      </span>
    </li>
  );
}
