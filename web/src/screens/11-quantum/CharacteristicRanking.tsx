import type { QuantumComponent, RankedCharacteristic } from '../../api/types';
import { cx, Sheet } from '../../ui';

const ROLE: Record<RankedCharacteristic['role'], string> = {
  driving: 'Driving', secondary: 'Secondary', beyond: 'Beyond the short list', implicit: 'Implicit',
};

/**
 * Which architecture characteristics drive this system, ranked from the requirements (src/pipeline/characteristic-ranking.ts),
 * so a quantum decision can cite them. Order: BA priority, step 6 records that affect structure, NFR/constraint sources,
 * sources with a number, components. The first three structural kinds drive, the next two are secondary (S19).
 */
export function CharacteristicRanking({ ranking, components, names }: { ranking: RankedCharacteristic[]; components: QuantumComponent[]; names: Map<string, string> }) {
  if (!ranking.length) return null;
  const driving = ranking.filter((r) => r.role === 'driving').length;
  const on = (ids: string[]) => (ids.length && ids.length === components.length ? 'every component' : ids.map((id) => names.get(id) ?? id).join(', ') || 'no component');
  return (
    <Sheet strip={['Characteristics ranked from the requirements', `${ranking.length} kinds · ${driving} driving`]}>
      <p className="m-0 border-b border-line-2 px-3.5 py-2 text-meta text-ink-2">
        Ranked by: (1) the highest priority the Solution Architect gave its sources, the NFRs and constraints that state it (a functional requirement is not a source;
        a kind with no source comes after those that have one), (2) step 6 records that affect boundaries, dependencies or coordination,
        (3) the number of sources, (4) of those, the ones with a number, (5) components it applies to. Only what the Solution Architect wrote counts as evidence.
        When some records of a kind affect structure, (1), (3), (4) and (5) read only those.
      </p>
      <ol className="m-0 grid list-none gap-px bg-line-2 p-0">
        {ranking.map((r) => (
          <li key={r.quality} className={cx('grid gap-1 border-l-[3px] bg-sheet px-3.5 py-2 text-meta', r.role === 'driving' ? 'border-ink' : 'border-transparent')}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span>
                <b className="font-mono">#{r.rank}</b> <b>{r.iso ?? 'No ISO 25010 match'}</b>
                <span className="text-ink-2"> · step 6 {r.quality}{r.tiedWithNext && ' · tied with the next'}</span>
              </span>
              <span className={cx('font-mono text-tag', r.role === 'implicit' || r.role === 'beyond' ? 'text-muted' : 'font-bold')}>{ROLE[r.role]}</span>
            </div>
            <span className="font-mono text-tag text-ink-2">
              priority {r.sources.length ? r.priority ?? 'not given' : 'none'} · {r.architectural}/{r.records} structural · sources {r.sources.join(', ') || 'none'}
              {' '}· measurable {r.measurable.join(', ') || 'none'}
            </span>
            <span className="text-tag text-muted">
              {r.characteristicIds.map((id, i) => `${id} ${r.names[i]}`).join('; ')} — on {on(r.components)}
            </span>
            {r.flags.map((f) => <span key={f} className="text-tag text-wait">⚠ {f}</span>)}
          </li>
        ))}
      </ol>
    </Sheet>
  );
}
