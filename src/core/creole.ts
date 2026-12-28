// Creole, the markup in the texts of PlantUML: the parts every generated diagram uses, and how wide a line of it is once it is drawn.

import { COLORS } from './plantuml-colors.js';
import { textWidth } from './text-width.js';

export const tint = (color: string, creole: string) => `<color:${color}>${creole}</color>`;
export const bold = (creole: string) => `<b>${creole}</b>`;
/** A line in one colour. Words in it that have a colour of their own keep it: PlantUML cannot nest colours. */
export const paint = (color: string, creole: string) => creole.split(/(<color:[^>]*>.*?<\/color>)/).filter(Boolean)
  .map((part) => (part.startsWith('<color:') ? part : tint(color, part))).join('');
/** Text that steps back: column names, sources, notes. */
export const muted = (creole: string) => paint(COLORS.muted, creole);

/** PlantUML draws a sprite as it is declared in a text of this size, and in proportion in a larger or smaller one. */
export const SPRITE_SIZE = 13;
/** A transparent picture that holds a line of a label this many px high open, and this many px wide. `runPlantUml` takes it out of the SVG. */
export const sprite = (name: string, height: number, width = 1) => [`sprite $${name} [${width}x${height}/16] {`, ...Array<string>(height).fill('0'.repeat(width)), '}'];
/** Beside a text, so that it does not touch what it stands next to. PlantUML drops a plain space there; this one is taken out of the SVG. */
export const AIR = '<U+00A0>';

/** The width of one line in px, at a font size for the words that have none of their own. */
export function creoleWidth(creole: string, size: number): number {
  let [width, isBold, now] = [0, false, size];
  for (const [part] of creole.matchAll(/<U\+[0-9A-F]+>|<[^>]*>|[^<]+/gi)) {
    if (/^<\/?b>$/i.test(part)) isBold = part === '<b>';
    else if (part.startsWith('<size:')) now = Number(/\d+/.exec(part)![0]);
    else if (part === '</size>') now = size;
    else if (/^<U\+/i.test(part)) width += textWidth(String.fromCodePoint(parseInt(part.slice(3, -1), 16)), now, isBold);
    else if (!part.startsWith('<')) width += textWidth(part, now, isBold);
  }
  return width;
}
