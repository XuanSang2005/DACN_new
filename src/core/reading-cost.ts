// How hard a drawing is to read, as one number: what gets in the way of a reader who follows a line from box to box and looks for its
// label, counted on the finished SVG. The unit is one crossing of two lines. It has no meaning of its own; it says which of several
// drawings of the same model is the easiest one (8-render draws a model with several orders of its components).

import { areaOf, corners, distance, type Drawing, gapBetween, grown, type Line, overlap, type Point, readDrawing, type Rect } from './svg-drawing.js';

interface Segment { from: Point; to: Point }

/** What each trouble costs, by judgement. Twice or half as much for one of them changed the choice for at most 4 of 30 stored runs. */
const COST = {
  crossing: 1,
  /** A label with a line through it. */
  labelOnLine: 1.5,
  /** A label with another line about as near as its own: it could belong to either. */
  labelUnclear: 1.5,
  labelOnLabel: 3,
  labelOnBox: 3,
  lineThroughBox: 5,
  corner: 0.25,
  /** Per px that two lines run on top of each other, or side by side. */
  onTop: 0.03,
  sideBySide: 0.005,
  /** Per px of line: way to follow, and size of the drawing. */
  way: 0.001,
  /** Per part by which the drawing is larger than the page: a page has to shrink it, and its text with it. */
  overPage: 15,
};
/** What a page shows without shrinking it, in px. */
const PAGE = { width: 1200, height: 900 };
/** In px. Lines nearer than this lie on top of each other, or side by side. */
const APART = { onTop: 1.6, sideBySide: 7 };
/** In px. Shorter than this it is a corner or an end two lines share. */
const SHARED = { onTop: 12, sideBySide: 40 };
/** In px. Another line has to be this much further from a label than its own. */
const CLEARLY = 3;
/** In px. Between two places on a line at which its distance to another one is taken. */
const SAMPLE = 3;

const segmentsOf = (line: Line): Segment[] => line.points.slice(1).map((to, i) => ({ from: line.points[i]!, to }));
const lengthOf = ({ from, to }: Segment) => distance(from, to);
/** On which side of a segment a point lies, by its sign. */
const sideOf = ({ from, to }: Segment, p: Point) => (to.x - from.x) * (p.y - from.y) - (to.y - from.y) * (p.x - from.x);
const cross = (a: Segment, b: Segment) => sideOf(a, b.from) * sideOf(a, b.to) < -1e-6 && sideOf(b, a.from) * sideOf(b, a.to) < -1e-6;

