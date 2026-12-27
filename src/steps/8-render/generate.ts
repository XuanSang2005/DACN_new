import type { Finding } from '../../contracts/finding.js';
import type { Basis, ComponentModel, Relationship, RelationshipMode } from '../../contracts/model.js';
import { escapeText, PLANTUML_SKIN } from '../../core/plantuml.js';
import { COLORS } from '../../core/plantuml-colors.js';
import { componentBoxes } from '../../core/plantuml-box.js';
import { AIR, bold, muted, tint } from '../../core/creole.js';
import { LEGEND_SIZE, legendLines, type Note } from '../../core/plantuml-legend.js';
import { wrapText } from '../../core/text-width.js';
import { callersFirst } from '../../core/graph.js';
import { checkModel, type Displayed, type Drawing } from './rules.js';

export type Layout = 'smetana' | 'dot';

export interface GenerateOptions {
  /** The system's name: shown as the package name around internal components. */
  title: string;
  /**
   * 'dot' needs Graphviz and draws the UML 2 style: a ball-and-socket (assembly connector) between two internal
   * components, a dashed arrow for a dependency with an external system. 'smetana' (default here) needs none and
   * draws every dependency as a dashed arrow.
   */
  layout?: Layout;
  /** How many questions the Solution Architect has not answered; said in the legend. Their text is in model.json, not drawn. */
  openQuestions?: number;
  /** Revision of the model, named in a title above the drawing (report PFR-10). Without it the drawing has no title. */
  revision?: number;
  /** Default: the first of ARRANGEMENTS. */
  arrangement?: Arrangement;
  /** The width of the drawing, in px, which the table then has too where that is enough for its text. */
  tableWidth?: number;
}

/** The components in the order they are declared in, by which Graphviz places them, and how it spaces them. */
export interface Arrangement {
  order: (ids: readonly string[], lines: readonly Line[]) => readonly string[];
  /** Between two boxes side by side, in px. */
  nodesep: number;
  /** External systems stand one row further away from what they are linked to. */
  externalsFar?: boolean;
}
type Line = Pick<Relationship, 'from' | 'to'>;

const linesAt = (id: string, lines: readonly Line[]) => lines.filter((l) => l.from === id || l.to === id).length;
/**
 * No order gives the best drawing of every model: step.ts draws these and keeps the one that is easiest to read. Measured on 30
 * stored runs, four are enough: 22 orders gave the ten large ones 2 % less.
 */
export const ARRANGEMENTS: readonly Arrangement[] = [
  { order: (ids) => ids, nodesep: 70 },
  { order: (ids, lines) => [...ids].sort((a, b) => linesAt(b, lines) - linesAt(a, lines)), nodesep: 50 },
  { order: callersFirst, nodesep: 50, externalsFar: true },
  { order: (ids) => [...ids].reverse(), nodesep: 70 },
];

/**
 * A component is shared when at least this many, and at least this share, of the other internal components depend on it. Most
 * dependencies on it have no line then: its box says how many components use it, and the table has them all.
 */
const SHARED_MIN_CALLERS = 3;
/** Smaller models never fold: every dependency keeps its arrow. */
const SHARED_MIN_INTERNAL = 5;
const SHARED_MIN_SHARE = 2 / 3;

export interface Generated {
  /** '' when there is no valid component (STEP8-NO-COMPONENTS). */
  puml: string;
  /** What the diagram draws; folded relationships are listed in the table but have no arrow. */
  displayed: Displayed;
  /** What the SVG has to show of it, for checkRendered (rules.ts). */
  drawing: Drawing;
  findings: Finding[];
}

const COLOR: Record<Basis, string> = { explicit: COLORS.ink, inferred: COLORS.inferred, unknown: COLORS.wait };

/** Assembly connector, consumer first: `consumer -(0- provider` puts the socket on the consumer and the ball on the provider. */
const ASSEMBLY: Record<Basis, string> = {
  explicit: '-(0-',
  inferred: `-[${COLOR.inferred}](0-`,
  unknown: `-[${COLOR.unknown}](0-`,
};

/** A dependency, which UML draws dashed: the stereotype `<<use>>` on the line gives it the fine dashes of the skin. */
const ARROW: Record<Basis, string> = {
  explicit: '-->',
  inferred: `-[${COLOR.inferred}]->`,
  unknown: `-[${COLOR.unknown}]->`,
};
/** The same over one row more. */
const FAR_ARROW: Record<Basis, string> = { explicit: '--->', inferred: `-[${COLOR.inferred}]-->`, unknown: `-[${COLOR.unknown}]-->` };

/** Behind the number on a line: only what is out of the ordinary, for the table has the mode of every dependency. */
const MODE_WORD: Record<RelationshipMode, string> = { sync: '', async: ' async', unknown: '' };

