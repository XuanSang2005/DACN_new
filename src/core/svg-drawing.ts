// What a drawing shows, read from the SVG PlantUML wrote (and plantuml-svg.ts touched up): its boxes, its lines and their labels, as
// numbers. tidy-lines.ts draws the lines anew from it, reading-cost.ts says how hard a drawing is to read. PlantUML puts every box
// into a group of the class `entity`, every box that holds others into a `cluster`, and every line with its signs into a `link`.

export interface Point { x: number; y: number }
/** An area of the drawing, in px. */
export interface Rect { left: number; top: number; right: number; bottom: number }

export interface Box extends Rect {
  id: string;
  /** Its name behind those of the boxes it stands in, joined with dots. */
  path: string;
  /** A cube shows its top and its right side too, this many px of them; 0 for a flat box. */
  depth: number;
  /** Where the name of a box that can hold others stands. */
  title?: Rect;
}

export interface Line {
  /** Ids of the two boxes it joins, in the order of its points. With a ball and socket the first one needs what the second one provides. */
  from: string;
  to: string;
  /** None when a part of the line has no place this code can read. */
  points: Point[];
  /** The area of all its texts together. */
  label?: Rect;
  /** Radius of the socket and centre of the ball, when the line carries them. */
  socket?: number;
  ball?: Point;
}

export interface Drawing { boxes: Box[]; lines: Line[] }

/** The group of a line: its opening tag and what is in it. The first path in it is the line itself. */
export const LINK = /(<g class="link"[^>]*>)(.*?)<\/g>/gs;
const BOX = /(<g class="(?:entity|cluster)"[^>]*>)(.*?)<\/g>/gs;

/** Straight pieces a curve is read as. */
const CURVE_PIECES = 12;
/** What part of its font size a text reaches above and below the line it is written on, and how wide a letter is on average. */
const TEXT = { above: 0.74, below: 0.2, letter: 0.56 };
/** In px. Two points nearer than this are one; Graphviz repeats the ends of its curves. */
const SAME_POINT = 0.5;

export const attribute = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
const numberOf = (tag: string, name: string): number => Number(attribute(tag, name) ?? NaN);
export const numbersIn = (text: string): number[] => (text.match(/-?\d*\.?\d+(?:e-?\d+)?/gi) ?? []).map(Number);
/** Coordinates in the order x, y, x, y, … as points. */
export const inPairs = (values: readonly number[]): Point[] =>
  Array.from({ length: Math.floor(values.length / 2) }, (_, i) => ({ x: values[2 * i]!, y: values[2 * i + 1]! }));

export const distance = (p: Point, q: Point): number => Math.hypot(p.x - q.x, p.y - q.y);
/** The point this far from another one, along a direction with the length 1. */
export const onward = (p: Point, along: Point, by: number): Point => ({ x: p.x + along.x * by, y: p.y + along.y * by });
export const areaOf = (points: readonly Point[]): Rect => ({
  left: Math.min(...points.map((p) => p.x)),
  top: Math.min(...points.map((p) => p.y)),
  right: Math.max(...points.map((p) => p.x)),
  bottom: Math.max(...points.map((p) => p.y)),
});
/** Its top left and its bottom right corner. */
export const corners = (r: Rect): Point[] => [{ x: r.left, y: r.top }, { x: r.right, y: r.bottom }];
export const union = (areas: readonly Rect[]): Rect | undefined => (areas.length === 0 ? undefined : areaOf(areas.flatMap(corners)));
/** A straight part of a line: at x = `at` when it is upright, at y = `at` when it is level, between two places on the other axis. */
export interface Piece { upright: boolean; at: number; from: number; to: number }
/** The parts of a line of level and upright pieces. */
export const piecesOf = (points: readonly Point[]): Piece[] => points.slice(1).map((q, i) => {
  const p = points[i]!;
  return p.x === q.x
    ? { upright: true, at: p.x, from: Math.min(p.y, q.y), to: Math.max(p.y, q.y) }
    : { upright: false, at: p.y, from: Math.min(p.x, q.x), to: Math.max(p.x, q.x) };
});
/** Once around an area, back to where it starts. */
export const wayAround = ({ left, top, right, bottom }: Rect): Point[] => [
  { x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }, { x: left, y: top },
];
export const grown = (r: Rect, by: number): Rect => ({ left: r.left - by, top: r.top - by, right: r.right + by, bottom: r.bottom + by });
/** Between two areas; 0 when they touch. */
export const gapBetween = (a: Rect, b: Rect): number =>
  Math.hypot(Math.max(a.left - b.right, b.left - a.right, 0), Math.max(a.top - b.bottom, b.top - a.bottom, 0));
