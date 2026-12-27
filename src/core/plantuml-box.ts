import { escapeText } from './plantuml.js';
import { bold, sprite, tint } from './creole.js';
import { COLORS } from './plantuml-colors.js';
import { textWidth, wrapText } from './text-width.js';

// The text in the box of a component, the same in the component diagram (8-render) and in the system diagram (13-integration).

/** Font sizes of the name and of the line above it, and the height of a line of text as a part of its size. */
const SIZE = { name: 13, above: 11 };
const LINE_HEIGHT = 1.15;
/** What a line of a name may take, in px: usually, and at most where a name would need more than two lines otherwise. */
const NAME_WIDTH = { usual: 130, most: 175 };
/** PlantUML leaves more room above the text of a component than below it; this much air under the name puts it in the middle. */
const BALANCE = 7;

const nameWidth = (text: string) => textWidth(text, SIZE.name, true);

/** A name on as few lines as this width allows, and those as even as can be, so that no word is left alone on the last one. */
function evenLines(name: string, width: number): string[] {
  const within = (limit: number) => wrapText(name, limit, SIZE.name, true);
  const needed = within(width).length;
  let limit = Math.floor(width);
  while (limit > 0 && within(limit - 1).length === needed) limit -= 1;
  return within(limit);
}

/** What stands in the box of a component: its name, and in small above it what kind of component it is or what there is to know about it. */
export interface BoxText { name: string; above?: string }

/** The labels of the components of one drawing, in the same order, and the settings that give all boxes one size. */
export function componentBoxes(texts: readonly BoxText[]): { labels: string[]; skin: string[] } {
  let limit = NAME_WIDTH.usual;
  while (limit < NAME_WIDTH.most && texts.some(({ name }) => evenLines(name, limit).length > 2)) limit += 5;
  const names = texts.map(({ name }) => evenLines(name, limit));
  const width = Math.max(0, ...texts.map(({ above }) => textWidth(above ?? '', SIZE.above)), ...names.flat().map(nameWidth));
  const heights = texts.map(({ above }, i) => LINE_HEIGHT * (names[i]!.length * SIZE.name + (above ? SIZE.above : 0)));
  const height = Math.max(0, ...heights);
  const airs = new Set<number>();
  const air = (px: number) => {
    if (px > 0) airs.add(px);
    return px > 0 ? [`<$air${px}>`] : [];
  };
  const labels = texts.map(({ above }, i) => {
    const spare = Math.round(height - heights[i]!);
    const top = Math.floor(spare / 2);
    return [
      ...air(top), ...(above ? [`<size:${SIZE.above}>${tint(COLORS.muted, above)}</size>`] : []),
      ...names[i]!.map((line) => bold(escapeText(line))), ...air(spare - top + BALANCE),
    ].join('\\n');
  });
  const sprites = [...airs].sort((p, q) => p - q).flatMap((px) => sprite(`air${px}`, px));
  return { labels, skin: [...sprites, '<style>', `component { MinimumWidth ${Math.ceil(width) + 1} }`, '</style>'] };
}
