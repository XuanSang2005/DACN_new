// Which dependency of the model a link of the drawn SVG is. src/steps/8-render/generate.ts names
// the i-th component `n<i+1>` (the link's path id is `n<from>-n<to>`, or `n<from>-to-n<to>` for the arrow to an
// external system) and, when the diagram is
// compact, labels a link with the dependency's position in the model ("17", "17 (?)", "9 «sync»").

/** A link as the SVG has it: the component numbers at its ends and the text of its label. */
export interface DrawnLink { from: number; to: number; label: string }

interface Ends { id: string; from: string; to: string }

/** Component numbers from a link's path id, e.g. "n5-n3" or "n5-to-n3" → 5 and 3. Null when it is not one. */
export function linkEnds(pathId: string): { from: number; to: number } | null {
  const m = /^n(\d+)-(?:to-)?n(\d+)/.exec(pathId);
  return m ? { from: Number(m[1]), to: Number(m[2]) } : null;
}

/**
 * The dependency id of each link, or null. A numbered label is taken when that dependency joins
 * the same two components; otherwise the first dependency between them not yet taken (links are
 * drawn in model order). A dependency is matched at most once.
 */
export function matchLinks(links: DrawnLink[], componentIds: string[], relationships: Ends[]): (string | null)[] {
  const taken = new Set<string>();
  return links.map((link) => {
    const from = componentIds[link.from - 1];
    const to = componentIds[link.to - 1];
    const joins = (r: Ends | undefined): r is Ends => !!r && r.from === from && r.to === to && !taken.has(r.id);
    const n = /^\s*(\d+)\b/.exec(link.label);
    const numbered = n ? relationships[Number(n[1]) - 1] : undefined;
    const found = joins(numbered) ? numbered : relationships.find(joins);
    if (!found) return null;
    taken.add(found.id);
    return found.id;
  });
}
