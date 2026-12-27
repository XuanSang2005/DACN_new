import { useState } from 'react';
import type { Issue } from '../../api/types';
import { cx, INPUT } from '../../ui';
import { recommendedOf } from './useAnswers';

// The answer to one question: three options proposed with it, or the Solution Architect's own words ("Other").
// Nothing chosen means the pipeline goes on with the recommended option as an assumption.

interface AnswerChoiceProps {
  issue: Issue;
  /** The answer so far: the text of the chosen option, the Solution Architect's own words, or '' for none. */
  value: string;
  /** False once the run no longer takes answers: the outcome is shown, not edited. */
  editable: boolean;
  /** The option the run goes on with when the Solution Architect gives no answer; null when nothing is assumed. */
  assumed: string | null;
  onType: (text: string) => void;
}

const ROW = 'grid w-full grid-cols-[18px_minmax(0,1fr)_auto] items-start gap-2.5 rounded-[2px] px-3 py-2 text-left';
const TAG = 'whitespace-nowrap font-mono text-tag';

export function AnswerChoice({ issue, value, editable, assumed, onType }: AnswerChoiceProps) {
  const options = issue.options ?? [];
  const recommended = recommendedOf(issue);
  const custom = value !== '' && !options.includes(value);
  // "Other" stays open while its text is still empty; what was typed there comes back after a look at the options.
  const [other, setOther] = useState(custom);
  const [own, setOwn] = useState(custom ? value : '');
  if (options.length === 0) return <OpenAnswer value={value} editable={editable} onType={onType} />;
  if (!editable) return <Outcome options={options} assumed={assumed} value={value} custom={custom} />;

  const pick = (option: string) => {
    setOther(false);
    onType(value === option ? '' : option); // a second click takes the choice back
  };
  const pickOther = () => {
    setOther(true);
    if (!custom) onType(own);
  };
  const type = (text: string) => {
    setOwn(text);
    onType(text);
  };
  const nothingChosen = value === '' && !other;

  return (
    <div className="grid gap-1.5">
      <div className="text-meta font-semibold">Solution Architect's answer</div>
      <div role="radiogroup" aria-label="Choose an answer" className="grid gap-1.5">
        {options.map((option) => (
          <Choice key={option} on={!other && value === option} onPick={() => pick(option)} tag={option === recommended ? 'Recommended' : null}>{option}</Choice>
        ))}
        <Choice on={other} onPick={pickOther} tag={null}>Other: own answer</Choice>
      </div>
      {other && (
        <textarea aria-label="Other answer" key={issue.id} rows={2} autoFocus placeholder="Solution Architect's answer" value={custom ? value : ''}
          onChange={(e) => type(e.target.value)} className={cx(INPUT, 'resize-none !border-accent')} />
      )}
      {nothingChosen && (
        <p className="m-0 text-meta text-ink-2">
          {recommended
            ? 'None chosen: the pipeline goes on with the recommended option and records it as an assumed answer, not confirmed by the Solution Architect.'
            : 'None chosen: this becomes an open question, marked on the diagram.'}
        </p>
      )}
    </div>
  );
}

function Choice({ on, onPick, tag, children }: { on: boolean; onPick: () => void; tag: string | null; children: string }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onPick}
      className={cx(ROW, on ? 'border-2 border-accent bg-accent-soft' : 'border border-rule bg-sheet hover:border-ink')}>
      <span aria-hidden className={cx('mt-[3px] size-3.5 rounded-full bg-sheet', on ? 'border-4 border-accent' : 'border-[1.5px] border-ink')} />
      <span className={cx(on && 'font-semibold')}>{children}</span>
      {tag && <span className={cx(TAG, 'text-accent')}>{tag}</span>}
    </button>
  );
}

/** A mark, not a radio button: the outcome is read-only. */
const Tick = ({ className }: { className: string }) => <span aria-hidden className={cx('pt-px text-center font-mono font-semibold leading-snug', className)}>✓</span>;

/** After the answers were sent: which answer the run works with, and whether the Solution Architect gave it. Read-only. */
function Outcome({ options, assumed, value, custom }: { options: string[]; assumed: string | null; value: string; custom: boolean }) {
  return (
    <div className="grid gap-1.5">
      <div className="text-meta font-semibold">Solution Architect's answer <span className="font-normal text-muted">· read-only</span></div>
      <ul className="m-0 grid list-none gap-1.5 p-0">
        {options.map((option) => {
          const chosen = value === option;
          const isAssumed = assumed === option;
          return (
            <li key={option} className={cx(ROW, chosen ? 'border-[1.5px] border-ink bg-sheet' : isAssumed ? 'border-[1.5px] border-dashed border-wait bg-sheet' : 'border border-line-2 bg-wash text-muted')}>
              {chosen ? <Tick className="text-ink" /> : isAssumed ? <Tick className="text-wait" /> : <span aria-hidden />}
              <span className={cx((chosen || isAssumed) && 'font-semibold text-ink')}>{option}</span>
              {chosen && <span className={TAG}>Solution Architect chose</span>}
              {isAssumed && <span className={cx(TAG, 'text-wait')}>assumed · not confirmed</span>}
            </li>
          );
        })}
        {custom && (
          <li className={cx(ROW, 'border-[1.5px] border-ink bg-sheet')}>
            <Tick className="text-ink" />
            <span className="font-semibold">{value}</span>
            <span className={TAG}>Solution Architect's own answer</span>
          </li>
        )}
      </ul>
      {value === '' && !assumed && <p className="m-0 font-mono text-meta text-wait">unanswered · open question</p>}
    </div>
  );
}

/** A question without options (older runs, or step 1 could not propose any): the Solution Architect's own words only. */
function OpenAnswer({ value, editable, onType }: { value: string; editable: boolean; onType: (text: string) => void }) {
  if (editable) {
    return (
      <div className="grid gap-1.5">
        <label htmlFor="answer" className="text-meta font-semibold">Solution Architect's answer</label>
        <textarea id="answer" rows={3} value={value} onChange={(e) => onType(e.target.value)}
          placeholder="Leave blank if unknown: it becomes an open question, marked on the diagram."
          className={cx(INPUT, 'resize-none !border-accent')} />
      </div>
    );
  }
  return (
    <div>
      <div className="text-meta font-semibold">Solution Architect's answer</div>
      {value
        ? <p className="m-0 mt-1 border-[1.5px] border-ink bg-sheet px-3 py-2 font-medium">{value}</p>
        : <p className="m-0 mt-1 font-mono text-meta text-wait">unanswered · open question</p>}
    </div>
  );
}
