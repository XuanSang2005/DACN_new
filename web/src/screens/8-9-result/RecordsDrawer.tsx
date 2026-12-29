import type { InteractionsOutput, MappingOutput, Model } from '../../api/types';
import { BottomBar, Loading } from '../../layout/Page';
import { ComponentsBrowser } from '../../records/ComponentsBrowser';
import { DependencyTable } from '../../records/DependencyTable';
import { MappingTable } from '../../records/MappingTable';
import { coverageOf, coverageShort } from '../../pipeline/coverage';
import { ScenarioTable } from '../../records/ScenarioTable';
import { runFindings } from '../../records/findings';
import { useRun } from '../../run/context';
import { Button, Chevron, cx } from '../../ui';
import { DrawerFindings } from './DrawerFindings';
import { RevisionsTab } from './RevisionsTab';

// The records behind the drawn model, opened from the bar under the diagram: one table at a time
// in a drawer that takes room from the diagram instead of covering it.

export type RecordTab = 'components' | 'dependencies' | 'mapping' | 'scenarios' | 'findings' | 'revisions';

interface RecordsDrawerProps {
  model: Model;
  /** Mapping and step 5 output of the drawn revision; undefined while they load. */
  mapping: MappingOutput | null | undefined;
  interactions: InteractionsOutput | null | undefined;
  /** Open questions per component id. */
  counts: Map<string, number>;
  /** The open table; null when the drawer is closed. */
  tab: RecordTab | null;
  onTab: (tab: RecordTab | null) => void;
  focus: string | null;
  onFocus: (id: string | null) => void;
  /** The earlier revision whose drawing is on screen; null for the current one. */
  shown: number | null;
  onShow: (revision: number | null) => void;
}

export function RecordsDrawer({ model, mapping, interactions, counts, tab, onTab, focus, onFocus, shown, onShow }: RecordsDrawerProps) {
  const { detail } = useRun();
  const names = new Map(model.components.map((c) => [c.id, c.name]));
  const findings = runFindings(detail.findings, model.revision);
  const current = findings.filter((f) => f.revision === model.revision).length;
  const tabs: { id: RecordTab; label: string; count: string | number }[] = [
    { id: 'components', label: 'Components', count: model.components.length },
    { id: 'dependencies', label: 'Dependencies', count: model.relationships.length },
    { id: 'mapping', label: 'Mapping', count: mapping ? coverageShort(coverageOf(mapping.coverage, mapping.mappings)) : '…' },
    { id: 'scenarios', label: 'Scenarios', count: interactions ? interactions.scenarios.length : '…' },
    // Those of the drawn revision; the drawer lists earlier ones behind a revision switch.
    { id: 'findings', label: 'Findings', count: current },
    ...(detail.revisions?.length ? [{ id: 'revisions' as const, label: 'Revisions', count: detail.revisions.length }] : []),
  ];

  return (
    <>
      {tab && (
        // Capped so the page above keeps room for its head and a readable piece of the diagram.
        <section aria-label="Model records" tabIndex={0} className="max-h-[min(52vh,calc(100%-340px))] min-h-[140px] flex-none overflow-auto border-t-[1.5px] border-ink bg-sheet">
          {tab === 'components' && <ComponentsBrowser components={model.components} picked={focus} onPick={onFocus} counts={counts} />}
          {tab === 'dependencies' && <DependencyTable relationships={model.relationships} names={names} limit={40} />}
          {tab === 'mapping' && (mapping ? <MappingTable mappings={mapping.mappings} names={names} limit={40} /> : <Loading />)}
          {tab === 'scenarios' && (interactions ? <ScenarioTable scenarios={interactions.scenarios} names={names} limit={30} /> : <Loading />)}
          {tab === 'findings' && <DrawerFindings key={model.revision} findings={findings} revision={model.revision} />}
          {tab === 'revisions' && <RevisionsTab key={model.revision} shown={shown} onShow={onShow} />}
        </section>
      )}
      <BottomBar>
        <span className="font-mono text-tag tracking-[0.08em] text-muted">RECORDS REV {model.revision}</span>
        {tabs.map((t) => (
          <button key={t.id} type="button" aria-pressed={tab === t.id} onClick={() => onTab(tab === t.id ? null : t.id)}
            className={cx('border-0 border-b-2 bg-transparent px-0.5 py-1 font-medium', tab === t.id ? 'border-accent text-accent' : 'border-transparent text-ink hover:border-rule')}>
            {t.label} <span className="font-mono text-meta text-muted">{t.count}</span>
          </button>
        ))}
        <Button size="sm" className="ml-auto" aria-expanded={tab !== null} onClick={() => onTab(tab ? null : 'components')}>
          {tab ? 'Hide records' : 'Show records'}<Chevron up={!tab} />
        </Button>
      </BottomBar>
    </>
  );
}