export const overlap = (a: Rect, b: Rect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
/** Whether the second box stands in the first one: its path then starts with the other's. */
export const holds = (outer: Box, inner: Box): boolean => inner.path.startsWith(`${outer.path}.`);

/** The commands of an SVG path with their numbers. PlantUML writes M, L, C and A only, with absolute coordinates. */
export const commandsOf = (d: string): { name: string; values: number[] }[] =>
  [...d.matchAll(/([a-df-z])([^a-df-z]*)/gi)].map((m) => ({ name: m[1]!.toUpperCase(), values: numbersIn(m[2]!) }));

function curvePoints(from: Point, a: Point, b: Point, to: Point): Point[] {
  // Graphviz writes a straight line as a curve too; its two inner points then lie on it.
  const offLine = (p: Point) => Math.abs((p.x - from.x) * (to.y - from.y) - (p.y - from.y) * (to.x - from.x)) / (distance(from, to) || 1);
  if (offLine(a) < SAME_POINT && offLine(b) < SAME_POINT) return [to];
  return Array.from({ length: CURVE_PIECES }, (_, i) => {
    const t = (i + 1) / CURVE_PIECES;
    const [start, first, second, end] = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t ** 2, t ** 3];
    return { x: start * from.x + first * a.x + second * b.x + end * to.x, y: start * from.y + first * a.y + second * b.y + end * to.y };
  });
}

/** The points a path goes through; a curve becomes a few short straight pieces. */
export function pathPoints(d: string): Point[] {
  const points: Point[] = [];
  for (const { name, values } of commandsOf(d)) {
    // Of an arc only its end counts: the five numbers before it are its radii and flags.
    const stops = inPairs(name === 'A' ? values.slice(5) : values);
    if (name !== 'C') points.push(...stops);
    else {
      for (let i = 0; i + 2 < stops.length; i += 3) {
        const [first, second, end] = [stops[i]!, stops[i + 1]!, stops[i + 2]!];
        points.push(...curvePoints(points.at(-1) ?? first, first, second, end));
      }
    }
  }
  return points.filter((p, i) => i === 0 || distance(p, points[i - 1]!) > SAME_POINT);
}

function textAreas(group: string): Rect[] {
  return [...group.matchAll(/(<text\b[^>]*>)([^<]*)<\/text>/g)].map(([, tag = '', text = '']) => {
    const [x, y, size] = [numberOf(tag, 'x'), numberOf(tag, 'y'), Number(attribute(tag, 'font-size') ?? 13)];
    // PlantUML gives no length to a text of a single letter.
    const width = Number(attribute(tag, 'textLength') ?? text.length * size * TEXT.letter);
    return { left: x, top: y - TEXT.above * size, right: x + width, bottom: y + TEXT.below * size };
  });
}

/** The corners of the first shape in a group, which is the outline of its box. */
function outlineOf(shape: string): Point[] {
  if (shape.startsWith('<polygon')) return inPairs(numbersIn(attribute(shape, 'points') ?? ''));
  if (shape.startsWith('<path')) return pathPoints(attribute(shape, 'd') ?? '');
  const [x, y] = [numberOf(shape, 'x'), numberOf(shape, 'y')];
  return [{ x, y }, { x: x + numberOf(shape, 'width'), y: y + numberOf(shape, 'height') }];
}

function readBox(tag: string, group: string): Box {
  const shape = /<(?:rect|polygon|path)\b[^>]*>/.exec(group)?.[0] ?? '';
  const outline = outlineOf(shape);
  const area = areaOf(outline);
  const canHoldOthers = tag.includes('class="cluster"');
  // The name of a package stands in a tab on top of it; its upper edge is the line under the tab.
  const underTab = canHoldOthers && shape.startsWith('<path') ? /<line\b[^>]*>/.exec(group)?.[0] : undefined;
  return {
    ...area,
    top: underTab ? numberOf(underTab, 'y1') : area.top,
    id: attribute(tag, 'id') ?? '',
    path: attribute(tag, 'data-qualified-name') ?? '',
    // PlantUML starts the outline of a cube at the top left corner of its front.
    depth: shape.startsWith('<polygon') ? (outline[0]?.y ?? NaN) - area.top : 0,
    title: canHoldOthers ? union(textAreas(group)) : undefined,
  };
}

function readLine(tag: string, group: string): Line {
  const line = /<path\b[^>]*>/.exec(group)?.[0] ?? '';
  const [points, label] = [pathPoints(attribute(line, 'd') ?? ''), union(textAreas(group))];
  const isKnown = [...points, ...(label ? corners(label) : [])].every(({ x, y }) => Number.isFinite(x + y));
  const ball = /<ellipse\b[^>]*>/.exec(group)?.[0];
  const socket = ball && /<path\b[^>]*\sd="[^"]*A([\d.]+)/.exec(group.replace(line, ''))?.[1];
  return {
    from: attribute(tag, 'data-entity-1') ?? '',
    to: attribute(tag, 'data-entity-2') ?? '',
    points: isKnown ? points : [],
    label: isKnown ? label : undefined,
    ...(ball && socket ? { socket: Number(socket), ball: { x: numberOf(ball, 'cx'), y: numberOf(ball, 'cy') } } : {}),
  };
}

/** The area of what a drawing shows, without its title and its legend; undefined when it shows nothing. */
export const areaOfDrawing = ({ boxes, lines }: Drawing): Rect | undefined =>
  union([...boxes, ...lines.flatMap((line) => [...(line.points.length ? [areaOf(line.points)] : []), ...(line.label ? [line.label] : [])])]);

export function readDrawing(svg: string): Drawing {
  return {
    boxes: [...svg.matchAll(BOX)].map((m) => readBox(m[1]!, m[2]!)).filter((b) => Number.isFinite(b.right - b.left + b.bottom - b.top)),
    lines: [...svg.matchAll(LINK)].map((m) => readLine(m[1]!, m[2]!)),
  };
}
