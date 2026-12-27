import type { RestructureOutput } from '../../api/types';
import { Loading } from '../../layout/Page';
import { NotWritten } from '../../layout/NotWritten';
import { StepPage } from '../../layout/StepPage';
import { rowOf, STOP_LABEL } from '../../pipeline/status';
import { NONE, ROW } from '../../records/table';
import { useRun } from '../../run/context';
import { useComponentsAt, useFile } from '../../run/files';
import { cx, Tabs } from '../../ui';
import { LoopNotRun, useLoopRevision, type LoopScreenProps } from '../../layout/loop-revision';
import { ChangeLog } from './ChangeLog';
import { restructureOutcome, type IssueOutcome, type RestructureOutcome } from './outcome';
import { plural } from '../../pipeline/format';

const STEP = '7-restructure';

/** Step 7 on one revision: the patches that turned it into the next one, and the issues they answer. */
export function RestructureScreen({ rev: asked }: LoopScreenProps) {
  const { detail } = useRun();
  const { rev, picker } = useLoopRevision(STEP, asked);
  // Only a pass the summary lists wrote output: the last revision usually has none (the loop stopped there).
  const ran = rev !== undefined && rowOf(detail, STEP, rev) !== undefined;
  const out = useFile<RestructureOutput>(ran ? `${STEP}/rev-${rev}/output.json` : null);
  const before = useComponentsAt(rev ?? 0);
  if (rev === undefined) return <LoopNotRun step={STEP} />;
  if (out === undefined) return <StepPage step={STEP} rev={rev} right={picker} title="Restructure"><Loading /></StepPage>;
  if (out === null) {
    const stopped = detail.model?.stopped ?? detail.summary?.loop?.stopped;
    const why = stopped ? STOP_LABEL[stopped] ?? stopped : 'no issues left';
    return (
      <NotWritten step={STEP} rev={rev} right={picker} title="No restructure on this revision"
        lead={`The loop stopped at revision ${rev}: ${why}. Step 8 draws this revision.`}>
        No patches at rev {rev}.
      </NotWritten>
    );
  }

  const names = new Map([...(before ?? []), ...out.model.components].map((c) => [c.id, c.name]));
  const outcome = restructureOutcome(out);
  const did = [`${outcome.changed} led to a change`, `${outcome.asked} became ${outcome.asked === 1 ? 'a question' : 'questions'} for the Solution Architect`, `${outcome.declined} declined`, ...(outcome.open ? [`${outcome.open} still open`] : [])];
  return (
    <StepPage step={STEP} rev={rev} right={picker} title={outcome.changes ? `${plural(outcome.changes, 'change')}: rev ${rev} → rev ${out.model.revision}` : `No change to revision ${rev}`}
      lead={`Of ${plural(out.issues.length, 'issue')} from steps 4–6: ${did.join(', ')}. The LLM only proposes; code checks references, assigns IDs and writes the change log. The new model has ${plural(out.model.components.length, 'component')} and ${plural(out.model.relationships.length, 'dependency', 'dependencies')}.`}>
      <Tabs tabs={[
        { id: 'changes', label: 'Change log', count: out.changes.length, content: <ChangeLog changes={out.changes} names={names} /> },
        { id: 'issues', label: 'Input issues', count: out.issues.length, content: <IssueList out={out} outcome={outcome} /> },
        { id: 'questions', label: 'Questions for the Solution Architect', count: out.questions?.length ?? 0, content: <QuestionList out={out} /> },
      ]} />
    </StepPage>
  );
}

const TONE: Record<IssueOutcome, string> = { changed: 'text-ink', asked: 'text-wait', declined: 'text-muted', open: 'text-wait' };

/** The issues the pass was given, and what became of each. */
const IssueList = ({ out, outcome }: { out: RestructureOutput; outcome: RestructureOutcome }) => (
  <ul className="m-0 list-none p-0">
    {out.issues.map((i) => {
      const became = outcome.of(i.id);
      return (
        <li key={i.id} className={cx(ROW, 'grid-cols-[56px_96px_minmax(0,1fr)_auto]')}>
          <span className="font-mono text-tag font-medium">{i.id}</span>
          <span className="font-mono text-tag text-muted">{i.source}</span>
          <span>{i.text}</span>
          <span className={cx('font-mono text-tag', TONE[became])}>{became}</span>
        </li>
      );
    })}
  </ul>
);

function QuestionList({ out }: { out: RestructureOutput }) {
  const questions = out.questions ?? [];
  if (questions.length === 0) return <p className={NONE}>This pass asked no further questions.</p>;
  return (
    <ul className="m-0 list-none p-0">
      {questions.map((q) => (
        <li key={q.issueId} className={cx(ROW, 'grid-cols-[56px_minmax(0,1fr)]')}>
          <span className="font-mono text-tag font-medium text-wait">{q.issueId}</span>
          <span>{q.question}</span>
        </li>
      ))}
    </ul>
  );
}
