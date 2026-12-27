import type { QuantumRequirement } from '../../api/types';
import { Sheet } from '../../ui';

/** Step 2: which components each requirement is mapped to (DACN step 4). Shown, not optimised. */
export function RequirementsList({ requirements, names }: { requirements: QuantumRequirement[]; names: Map<string, string> }) {
  const unmapped = requirements.filter((r) => r.componentIds.length === 0 && !r.systemWide).length;
  return (
    <Sheet strip={['Step 2 · Requirements → components', <>
      <span className="hidden sm:inline">{requirements.length} requirements{unmapped ? ` · ${unmapped} on no internal component` : ''}</span>
      <span className="sm:hidden">{requirements.length} req{unmapped ? ` · ${unmapped} unmapped` : ''}</span>
    </>]}>
      <ul tabIndex={0} aria-label="Requirements and their components" className="m-0 grid max-h-[300px] list-none gap-px overflow-auto bg-line-2 p-0">
        {requirements.map((r) => (
          <li key={r.id} className="grid grid-cols-[104px_minmax(0,1fr)_minmax(0,220px)] gap-2 bg-sheet px-3.5 py-1.5 text-meta">
            <span className="font-mono text-tag"><b>{r.id}</b> <span className="text-muted">{r.kind}</span></span>
            <span className="text-ink-2">{r.text}</span>
            <span className={r.componentIds.length || r.systemWide ? '' : 'text-muted'}>
              {[...(r.systemWide ? ['the whole system'] : []), ...r.componentIds.map((id) => names.get(id) ?? id)].join(', ') || 'no internal component'}
            </span>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
