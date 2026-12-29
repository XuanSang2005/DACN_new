import type { ModelRecords } from '../../api/types';
import { operationsOf } from './apply';

export type Mark = 'new' | 'changed';

/** Every record of a model as text, by id: an operation and a responsibility with the component that holds it, a component with all that it holds and its dependencies. */
function prints({ components, relationships }: ModelRecords): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of components) {
    const held = [...operationsOf(c).map((id) => [id, c.id]), ...c.responsibilities.map((r) => [r.id, JSON.stringify([c.id, r])])] as [string, string][];
    for (const [id, text] of held) out.set(id, `${out.get(id) ?? ''}${text}`);
    const links = relationships.filter((r) => r.from === c.id || r.to === c.id);
    out.set(c.id, JSON.stringify([c.name, c.purpose, [...held, ...links.map((r) => [r.id, JSON.stringify(r)])].sort()]));
  }
  for (const r of relationships) out.set(r.id, JSON.stringify(r));
  return out;
}

/** What of a model the draft changed, by id. */
export function marks(was: ModelRecords, is: ModelRecords): ReadonlyMap<string, Mark> {
  const before = prints(was);
  return new Map([...prints(is)].filter(([id, text]) => before.get(id) !== text).map(([id]) => [id, before.has(id) ? 'changed' : 'new']));
}
