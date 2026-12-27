// Which dependency of the model each line of the drawn SVG is, and which have no line.
// src/steps/8-render/generate.ts labels a line of a compact diagram with the digits of the dependency's id ("17", "17 (?)",
// "30 async"), and draws no line for most dependencies on a component that nearly all others need. Runs from before
// 28 December 2026 have the mode on every line ("17 (?) s", "9 «sync»").

/** A line as the SVG has it: the ids of the components it joins (undefined when not found) and the text of its label. */
export interface DrawnLine { from: string | undefined; to: string | undefined; label: string }

/** The dependencies on one component that have no line. */
export interface Folded { to: string; ids: string[] }

interface Ends { id: string; from: string; to: string }

/** The number of a dependency on the drawing and in the tables: the digits of its id (REL17 is 17). */
export const lineNumber = (id: string) => id.replace(/^REL/, '');

/** The whole label of a numbered line; a written-out capability does not match. */
const NUMBERED = /^(\d+)(?: \(\?\))?(?: (?:([sa])|async|«a?sync»))?$/;
const numberOn = (label: string) => NUMBERED.exec(label.trim())?.[1] ?? null;

/** Whether the lines carry their mode as one letter, which a large diagram of an older run does. */
export const hasModeLetters = (labels: string[]) => labels.some((l) => NUMBERED.exec(l.trim())?.[2] !== undefined);

/**
 * The dependency id of each line, or null. A number names the dependency when that one joins the same two components;
 * otherwise (the capability is written out, or the diagram is from before 27 December 2026, when the number was the
 * place in the list) it is the first dependency between them not yet taken: lines are drawn in model order.
 */
export function matchLinks(lines: DrawnLine[], relationships: Ends[]): (string | null)[] {
  const taken = new Set<string>();
  return lines.map(({ from, to, label }) => {
    const between = relationships.filter((r) => r.from === from && r.to === to && !taken.has(r.id));
    const number = numberOn(label);
    const found = between.find((r) => lineNumber(r.id) === number) ?? between[0];
    if (!found) return null;
    taken.add(found.id);
    return found.id;
  });
}

/** The number on the line of a dependency when it is not the one of its id (a diagram that numbers by place), else null. */
export function drawnAs(label: string, id: string): string | null {
  const number = numberOn(label);
  return number === lineNumber(id) ? null : number;
}

/**
 * The dependencies the drawing has no line for, by the component they lead to, in the order of the components. `matched`
 * is the result of matchLinks. Empty when a line could not be matched: which dependency has none is then not known.
 */
export function foldedInto(matched: (string | null)[], componentIds: string[], relationships: Ends[]): Folded[] {
  if (matched.includes(null)) return [];
  return componentIds.flatMap((to) => {
    const ids = relationships.filter((r) => r.to === to && !matched.includes(r.id)).map((r) => r.id);
    return ids.length > 0 ? [{ to, ids }] : [];
  });
}