/** How to read the colour of a line. */
const BASIS_NOTE: Record<Basis, string> = {
  explicit: `${tint(COLOR.explicit, 'dark')}: explicit, stated in a requirement`,
  inferred: `${tint(COLOR.inferred, 'grey')}: inferred, derived`,
  unknown: `${tint(COLOR.unknown, 'orange (?)')}: unknown, needs Solution Architect confirmation`,
};

/** In px, for a line in the columns of the table; the capability gets more under a wide drawing. */
const COLUMN = { component: 210, capability: 370 };
/** A text of the model on lines of the table this wide. */
const tableLines = (text: string, width: number, isBold = false) => wrapText(text, width, LEGEND_SIZE, isBold).map(escapeText);

/**
 * The number each relationship carries: the digits of its id (REL17 is 17), so a line, a row of the tables and what
 * stages 4.7 and 4.8 cite are the same one. A model written by hand has ids of its own; it is numbered in order.
 */
function numbersOf(relationships: readonly Relationship[]): { column: 'REL' | '#'; of: Map<string, string> } {
  const digits = relationships.flatMap((r) => /^REL(\d+)$/.exec(r.id)?.[1] ?? []);
  const fromIds = digits.length === relationships.length;
  return { column: fromIds ? 'REL' : '#', of: new Map(relationships.map((r, i) => [r.id, fromIds ? digits[i]! : String(i + 1)])) };
}

/** Internal components most other internal components depend on, in model order. */
export function sharedComponentIds(model: ComponentModel): Set<string> {
  const internal = model.components.filter((c) => c.kind !== 'external_system').map((c) => c.id);
  const isInternal = new Set(internal);
  const out = new Set<string>();
  if (internal.length < SHARED_MIN_INTERNAL) return out;
  for (const id of internal) {
    const callers = new Set(model.relationships.filter((r) => r.to === id && isInternal.has(r.from)).map((r) => r.from));
    if (callers.size >= SHARED_MIN_CALLERS && callers.size / (internal.length - 1) >= SHARED_MIN_SHARE) out.add(id);
  }
  return out;
}

/**
 * Pure: raw component model → PlantUML source. Invalid records are dropped with findings (rules.ts); order follows the model,
 * so the same model always gives the same bytes. A line carries a number; what the dependency is for is in the table under it.
 */
