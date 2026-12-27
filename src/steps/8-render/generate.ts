import type { Finding } from '../../contracts/finding.js';
import type { Basis, ComponentModel, Relationship, RelationshipMode } from '../../contracts/model.js';
import { escapeText, PLANTUML_SKIN } from '../../core/plantuml.js';
import { bold, legendLines, muted, type Note, tint } from '../../core/plantuml-legend.js';
import { checkModel, type Displayed, type Drawing } from './rules.js';

export type Layout = 'smetana' | 'dot';

export interface GenerateOptions {
  /** The system's name: shown as the package name around internal components. */
  title: string;
  /**
   * 'smetana' (default here) needs no Graphviz and draws curved arrows. 'dot' needs Graphviz and
   * draws the UML 2 style: orthogonal lines, a ball-and-socket (assembly connector) between two
   * internal components, a dashed arrow for a dependency with an external system.
   */
  layout?: Layout;
  /** How many questions the Solution Architect has not answered; said in the legend. Their text is in model.json, not drawn. */
  openQuestions?: number;
  /** Revision of the model, named in a title above the drawing (report PFR-10). Without it the drawing has no title. */
  revision?: number;
}

/**
 * With smetana, up to this many relationships every arrow carries its capability. Above it, and
 * always with dot (Graphviz places labels on orthogonal lines badly), the diagram is compact:
 * connections carry a number, the capabilities go into a table under the diagram, and the
 * connections into a shared component are folded into its marks. Above it the mode on a line is
 * also one letter: with a word there, most labels of a large diagram run over a neighbouring line.
 */
export const FULL_LABELS_MAX = 8;
/** A component is shared when at least this many, and at least this share, of the other internal components depend on it. */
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

const NAME_WIDTH = 22;
const LABEL_WIDTH = 28;

/** Assembly connector, consumer first: `consumer -(0- provider` puts the socket on the consumer and the ball on the provider. */
const ASSEMBLY: Record<Basis, string> = {
  explicit: '-(0-',
  inferred: '-[#888888](0-',
  unknown: '-[#D9480F](0-',
};

const ARROW: Record<Basis, string> = {
  explicit: '..>',
  inferred: '.[#888888].>',
  unknown: '.[#D9480F].>',
};

const COLOR: Record<Basis, string> = { explicit: '#000000', inferred: '#888888', unknown: '#D9480F' };
/** The box of a component most others depend on, and its key in the legend. */
const SHARED_COLOR = '#E7F0F5';

/** Appended to a link label; an unknown mode adds nothing. */
const MODE_MARK: Record<RelationshipMode, string> = { sync: ' «sync»', async: ' «async»', unknown: '' };
/** On the lines of a large diagram; its table keeps the words. */
const MODE_LETTER: Record<RelationshipMode, string> = { sync: ' s', async: ' a', unknown: '' };

/** How to read the lines of the picture. */
const SHAPE_NOTES: Record<Layout, string[]> = {
  dot: ['ball: provides the interface', 'socket: requires it', 'dashed arrow: dependency on an external system'],
  smetana: ['dashed arrow: the component at the tail depends on the one at the head'],
};
const BASIS_NOTES = [
  `${tint(COLOR.explicit, 'black')}: explicit, stated in a requirement`, `${tint(COLOR.inferred, 'grey')}: inferred, derived`,
  `${tint(COLOR.unknown, 'orange (?)')}: unknown, needs Solution Architect confirmation`,
];
const modeNotes = (sync: string, async: string) => [`${sync} waits for the answer`, `${async} hands the work on without waiting for it`, 'none: not known'];

/** Characters per line of the columns of the table. */
const COLUMN = { component: 30, capability: 64 };

/** Collapses whitespace (including newlines), wraps on words, escapes, joins with PlantUML's `\n`. */
function wrap(text: string, width: number): string {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line !== '' && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line === '' ? word : `${line} ${word}`;
    }
  }
  if (line !== '') lines.push(line);
  return lines.map(escapeText).join('\\n');
}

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
 * Pure: raw component model → PlantUML source. Invalid records are dropped with
 * findings (rules.ts); order follows the model, so the same model always gives
 * the same bytes. Small models label every arrow with its capability; larger
 * ones are compact (see FULL_LABELS_MAX).
 */
