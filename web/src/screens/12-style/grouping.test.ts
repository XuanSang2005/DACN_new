import { describe, expect, it } from 'vitest';
import { draftFrom, toGroups } from '../../ui/groups';
import { splitExternal } from './grouping';

const components = [
  { id: 'C1', name: 'Track library', kind: 'component' }, { id: 'C2', name: 'Gallery', kind: 'component' },
  { id: 'C5', name: 'Daily Fratze', kind: 'external_system' }, { id: 'C6', name: 'External website', kind: 'external_system' },
];

describe('grouping by hand', () => {
  it('offers the system\'s own components, so an external system is not sent in Q1', () => {
    const { own, external } = splitExternal(components);
    expect(own).toEqual([{ id: 'C1', name: 'Track library' }, { id: 'C2', name: 'Gallery' }]);
    expect(external).toEqual(['Daily Fratze', 'External website']);
    // The editor opened on the 4.5 selection and sent unchanged: a component the selection does not hold starts in Q1.
    const ids = own.map((c) => c.id);
    expect(toGroups(draftFrom(ids, [['C2'], ['C1']]), ids)).toEqual([['C2'], ['C1']]);
  });

  it('drops the quantum of an older hand-made result that held only an external system', () => {
    const ids = splitExternal(components).own.map((c) => c.id);
    expect(toGroups(draftFrom(ids, [['C1', 'C2'], ['C5']]), ids)).toEqual([['C1', 'C2']]);
  });
});
