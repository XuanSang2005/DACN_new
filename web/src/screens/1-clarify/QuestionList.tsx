import type { Issue } from '../../api/types';
import { plural } from '../../pipeline/format';
import { cx, Sheet } from '../../ui';
import type { QuestionGroup } from './question-groups';

interface QuestionListProps {
  groups: QuestionGroup<Issue>[];
  recorded: Issue[];
  /** Id of the question open on the right. */
  currentId: string;
  isAnswered: (issue: Issue) => boolean;
  /** The option assumed for a question without a Solution Architect answer; null when there is none. */
  assumedFor: (issue: Issue) => string | null;
  onPick: (id: string) => void;
}

type Mark = 'answered' | 'assumed' | 'open';
const MARK_TEXT: Record<Mark, string> = { answered: 'answered by the Solution Architect', assumed: 'recommended option assumed', open: 'unanswered' };

/**
 * Every question of step 1 on one line each, under a heading that says when its answer is needed. The box is filled once the
 * Solution Architect has answered, dashed with a dot while the recommended option would be assumed, and empty when nothing can be.
 */
export function QuestionList({ groups, recorded, currentId, isAnswered, assumedFor, onPick }: QuestionListProps) {
  return (
    <Sheet>
      <div className="max-h-[52vh] overflow-auto">
        {groups.map((g) => (
          <section key={g.title} aria-label={g.title}>
            {/* Stays in view while its questions scroll under it. */}
            <h2 className="sticky top-0 z-10 m-0 flex items-baseline justify-between gap-2.5 border-b border-line bg-wash px-3.5 py-1.5 text-meta font-semibold">
              {g.title}<span className="flex-none font-mono text-tag font-normal text-muted">{plural(g.issues.length, 'question')}</span>
            </h2>
            <ul className="m-0 list-none p-0">
              {g.issues.map((i) => (
                <li key={i.id} className="border-b border-line-2">
                  <QuestionRow issue={i} on={i.id === currentId} mark={isAnswered(i) ? 'answered' : assumedFor(i) ? 'assumed' : 'open'} onPick={() => onPick(i.id)} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <Recorded issues={recorded} />
    </Sheet>
  );
}

function QuestionRow({ issue, on, mark, onPick }: { issue: Issue; on: boolean; mark: Mark; onPick: () => void }) {
  const tone = on ? 'border-accent' : 'border-ink';
  const box = mark === 'answered' ? cx(tone, on ? 'bg-accent' : 'bg-ink') : mark === 'assumed' ? cx(tone, 'border-dashed') : tone;
  const sources = issue.requirementIds;
  return (
    <button type="button" aria-current={on} onClick={onPick}
      className={cx('grid h-[39px] w-full scroll-mt-8 grid-cols-[18px_30px_minmax(0,1fr)_auto] items-center gap-2.5 border-0 px-3.5 text-left', on ? 'bg-accent-soft' : 'bg-sheet hover:bg-wash')}>
      <span role="img" aria-label={MARK_TEXT[mark]} title={MARK_TEXT[mark]} className={cx('grid size-3.5 place-items-center rounded-[2px] border-[1.5px]', box)}>
        {mark === 'assumed' && <span className={cx('size-1 rounded-full', on ? 'bg-accent' : 'bg-ink')} />}
      </span>
      <span className={cx('font-mono text-meta font-semibold', on && 'text-accent')}>{issue.id}</span>
      <span className={cx('truncate', on && 'font-semibold')}>{issue.question}</span>
      {/* One source and a count below xl, so the question keeps the width; two at xl. */}
      <span className="font-mono text-tag text-muted" title={sources.join(' ') || undefined}>
        <span className="xl:hidden">{sources[0] ?? '–'}{sources.length > 1 ? ` +${sources.length - 1}` : ''}</span>
        <span className="hidden xl:inline">{sources.slice(0, 2).join(' ') || '–'}{sources.length > 2 ? ` +${sources.length - 2}` : ''}</span>
      </span>
    </button>
  );
}

/** Design alternatives: noted, never asked. */
export function Recorded({ issues }: { issues: Issue[] }) {
  if (issues.length === 0) return null;
  return (
    <ul className="m-0 grid list-none gap-1 px-3.5 py-2.5">
      {issues.map((i) => (
        <li key={i.id} className="text-meta text-ink-2">
          <b className="font-mono font-semibold text-ink">{i.id}</b> · design alternative, recorded only: {i.summary}
        </li>
      ))}
    </ul>
  );
}
