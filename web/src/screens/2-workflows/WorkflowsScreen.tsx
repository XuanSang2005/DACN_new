import type { Rule, WorkflowAnalysis } from '../../api/types';
import { Loading } from '../../layout/Page';
import { NotWritten } from '../../layout/NotWritten';
import { StepPage } from '../../layout/StepPage';
import { ROW } from '../../records/table';
import { useFile } from '../../run/files';
import { cx, Tabs } from '../../ui';
import { DataList } from './DataList';
import { OperationTable } from './OperationTable';
import { WorkflowRows } from './WorkflowRows';
import { plural } from '../../pipeline/format';

const ID_ROW = cx(ROW, 'grid-cols-[56px_minmax(0,1fr)_auto]');

/** Step 2: the workflows read out of the requirements, with their operations, rules and data. */
export function WorkflowsScreen() {
  const a = useFile<WorkflowAnalysis>('2-workflows/output.json');
  if (a === undefined) return <StepPage step="2-workflows" title="Workflows"><Loading /></StepPage>;
  if (a === null) return <NotWritten step="2-workflows" title="Workflows have not run">Step 2 has not written output.</NotWritten>;
  const dataNames = new Map(a.data.map((d) => [d.id, d.name]));

  return (
    <StepPage step="2-workflows" title={`${plural(a.operations.length, 'operation')} in ${plural(a.workflows.length, 'workflow')}`}
      lead={`Each workflow lists steps, conditions and exceptions as text, with source requirements. The operations read and write ${plural(a.data.length, 'data record')} and follow ${plural(a.rules.length, 'business rule')}.`}>
      <Tabs tabs={[
        { id: 'workflows', label: 'Workflows', count: a.workflows.length, content: <WorkflowRows workflows={a.workflows} /> },
        { id: 'operations', label: 'Operations', count: a.operations.length, content: <OperationTable operations={a.operations} dataNames={dataNames} /> },
        { id: 'rules', label: 'Business rules', count: a.rules.length, content: <RuleList rules={a.rules} /> },
        { id: 'data', label: 'Data', count: a.data.length, content: <DataList data={a.data} /> },
      ]} />
    </StepPage>
  );
}

const RuleList = ({ rules }: { rules: Rule[] }) => (
  <ul className="m-0 list-none p-0">
    {rules.map((r) => (
      <li key={r.id} className={ID_ROW}>
        <span className="font-mono text-tag font-medium">{r.id}</span>
        <span>{r.text}</span>
        <span className="font-mono text-tag text-muted">{r.operationIds.join(' ')}</span>
      </li>
    ))}
  </ul>
);