export function generate(rawModel: unknown, options: GenerateOptions): Generated {
  const { model, findings } = checkModel(rawModel);
  if (model.components.length === 0) {
    return { puml: '', displayed: { componentIds: [], relationshipIds: [], foldedRelationshipIds: [] }, drawing: { boxes: [], lines: [] }, findings };
  }

  const layout = options.layout ?? 'smetana';
  const large = model.relationships.length > FULL_LABELS_MAX;
  const compact = layout === 'dot' || large;
  const shared = compact ? sharedComponentIds(model) : new Set<string>();
  const isExternal = new Set(model.components.filter((c) => c.kind === 'external_system').map((c) => c.id));
  const folded = (r: Relationship) => shared.has(r.to) && !shared.has(r.from) && !isExternal.has(r.from);
  /** On a shared component: how many components depend on it, and how many of those dependencies have no line. */
  const marksOf = (id: string): string[] => {
    const into = model.relationships.filter((r) => r.to === id);
    const hidden = into.filter(folded).length;
    return [`used by ${new Set(into.map((r) => r.from)).size}`, ...(hidden > 0 ? [`${hidden} not drawn`] : [])];
  };

  const number = numbersOf(model.relationships);
  const drawn = model.relationships.filter((r) => !folded(r));
  const displayed: Displayed = {
    componentIds: model.components.map((c) => c.id),
    relationshipIds: drawn.map((r) => r.id),
    foldedRelationshipIds: model.relationships.filter(folded).map((r) => r.id),
  };

  const alias = new Map(model.components.map((c, i) => [c.id, `n${i + 1}`]));
  const drawing: Drawing = { boxes: [], lines: [] };
  const internal: string[] = [];
  const external: string[] = [];
  for (const c of model.components) {
    const name = wrap(c.name, NAME_WIDTH);
    const box = { id: c.id, alias: alias.get(c.id)!, marks: shared.has(c.id) ? marksOf(c.id) : [] };
    drawing.boxes.push(box);
    if (c.kind === 'external_system') external.push(`component "${name}" <<external>> as ${box.alias}`);
    else if (shared.has(c.id)) internal.push(`  component "${name}" ${box.marks.map((m) => `<<${m}>>`).join(' ')} as ${box.alias} ${SHARED_COLOR}`);
    else internal.push(`  component "${name}" as ${box.alias}`);
  }

  const open = options.openQuestions ?? 0;
  const modes = model.relationships.some((r) => r.mode !== 'unknown');
  const hidden = displayed.foldedRelationshipIds.length > 0;
  const above: Note[] = [
    { name: 'Lines', notes: SHAPE_NOTES[layout] },
    { name: 'Colour', notes: BASIS_NOTES },
    ...(!modes ? [] : [large ? { name: 'Letter', notes: modeNotes('s: sync,', 'a: async,') } : { name: 'Mode', notes: modeNotes('«sync»:', '«async»:') }]),
    ...(shared.size === 0 ? [] : [{ name: 'Marks', notes: [`<back:${SHARED_COLOR}>«used by N»</back>: N components depend on it`, ...(hidden ? ['«M not drawn»: M of these have no line, the table says which'] : [])] }]),
    ...(open === 0 ? [] : [{ name: 'Open', notes: [`${open} ${open === 1 ? 'question' : 'questions'} for the Solution Architect: the diagram may change once ${open === 1 ? 'it is' : 'they are'} answered`] }]),
  ];

  const lines = ['@startuml'];
  if (layout === 'smetana') lines.push('!pragma layout smetana');
  lines.push('skinparam componentStyle uml2', 'skinparam shadowing false', ...PLANTUML_SKIN);
  if (layout === 'dot') lines.push('skinparam linetype ortho', 'skinparam nodesep 70', 'skinparam ranksep 80');
  if (options.revision !== undefined) lines.push(`title Component model (rev ${options.revision})`);
  if (internal.length > 0) {
    lines.push(`package "${escapeText(options.title.split(/\s+/).filter(Boolean).join(' '))}" {`, ...internal, '}');
  }
  lines.push(...external);
  for (const r of drawn) {
    const from = alias.get(r.from)!;
    const to = alias.get(r.to)!;
    const label = `${compact ? number.of.get(r.id) : r.capability}${r.basis === 'unknown' ? ' (?)' : ''}${(large ? MODE_LETTER : MODE_MARK)[r.mode]}`;
    const assembly = layout === 'dot' && !isExternal.has(r.from) && !isExternal.has(r.to);
    lines.push(`${from} ${assembly ? ASSEMBLY[r.basis] : ARROW[r.basis]} ${to} : ${wrap(label, LABEL_WIDTH)}`);
    drawing.lines.push({ id: r.id, from, to, label: compact ? label : null });
  }
  if (compact) {
    // Looked up by the component a line starts at: what each component depends on, its name once.
    const name = new Map(model.components.map((c) => [c.id, c.name]));
    const linesOf = (text: string, width: number) => wrap(text, width).split('\\n');
    const groups = model.components.map((c) => model.relationships.filter((r) => r.from === c.id).map((r, i) => [
      i === 0 ? linesOf(c.name, COLUMN.component).map(bold) : [],
      [tint(COLOR[r.basis], bold(`${number.of.get(r.id)}${r.basis === 'unknown' ? ' (?)' : ''}`))],
      linesOf(name.get(r.to)!, COLUMN.component),
      linesOf(r.capability, COLUMN.capability),
      ...(modes ? [r.mode === 'unknown' ? [] : [muted(r.mode)]] : []),
      ...(hidden ? [folded(r) ? [muted('not drawn')] : []] : []),
    ]));
    const head = ['Component', number.column, 'Depends on', 'For', ...(modes ? ['Mode'] : []), ...(hidden ? ['Line'] : [])];
    lines.push(...legendLines({ above, table: { head, groups } }));
  } else {
    lines.push(...legendLines({ above }, 'right'));
  }
  lines.push('@enduml');
  return { puml: lines.join('\n') + '\n', displayed, drawing, findings };
}
