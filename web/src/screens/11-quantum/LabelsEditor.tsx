import { ISO25010, type Iso25010, type ProposalLabel, type QuantumComponent } from '../../api/types';
import { cx, INPUT, Segments, Sheet } from '../../ui';
import type { LabelDraft } from './review-form';

interface Props {
  labels: ProposalLabel[];
  drafts: Record<string, LabelDraft>;
  changed: Set<string>;
  components: QuantumComponent[];
  readOnly: boolean;
  onChange: (id: string, draft: LabelDraft) => void;
}

/**
 * Step 4: each architectural characteristic of DACN step 6 as an ISO/IEC 25010 label on components, applied or deferred. A
 * label suggested beyond the operations of its need (the whole system, a component without operations) says why.
 */
export function LabelsEditor({ labels, drafts, changed, components, readOnly, onChange }: Props) {
  const applied = labels.filter((l) => drafts[l.characteristicId]?.apply).length;
  return (
    <Sheet strip={['Step 4 · Quality characteristics (ISO 25010)', `${applied} of ${labels.length} applied`]}>
      {labels.length === 0 && <p className="m-0 px-3.5 py-3 text-meta text-muted">Step 6 marked no characteristic as architectural.</p>}
      <ul className="m-0 grid list-none gap-px bg-line-2 p-0">
        {labels.map((l) => {
          const d = drafts[l.characteristicId] ?? { iso: l.iso, componentIds: l.componentIds, apply: l.apply };
          const set = (patch: Partial<LabelDraft>) => onChange(l.characteristicId, { ...d, ...patch });
          const toggle = (id: string) => set({ componentIds: d.componentIds.includes(id) ? d.componentIds.filter((c) => c !== id) : [...d.componentIds, id] });
          return (
            <li key={l.characteristicId} className={cx('grid gap-2 border-l-[3px] px-3.5 py-2.5', changed.has(l.characteristicId) ? 'border-accent' : 'border-transparent', d.apply ? 'bg-sheet' : 'bg-wash')}>
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-meta">
                <span>
                  <code className="font-mono text-tag text-muted">{l.characteristicId}</code> <b>{l.name}</b>
                  <span className="text-ink-2"> · step 6 quality {l.quality}</span>
                  {changed.has(l.characteristicId) && <span className="ml-1.5 font-mono text-tag text-accent">changed</span>}
                </span>
                {readOnly
                  ? <span className="font-mono text-tag font-semibold">{d.apply ? 'APPLIED' : 'DEFERRED'}</span>
                  : <Segments label={`Apply ${l.characteristicId}`} value={d.apply ? 'apply' : 'defer'}
                    options={[{ id: 'apply', text: 'Apply' }, { id: 'defer', text: 'Defer' }]} onPick={(v) => set({ apply: v === 'apply' })} />}
              </div>
              {l.note && <p className="m-0 text-tag text-ink-2">{l.note}{!readOnly && ' Take it off where it does not count.'}</p>}
              <div className="grid gap-2 sm:grid-cols-[220px_minmax(0,1fr)] sm:items-center">
                <select aria-label={`ISO 25010 characteristic of ${l.characteristicId}`} className={cx(INPUT, 'py-1 text-meta')} disabled={readOnly}
                  value={d.iso ?? ''} onChange={(e) => set({ iso: (e.target.value || null) as Iso25010 | null })}>
                  <option value="">none</option>
                  {ISO25010.map((iso) => <option key={iso} value={iso}>{iso}</option>)}
                </select>
                <div role="group" aria-label={`Components of ${l.characteristicId}`} className="flex flex-wrap gap-1">
                  {components.map((c) => {
                    const on = d.componentIds.includes(c.id);
                    return (
                      <button key={c.id} type="button" aria-pressed={on} disabled={readOnly} onClick={() => toggle(c.id)}
                        className={cx('border px-1.5 py-0.5 text-tag disabled:cursor-default disabled:opacity-100', on ? 'border-ink bg-ink text-white' : 'border-line bg-sheet text-muted', !readOnly && 'hover:border-ink')}>
                        {c.name}
                      </button>
                    );
                  })}
                </div>
              </div>
              {d.apply && d.iso === null && <p className="m-0 text-tag text-bad">Pick an ISO 25010 characteristic or defer it.</p>}
              {d.apply && d.componentIds.length === 0 && <p className="m-0 text-tag text-wait">Applied on no component: it changes nothing.</p>}
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