function toSegment(p: Point, { from, to }: Segment): number {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const part = Math.min(1, Math.max(0, ((p.x - from.x) * dx + (p.y - from.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - from.x - part * dx, p.y - from.y - part * dy);
}

const edgesOf = (r: Rect): Segment[] => {
  const [a, b, c, d] = [{ x: r.left, y: r.top }, { x: r.right, y: r.top }, { x: r.right, y: r.bottom }, { x: r.left, y: r.bottom }];
  return [{ from: a, to: b }, { from: b, to: c }, { from: c, to: d }, { from: d, to: a }];
};
const contains = (r: Rect, p: Point) => p.x > r.left && p.x < r.right && p.y > r.top && p.y < r.bottom;
const meets = (r: Rect, s: Segment) => contains(r, s.from) || contains(r, s.to) || edgesOf(r).some((e) => cross(e, s));

/** From an area to a line, in px; 0 when the line runs through it. */
function toLine(r: Rect, segments: readonly Segment[]): number {
  const toEdge = (s: Segment, e: Segment) => Math.min(toSegment(e.from, s), toSegment(e.to, s), toSegment(s.from, e), toSegment(s.to, e));
  return Math.min(...segments.map((s) => (meets(r, s) ? 0 : Math.min(...edgesOf(r).map((e) => toEdge(s, e))))));
}

/** Length of the first line that lies on the second one, and that runs beside it. */
function besideEachOther(first: readonly Segment[], second: readonly Segment[]): { onTop: number; sideBySide: number } {
  const sum = { onTop: 0, sideBySide: 0 };
  for (const s of first) {
    const parts = Math.max(1, Math.round(lengthOf(s) / SAMPLE));
    for (let i = 0; i < parts; i++) {
      const part = (i + 0.5) / parts;
      const p = { x: s.from.x + part * (s.to.x - s.from.x), y: s.from.y + part * (s.to.y - s.from.y) };
      const apart = Math.min(...second.map((q) => toSegment(p, q)));
      if (apart < APART.onTop) sum.onTop += lengthOf(s) / parts;
      else if (apart < APART.sideBySide) sum.sideBySide += lengthOf(s) / parts;
    }
  }
  return { onTop: sum.onTop > SHARED.onTop ? sum.onTop : 0, sideBySide: sum.sideBySide > SHARED.sideBySide ? sum.sideBySide : 0 };
}

/** How often the line turns, in right angles; a round corner is a few small turns that add up to one. */
function turns(segments: readonly Segment[]): number {
  const angles = segments.map(({ from, to }) => Math.atan2(to.y - from.y, to.x - from.x));
  const turned = angles.slice(1).reduce((sum, angle, i) => {
    const by = Math.abs(angle - angles[i]!);
    return sum + Math.min(by, 2 * Math.PI - by);
  }, 0);
  return turned / (Math.PI / 2);
}

/** By what part the drawing, without its title and legend, is larger than a page. */
function overPage({ boxes, lines }: Drawing): number {
  const labels = lines.flatMap((line) => line.label ?? []);
  const { left, top, right, bottom } = areaOf([...[...boxes, ...labels].flatMap(corners), ...lines.flatMap((line) => line.points)]);
  return Math.max(0, Math.max((right - left) / PAGE.width, (bottom - top) / PAGE.height) - 1);
}

/** The lower, the easier to read. 0 for a drawing without lines. */
export function readingCost(svg: string): number {
  const drawing = readDrawing(svg);
  if (drawing.lines.length === 0) return 0;
  // A line may run through a box that holds one of its ends, and through its own two up to their edge.
  const leaves = drawing.boxes.filter((b) => !b.title);
  const lines = drawing.lines.map((line) => ({ line, segments: segmentsOf(line) }));
  let cost = COST.overPage * overPage(drawing);
  lines.forEach(({ line, segments }, i) => {
    cost += COST.way * segments.reduce((sum, s) => sum + lengthOf(s), 0) + COST.corner * turns(segments);
    const passed = leaves.filter((b) => b.id !== line.from && b.id !== line.to);
    cost += COST.lineThroughBox * passed.filter((b) => segments.some((s) => meets(grown(b, -1.5), s))).length;
    for (const other of lines.slice(i + 1)) {
      const crossings = segments.reduce((sum, s) => sum + other.segments.filter((q) => cross(s, q)).length, 0);
      const { onTop, sideBySide } = besideEachOther(segments, other.segments);
      cost += COST.crossing * crossings + COST.onTop * onTop + COST.sideBySide * sideBySide;
      if (line.label && other.line.label && overlap(line.label, other.line.label)) cost += COST.labelOnLabel;
    }
    if (!line.label) return;
    const label = grown(line.label, -0.5);
    // A label right beside its ball belongs to it, also when another line passes the two.
    const toBall = line.ball && line.socket ? gapBetween(line.label, grown(areaOf([line.ball]), line.socket)) : Infinity;
    const own = Math.min(toLine(line.label, segments), toBall);
    const others = lines.filter((_, j) => j !== i).map((l) => toLine(line.label!, l.segments));
    if ([own, ...others].some((d) => d === 0)) cost += COST.labelOnLine;
    if (others.some((d) => d < own + CLEARLY)) cost += COST.labelUnclear;
    if (leaves.some((b) => overlap(label, b))) cost += COST.labelOnBox;
  });
  return cost;
}
