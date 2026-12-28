import type { Concern, InteractionsOutput } from '../../api/types';
import { Loading } from '../../layout/Page';
import { NotWritten } from '../../layout/NotWritten';
import { StepPage } from '../../layout/StepPage';
import { label, plural } from '../../pipeline/format';
import { DependencyTable } from '../../records/DependencyTable';
import { ScenarioTable } from '../../records/ScenarioTable';
import { NONE, ROW } from '../../records/table';
import { useRun } from '../../run/context';
import { useComponentsAt, useFile } from '../../run/files';
import { cx, Ids, Tabs, TAG } from '../../ui';
import { LoopNotRun, useLoopRevision, type LoopScreenProps } from '../../layout/loop-revision';
import { gapOutcomes, type Outcome, type OutcomeState } from './outcome';
import { usePasses } from './usePasses';

const STEP = '5-interactions';

/** Step 5 on one revision: dependencies between components, scenario walkthroughs, concerns, and what became of the gaps. */
export function InteractionsScreen({ rev: asked }: LoopScreenProps) {
  const { model } = useRun().detail;
  const { rev, picker } = useLoopRevision(STEP, asked);
  const out = useFile<InteractionsOutput>(rev === undefined ? null : `${STEP}/rev-${rev}/output.json`);
  const passes = usePasses(rev);
  const comps = useComponentsAt(rev ?? 0);
  if (rev === undefined) return <LoopNotRun step={STEP} />;
  if (out === null) return <NotWritten step={STEP} rev={rev} right={picker} title="Step 5 did not run on this revision">No output.</NotWritten>;
  if (out === undefined || passes === undefined) return <StepPage step={STEP} rev={rev} right={picker} title="Interactions"><Loading /></StepPage>;

  const names = new Map((comps ?? []).map((c) => [c.id, c.name]));
  const count = (status: string) => out.scenarios.filter((x) => x.status === status).length;
  const outcomeOf = gapOutcomes(passes, model?.revision === rev ? model.openIssueIds : []);
  const gaps = [...out.scenarios.filter((s) => s.status !== 'covered'), ...out.concerns];
  const open = gaps.filter((g) => outcomeOf(g.id).state === 'open').length;
  return (
    <StepPage step={STEP} rev={rev} right={picker} title={`${plural(out.relationships.length, 'dependency', 'dependencies')}, ${plural(out.scenarios.length, 'scenario')}`}
      lead={`The consumer depends on the provider; each dependency has a capability and a source. Scenario walkthrough: ${count('covered')} covered, ${count('partial')} partial, ${count('not_covered')} not covered. Responsibility concerns: ${out.concerns.length}.${gaps.length ? ` Still open: ${open} of ${plural(gaps.length, 'gap')}.` : ''}`}>
      <Tabs tabs={[
        { id: 'deps', label: 'Dependencies', count: out.relationships.length, content: <DependencyTable relationships={out.relationships} names={names} /> },
        { id: 'scenarios', label: 'Scenarios', count: out.scenarios.length, content: <ScenarioTable scenarios={out.scenarios} outcomeOf={(id) => ({ text: outcomeOf(id).text, tone: TONE[outcomeOf(id).state] })} /> },
        { id: 'concerns', label: 'Concerns', count: out.concerns.length, content: <ConcernList concerns={out.concerns} names={names} outcomeOf={outcomeOf} /> },
      ]} />
    </StepPage>
  );
}

/** Orange waits on a person or on the next pass, as on the step 7 screen. */
const TONE: Record<OutcomeState, string> = { changed: 'text-ink-2', asked: 'text-wait', declined: 'text-muted', open: 'text-wait' };

function ConcernList({ concerns, names, outcomeOf }: { concerns: Concern[]; names: Map<string, string>; outcomeOf: (id: string) => Outcome }) {
  if (concerns.length === 0) return <p className={NONE}>No concerns.</p>;
  return (
    <ul className="m-0 list-none p-0">
      {concerns.map((c) => {
        const { state, text } = outcomeOf(c.id);
        return (
          <li key={c.id} className={cx(ROW, 'grid-cols-[56px_minmax(0,1fr)_minmax(0,auto)]')}>
            <span className={cx('font-mono text-tag font-medium', TONE[state])}>{c.id}</span>
            <span>
              <span className={cx(TAG, 'mr-2 uppercase')}>{label(c.kind)}</span>{c.description}
              <span className={cx('mt-1 block', TONE[state])}>{text}</span>
            </span>
            <Ids ids={c.componentIds} names={names} />
          </li>
        );
      })}
    </ul>
  );
}
