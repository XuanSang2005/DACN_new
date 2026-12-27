import type { Component } from '../../api/types';

/** What "Group by hand" offers: the system's own components, as stage 4.5 groups them, and the names of the external systems it leaves out. */
export function splitExternal(components: Pick<Component, 'id' | 'name' | 'kind'>[]): { own: { id: string; name: string }[]; external: string[] } {
  const isExternal = (c: { kind: string }) => c.kind === 'external_system';
  return {
    own: components.filter((c) => !isExternal(c)).map(({ id, name }) => ({ id, name })),
    external: components.filter(isExternal).map((c) => c.name),
  };
}
