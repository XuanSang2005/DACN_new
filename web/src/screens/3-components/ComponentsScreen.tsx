import type { Component } from '../../api/types';
import { Loading } from '../../layout/Page';
import { NotWritten } from '../../layout/NotWritten';
import { StepPage } from '../../layout/StepPage';
import { ComponentsBrowser } from '../../records/ComponentsBrowser';
import { useFile } from '../../run/files';
import { BasisLegend, Sheet } from '../../ui';
import { plural } from '../../pipeline/format';

/** Step 3: the first cut of components, before the 5-7 loop changes them. */
export function ComponentsScreen() {
  const out = useFile<{ components: Component[] }>('3-components/output.json');
  if (out === undefined) return <StepPage step="3-components" title="Components"><Loading /></StepPage>;
  if (out === null) return <NotWritten step="3-components" title="Components have not run">Step 3 has not written output.</NotWritten>;
  const responsibilities = out.components.flatMap((c) => c.responsibilities);
  const count = (basis: string) => responsibilities.filter((r) => r.basis === basis).length;

  return (
    <StepPage step="3-components" title={`${plural(out.components.length, 'component')}, ${plural(responsibilities.length, 'responsibility', 'responsibilities')}`}
      lead={`Operations and responsibilities are grouped into candidate components, each with a boundary rationale. Responsibilities: ${count('explicit')} explicit, ${count('inferred')} inferred, ${count('unknown')} unknown.`}>
      <Sheet>
        <div className="border-b border-line px-[18px] py-2"><BasisLegend /></div>
        <ComponentsBrowser components={out.components} />
      </Sheet>
    </StepPage>
  );
}
