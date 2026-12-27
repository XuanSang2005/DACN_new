import type { Component, Coverage, MappingOutput } from '../../api/types';
import { Loading } from '../../layout/Page';
import { NotWritten } from '../../layout/NotWritten';
import { StepPage } from '../../layout/StepPage';
import { MappingTable } from '../../records/MappingTable';
import { NONE } from '../../records/table';
import { coverageDetail, coverageHeadline, coverageOf } from '../../pipeline/coverage';
import { useFile } from '../../run/files';
import { Sheet, StackBar, Tabs } from '../../ui';

const NOT_FULL = ['partial', 'not_covered', 'unknown'];

/** Step 4: where every requirement and acceptance criterion landed in the components of step 3. */
export function MappingScreen() {
  const m = useFile<MappingOutput>('4-mapping/output.json');
  const comps = useFile<{ components: Component[] }>('3-components/output.json');
  if (m === undefined) return <StepPage step="4-mapping" title="Mapping"><Loading /></StepPage>;
  if (m === null) return <NotWritten step="4-mapping" title="Mapping has not run">Step 4 has not written output.</NotWritten>;
  const c = m.coverage;
  const names = new Map((comps?.components ?? []).map((x) => [x.id, x.name]));
  const gaps = m.mappings.filter((x) => NOT_FULL.includes(x.status));
  const view = coverageOf(c, m.mappings);

  return (
    <StepPage step="4-mapping" title={coverageHeadline(view)}
      lead={`Each requirement and acceptance criterion is mapped to a component responsibility. A link is not yet coverage: the LLM judges the status, code counts the numbers. ${coverageDetail(view)}.`}>
      <Sheet className="px-[18px] py-3"><CoverageBar coverage={c} /></Sheet>
      <Tabs tabs={[
        { id: 'gaps', label: 'Not fully covered', count: gaps.length,
          content: gaps.length === 0 ? <p className={NONE}>No target is under-covered.</p> : <MappingTable mappings={gaps} names={names} /> },
        { id: 'all', label: 'All mappings', count: m.mappings.length, content: <MappingTable mappings={m.mappings} names={names} limit={20} /> },
      ]} />
    </StepPage>
  );
}

const CoverageBar = ({ coverage: c }: { coverage: Coverage }) => (
  <StackBar parts={[
    { label: 'by a component', value: c.covered, className: 'bg-ink' },
    { label: 'partial', value: c.partial, className: 'bg-wait' },
    { label: 'not covered', value: c.notCovered, className: 'bg-bad' },
    { label: 'system-wide', value: c.systemWide, className: 'bg-accent' },
    { label: 'unknown', value: c.unknown, className: 'bg-rule' },
  ]} />
);