export function generate(rawModel: unknown, options: GenerateOptions): Generated {
  const { model, findings } = checkModel(rawModel);
  if (model.components.length === 0) {
    return { puml: '', displayed: { componentIds: [], relationshipIds: [], foldedRelationshipIds: [] }, drawing: { boxes: [], lines: [] }, findings };
  }

  const layout = options.layout ?? 'smetana';
  const shared = sharedComponentIds(model);
  const isExternal = new Set(model.components.filter((c) => c.kind === 'external_system').map((c) => c.id));
  const folded = (r: Relationship) => shared.has(r.to) && !shared.has(r.from) && !isExternal.has(r.from);
  /** On a shared component: how many components depend on it, and why there are fewer lines. */
  const markOf = (id: string): string => {
    const into = model.relationships.filter((r) => r.to === id);
    return `used by ${new Set(into.map((r) => r.from)).size}${into.some(folded) ? ' · lines left out' : ' components'}`;
  };

  const number = numbersOf(model.relationships);
  const numberOf = (r: Relationship) => `${number.of.get(r.id)}${r.basis === 'unknown' ? ' (?)' : ''}`;
  const drawn = model.relationships.filter((r) => !folded(r));
  const displayed: Displayed = {
    componentIds: model.components.map((c) => c.id),
    relationshipIds: drawn.map((r) => r.id),
    foldedRelationshipIds: model.relationships.filter(folded).map((r) => r.id),
  };

  const alias = new Map(model.components.map((c, i) => [c.id, `n${i + 1}`]));
  const drawing: Drawing = { boxes: [], lines: [] };
  const boxes = componentBoxes(model.components.map((c) => ({
    name: c.name,
    // How many need it is a remark on the drawing, not a kind of component, so it has no guillemets.
    above: isExternal.has(c.id) ? '«external»' : shared.has(c.id) ? markOf(c.id) : undefined,
  })));
  const declared = new Map<string, string>();
  model.components.forEach((c, i) => {
    const box = { id: c.id, alias: alias.get(c.id)!, marks: shared.has(c.id) ? [markOf(c.id)] : [] };
    drawing.boxes.push(box);
    const kind = isExternal.has(c.id) ? ' <<external>>' : shared.has(c.id) ? ' <<shared>>' : '';
    declared.set(c.id, `${isExternal.has(c.id) ? '' : '  '}component "${boxes.labels[i]}" as ${box.alias}${kind}`);
  });
  const arrangement = options.arrangement ?? ARRANGEMENTS[0]!;
  const inOrder = arrangement.order(model.components.map((c) => c.id), drawn);
  const internal = inOrder.filter((id) => !isExternal.has(id)).map((id) => declared.get(id)!);
  const external = inOrder.filter((id) => isExternal.has(id)).map((id) => declared.get(id)!);

  const isAssembly = (r: Relationship) => layout === 'dot' && !isExternal.has(r.from) && !isExternal.has(r.to);
  const open = options.openQuestions ?? 0;
  const modes = model.relationships.some((r) => r.mode !== 'unknown');
  const hidden = displayed.foldedRelationshipIds.length > 0;
  // Only the signs that are in the picture.
  const when = (shown: boolean, ...notes: string[]) => (shown ? notes : []);
  const withMode = (mode: RelationshipMode) => model.relationships.some((r) => r.mode === mode);
  const above: Note[] = [
    { name: 'Lines', notes: [...when(drawn.some(isAssembly), 'ball: provides the interface', 'socket: requires it'),
      ...when(drawn.some((r) => !isAssembly(r)), `dashed arrow: ${layout === 'dot' ? 'dependency with an external system, it points at the one that is needed' : 'it points at the component that is needed'}`)] },
    { name: 'Number', notes: when(drawn.length > 0, `the dependency in the table${number.column === 'REL' ? ', column REL (relationship)' : ''}`) },
    { name: 'Colour', notes: (['explicit', 'inferred', 'unknown'] as const).filter((basis) => model.relationships.some((r) => r.basis === basis)).map((basis) => BASIS_NOTE[basis]) },
    { name: 'Mode', notes: when(modes, ...when(withMode('sync'), 'sync: waits for the answer'), ...when(withMode('async'), 'async: hands the work on without waiting for it'),
      ...when(withMode('unknown'), 'empty: not known')) },
    { name: 'Shared', notes: when(shared.size > 0, `<back:${COLORS.shared}>blue</back>: most components depend on it`, ...when(hidden, 'most lines into it are left out, the table marks them as not drawn')) },
    { name: 'Open', notes: when(open > 0, `${open} ${open === 1 ? 'question' : 'questions'} for the Solution Architect: the diagram may change once ${open === 1 ? 'it is' : 'they are'} answered`) },
  ];

  const lines = ['@startuml'];
  if (layout === 'smetana') lines.push('!pragma layout smetana');
  lines.push('skinparam componentStyle uml2', 'skinparam shadowing false', ...PLANTUML_SKIN, ...boxes.skin, 'hide stereotype');
  if (layout === 'dot') lines.push('skinparam linetype ortho', `skinparam nodesep ${arrangement.nodesep}`, 'skinparam ranksep 80');
  const title = escapeText(options.title.split(/\s+/).filter(Boolean).join(' '));
  if (options.revision !== undefined) lines.push(`title ${title} — component diagram (rev ${options.revision})`);
  if (internal.length > 0) lines.push(`package "${AIR}${title}${AIR}" as system {`, ...internal, '}');
  lines.push(...external);
  for (const r of drawn) {
    const from = alias.get(r.from)!;
    const to = alias.get(r.to)!;
    const label = `${numberOf(r)}${MODE_WORD[r.mode]}`;
    const arrow = arrangement.externalsFar && layout === 'dot' ? FAR_ARROW[r.basis] : ARROW[r.basis];
    lines.push(`${from} ${isAssembly(r) ? ASSEMBLY[r.basis] : arrow} ${to}${isAssembly(r) ? '' : ' <<use>>'} : ${AIR}${tint(r.basis === 'unknown' ? COLOR.unknown : COLORS.ink2, label)}${AIR}`);
    drawing.lines.push({ id: r.id, from, to, label });
  }
  // Looked up by the component a line starts at: what each component depends on, its name once.
  const name = new Map(model.components.map((c) => [c.id, c.name]));
  const groups = model.components.map((c) => model.relationships.filter((r) => r.from === c.id).map((r, i) => [
    i === 0 ? tableLines(c.name, COLUMN.component, true).map(bold) : [],
    [tint(COLOR[r.basis], bold(numberOf(r)))],
    tableLines(name.get(r.to)!, COLUMN.component),
    (width: number) => tableLines(r.capability, width),
    ...(modes ? [r.mode === 'unknown' ? [] : [muted(r.mode)]] : []),
    ...(hidden ? [folded(r) ? [muted('not drawn')] : []] : []),
  ]));
  const head = ['Component', number.column, 'Depends on', 'For', ...(modes ? ['Mode'] : []), ...(hidden ? ['Line'] : [])];
  lines.push(...legendLines({ above, table: { head, groups, text: COLUMN.capability, width: options.tableWidth } }), '@enduml');
  return { puml: lines.join('\n') + '\n', displayed, drawing, findings };
}
