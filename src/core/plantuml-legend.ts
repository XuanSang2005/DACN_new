// The legend under every generated diagram (8-render, 13-integration, 14-deployment): notes on its signs and a look-up table in one
// closed frame, with hairlines between groups and air around the text.
//
// PlantUML draws every line of a table or none, and a line of text in it is at least 10 pixels high. So the tables have no lines of
// their own: a rule is a row one pixel high, and the air around a row and between the lines of a cell comes from spacers. All of them
// are held open by transparent sprites. `runPlantUml` takes these out of the SVG again, and the spaces beside the texts too.

import { AIR, bold, creoleWidth, muted, paint, sprite, SPRITE_SIZE } from './creole.js';
import { COLORS } from './plantuml-colors.js';
import { fillLines, textWidth } from './text-width.js';

/** Font size of the legend. */
export const LEGEND_SIZE = 12;

/** The settings of the legend, part of the skin of every diagram (`PLANTUML_SKIN`). */
export const LEGEND_SKIN: readonly string[] = [
  '<style>', 'legend {', '  BackgroundColor #FFFFFF', `  LineColor ${COLORS.rule}`, '  RoundCorner 0', '  Padding 0', `  FontColor ${COLORS.ink}`, `  FontSize ${LEGEND_SIZE}`, '}', '</style>',
  ...sprite('hair', 1), ...sprite('pad', 7), ...sprite('gap', 3),
];
/** A line of a label that holds air only. */
export const SPACER = '<$pad>';

/** The lines of one cell. Every text here is creole already: escape what comes from the input or the LLM (`escapeText`). */
export type Cell = readonly string[];
/** A cell whose text takes the room the other columns leave: its lines when they may be this many px wide. */
export type TextCell = (width: number) => Cell;

/** Signs of the picture: what they are about, then each sign with its meaning. */
export interface Note { name?: string; notes: readonly string[] }

export interface Legend {
  above?: readonly Note[];
  table?: {
    head: readonly string[];
    /** Rows by group; a hairline goes between two groups. */
    groups: readonly (readonly (readonly (Cell | TextCell)[])[])[];
    /** The room of the text cells in px, where the width of the table does not decide it. */
    text?: number;
    /** As wide as the drawing above it, if the text cells still have enough room then. */
    width?: number;
  };
  below?: readonly Note[];
}

/** All widths are in px. Notes are at most this wide, or as wide as the table under them. */
const NOTES_WIDTH = 540;
/** Text cells narrower than this are hard to read: rather a table that is wider than the drawing. */
const TEXT_AT_LEAST = 300;
/** What a cell takes beside its text: a space and an AIR on each side. */
const BESIDE = 4 * textWidth(' ', LEGEND_SIZE);
/** In front of the first row, for the whole table: no lines, no background. */
const CLEAR = '<#transparent,#transparent>';

const widthOf = (creole: string) => creoleWidth(creole, LEGEND_SIZE);
// Every text gets its colour, also the plain ones: it then is an element of its own in the SVG and starts exactly where the column does.
const row = (cells: readonly Cell[], top: readonly string[] = [SPACER], bottom: readonly string[] = [SPACER], held?: number) =>
  `|${cells.map((lines, i) => [
    ...top, (lines.length ? lines : ['']).map((l) => ` ${AIR}${paint(COLORS.ink, l)}${AIR} `).join('\\n<$gap>\\n'), ...bottom, ...(i === held ? ['<$table>'] : []),
  ].join('\\n')).join('|')}|`;
const rule = (color: string, columns: number) => `|${`<${color}><$hair>|`.repeat(columns)}`;

/** The notes as a table of two columns, names and signs, and its width; a line is broken between two signs only. */
function noteLines(entries: readonly Note[], width: number): { lines: string[]; width: number } {
  const kept = entries.filter((e) => e.notes.length > 0);
  if (kept.length === 0) return { lines: [], width: 0 };
  const names = Math.max(...kept.map((e) => (e.name ? widthOf(bold(e.name)) + BESIDE : 0)));
  const broken = kept.map(({ notes }) => fillLines(notes, ' · ', width - names - BESIDE, widthOf));
  const rows = kept.map(({ name = '' }, i) => row([...(names > 0 ? [[bold(name)]] : []), broken[i]!.map(muted)], i === 0 ? [] : [SPACER], []));
  // The spacers are lines of their own: without a line between them this table and the next would share their columns.
  return { lines: [SPACER, `${CLEAR}${rows[0]}`, ...rows.slice(1), SPACER], width: names + Math.max(...broken.flat().map(widthOf)) + BESIDE };
}

/** The lines of a legend, from `legend bottom` to `endlegend`, after a sprite they may need; none when there is nothing to say. */
export function legendLines({ above = [], table, below = [] }: Legend): string[] {
  const groups = table?.groups.filter((g) => g.length > 0) ?? [];
  if (!table || groups.length === 0) {
    const { lines } = noteLines([...above, ...below], NOTES_WIDTH);
    return lines.length ? ['legend bottom', ...lines, 'endlegend'] : [];
  }
  const columns = table.head.length;
  const widthsOf = (rows: readonly (readonly (Cell | TextCell)[])[]) => table.head.map((name, i) =>
    BESIDE + Math.max(widthOf(name), ...rows.flatMap((cells) => { const cell = cells[i]; return typeof cell === 'object' ? cell.map(widthOf) : []; })));
  const sum = (widths: readonly number[]) => widths.reduce((all, w) => all + w, 0);
  // The text gets what the other columns leave of the width of the drawing.
  const textColumn = groups.flat()[0]!.findIndex((cell) => typeof cell === 'function');
  const others = widthsOf(groups.flat()).filter((_, i) => i !== textColumn);
  const left = (table.width ?? 0) - sum(others) - BESIDE;
  const text = left >= TEXT_AT_LEAST ? Math.floor(left) : table.text ?? NOTES_WIDTH;
  const filled = groups.map((g) => g.map((cells) => cells.map((cell) => (typeof cell === 'function' ? cell(text) : cell))));
  const widths = widthsOf(filled.flat());
  // The rules are as wide as the table and have to reach both sides of the frame, so the table is the widest part of the legend: the
  // notes are broken to fit under it, and a sprite in one of its columns widens a table that is too narrow for them or for the drawing.
  const wide = left >= TEXT_AT_LEAST ? sum(others) + text + BESIDE : 0;
  const notesWidth = Math.max(NOTES_WIDTH, wide, sum(widths));
  const [before, after] = [noteLines(above, notesWidth), noteLines(below, notesWidth)];
  const missing = Math.max(wide, before.width, after.width) - sum(widths);
  const widened = textColumn < 0 ? columns - 1 : textColumn;
  const held = missing > 0.5 ? widths[widened]! + missing : 0;
  const rows = [
    ...(before.lines.length ? [rule(COLORS.hairline, columns)] : []),
    row(table.head.map((name): Cell => [muted(name)]), [SPACER], [SPACER], held > 0 ? widened : undefined),
    ...filled.flatMap((g, i) => [rule(i === 0 ? COLORS.muted : COLORS.hairline, columns), ...g.map((cells) => row(cells))]),
    ...(after.lines.length ? [rule(COLORS.hairline, columns)] : []),
  ];
  return [...(held > 0 ? sprite('table', 1, Math.round((held * SPRITE_SIZE) / LEGEND_SIZE)) : []), 'legend bottom', ...before.lines, `${CLEAR}${rows[0]}`, ...rows.slice(1), ...after.lines, 'endlegend'];
}
