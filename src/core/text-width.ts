// How wide a text is in Arial, the font of every diagram, in px. PlantUML measures it again when it draws, to the same result within
// a tenth of a px; this is for what has to be known before that: where a line breaks, how wide the widest box is, how wide a table is.

/** Widths of the characters from the space to the tilde, in thousandths of the font size. */
const PLAIN = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];
/** Characters beyond these that the diagrams use, plain and bold. */
const OTHERS: Readonly<Record<string, readonly [number, number]>> = {
  '\u00A0': [278, 278], '·': [333, 333], đ: [556, 611], Đ: [722, 722], '“': [333, 500], '”': [333, 500], '’': [222, 278], '–': [556, 556], '…': [1000, 1000], '«': [556, 556], '»': [556, 556],
};
/** Any other character counts as a wide letter, so that a line is rather too short than too long. */
const UNKNOWN = 700;
/** What the horn adds to ơ and ư; no other mark of Vietnamese makes a letter wider. */
const HORN = '\u031B';
const HORN_WIDTH = 105;

/** The width of one line of text. */
export function textWidth(text: string, size: number, bold = false): number {
  const letters = [...text.normalize('NFD')];
  const width = (c: string) => (bold ? BOLD : PLAIN)[c.codePointAt(0)! - 32] ?? OTHERS[c]?.[bold ? 1 : 0] ?? (c === HORN ? HORN_WIDTH : /\p{M}/u.test(c) ? 0 : UNKNOWN);
  return (size / 1000) * letters.reduce((sum, c) => sum + width(c), 0);
}

/** Items one after the other on as few lines as this width allows, broken between two of them only; an item that is wider keeps a line of its own. */
export function fillLines(items: readonly string[], between: string, width: number, widthOf: (line: string) => number): string[] {
  return items.reduce<string[]>((lines, item) => {
    const longer = `${lines.at(-1)}${between}${item}`;
    return lines.length > 0 && widthOf(longer) <= width ? [...lines.slice(0, -1), longer] : [...lines, item];
  }, []);
}

/** A text broken on words, its white space collapsed. */
export const wrapText = (text: string, width: number, size: number, bold = false): string[] =>
  fillLines(text.split(/\s+/).filter(Boolean), ' ', width, (line) => textWidth(line, size, bold));
