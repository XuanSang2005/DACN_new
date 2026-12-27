// The legend under every generated diagram (8-render, 13-integration, 14-deployment): notes on its signs and a look-up table in one
// closed frame, with hairlines between groups and air around the text.
//
// PlantUML draws every line of a table or none, and a line of text in it is at least 10 pixels high. So the tables have no lines of
// their own: a rule is a row one pixel high, and the air around a row and between the lines of a cell comes from spacers. All of them
// are held open by transparent sprites. `runPlantUml` takes these out of the SVG again, and the spaces beside the texts too.

const INK = '#1F2A37';
const MUTED = '#5B6877';
const FRAME = '#9AA7B4';
const RULE = '#D5DCE4';
/** What waits for the Solution Architect, as on the lines of the diagrams. */
export const WAIT = '#D9480F';

const sprite = (name: string, height: number) => [`sprite $${name} [1x${height}/16] {`, ...Array<string>(height).fill('0'), '}'];

/** The settings of the legend, part of the skin of every diagram (`PLANTUML_SKIN`). */
export const LEGEND_SKIN: readonly string[] = [
  '<style>', 'legend {', '  BackgroundColor #FFFFFF', `  LineColor ${FRAME}`, '  RoundCorner 0', '  Padding 0', `  FontColor ${INK}`, '  FontSize 12', '}', '</style>',
  ...sprite('hair', 1), ...sprite('pad', 7), ...sprite('gap', 3),
];
/** A line of a label that holds air only. */
export const SPACER = '<$pad>';

export const tint = (color: string, creole: string) => `<color:${color}>${creole}</color>`;
export const bold = (creole: string) => `<b>${creole}</b>`;
/** A line in one colour. Words in it that have a colour of their own keep it: PlantUML cannot nest colours. */
const paint = (color: string, creole: string) => creole.split(/(<color:[^>]*>.*?<\/color>)/).filter(Boolean)
  .map((part) => (part.startsWith('<color:') ? part : tint(color, part))).join('');
/** Text that steps back: column names, sources, notes. */
export const muted = (creole: string) => paint(MUTED, creole);

/** The lines of one cell. Every text here is creole already: escape what comes from the input or the LLM (`escapeText`). */
export type Cell = readonly string[];

/** Signs of the picture: what they are about, then each sign with its meaning. */
export interface Note { name?: string; notes: readonly string[] }

export interface Legend {
  above?: readonly Note[];
  table?: {
    head: readonly string[];
    /** Rows by group; a hairline goes between two groups. */
    groups: readonly (readonly (readonly Cell[])[])[];
  };
  below?: readonly Note[];
}

/** Characters per line of notes; more under a wide table. */
const NOTES_WIDTH = 90;
/** What part of the characters of a table may stand in a line of notes that is not to be wider: letters differ in width. */
const FIT = 0.85;
/** Spaces as wide as one letter. */
const SPACES = 1.8;
/** In front of the first row, for the whole table: no lines, no background. */
const CLEAR = '<#transparent,#transparent>';
/** Beside the text of a cell, next to the space PlantUML drops. */
const SIDE = '<U+00A0>';

/** How many characters of a creole text are printed. */
const printed = (creole: string) => creole.replace(/<U\+[0-9A-F]+>/gi, 'x').replace(/<[^>]*>/g, '').length;
// Every text gets its colour, also the plain ones: it then is an element of its own in the SVG and starts exactly where the column does.
const row = (cells: readonly Cell[], top: readonly string[] = [SPACER], bottom: readonly string[] = [SPACER]) =>
  `|${cells.map((lines) => [...top, (lines.length ? lines : ['']).map((l) => ` ${SIDE}${paint(INK, l)}${SIDE} `).join('\\n<$gap>\\n'), ...bottom].join('\\n')).join('|')}|`;
const rule = (color: string, columns: number) => `|${`<${color}><$hair>|`.repeat(columns)}`;

/** The notes as a table of two columns, names and signs, and its width in characters; a line is broken between two signs only. */
function noteLines(entries: readonly Note[], width: number): { lines: string[]; width: number } {
  const kept = entries.filter((e) => e.notes.length > 0);
  if (kept.length === 0) return { lines: [], width: 0 };
  const names = Math.max(...kept.map((e) => printed(e.name ?? '')));
  const broken = kept.map(({ notes }) => notes.reduce<string[]>((lines, note) => {
    const last = lines.at(-1);
    return last !== undefined && names + printed(last) + 3 + printed(note) <= width ? [...lines.slice(0, -1), `${last} · ${note}`] : [...lines, note];
  }, []));
  const rows = kept.map(({ name = '' }, i) => row([...(names > 0 ? [[bold(name)]] : []), broken[i]!.map(muted)], i === 0 ? [] : [SPACER], []));
  // The spacers are lines of their own: without a line between them this table and the next would share their columns.
  return { lines: [SPACER, `${CLEAR}${rows[0]}`, ...rows.slice(1), SPACER], width: names + Math.max(...broken.flat().map(printed)) };
}

/** The lines of a legend, from `legend …` to `endlegend`; none when there is nothing to say. */
export function legendLines({ above = [], table, below = [] }: Legend, place: 'bottom' | 'right' = 'bottom'): string[] {
  const groups = table?.groups.filter((g) => g.length > 0) ?? [];
  if (!table || groups.length === 0) {
    const { lines } = noteLines([...above, ...below], NOTES_WIDTH);
    return lines.length ? [`legend ${place}`, ...lines, 'endlegend'] : [];
  }
  const columns = table.head.length;
  // The rules are as wide as the table and have to reach both sides of the frame, so the table is the widest part of the legend: the
  // notes are broken to fit under it, and spaces behind its last column widen a table too narrow for them.
  const widths = table.head.map((name, i) => Math.max(printed(name), ...groups.flat().flatMap((cells) => (cells[i] ?? []).map(printed))));
  const width = widths.reduce((sum, w) => sum + w + 4, 0);
  const fitted = (notes: readonly Note[]) => noteLines(notes, Math.max(NOTES_WIDTH, Math.floor(width * FIT)));
  const before = fitted(above);
  const after = fitted(below);
  const missing = Math.max(before.width, after.width) / FIT - width;
  const spaces = missing > 0 ? SIDE.repeat(Math.ceil((widths.at(-1)! - printed(table.head.at(-1)!) + missing) * SPACES)) : '';
  const head = table.head.map((name, i): Cell => [`${muted(name)}${i === columns - 1 ? spaces : ''}`]);
  const rows = [
    ...(before.lines.length ? [rule(RULE, columns)] : []),
    row(head),
    ...groups.flatMap((g, i) => [rule(i === 0 ? MUTED : RULE, columns), ...g.map((cells) => row(cells))]),
    ...(after.lines.length ? [rule(RULE, columns)] : []),
  ];
  return [`legend ${place}`, ...before.lines, `${CLEAR}${rows[0]}`, ...rows.slice(1), ...after.lines, 'endlegend'];
}
