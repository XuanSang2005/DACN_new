// Draws the lines of a diagram anew on the SVG PlantUML wrote (8-render, 13-integration, 14-deployment). Every box stays where it is.
// Every line gets level and upright pieces, its label stands beside it at a free place, and what stands on the line, ball, socket and
// arrowhead, moves along. Nothing else changes: every element keeps its group and its attributes, and the line stays the first path of
// its group, by which the checks of the steps and the web page find it.

import { placeLabels, type Spot } from './line-labels.js';
import { routeLines } from './line-routes.js';
import { areaOfDrawing, attribute, commandsOf, distance, type Drawing, inPairs, type Line, LINK, numbersIn, onward, type Point, readDrawing, union } from './svg-drawing.js';

export { readingCost } from './reading-cost.js';

/** The width of what a drawing shows, in px, for a table as wide as it (plantuml-legend.ts). */
export function drawingWidth(svg: string): number {
  const area = areaOfDrawing(readDrawing(svg));
  return area ? area.right - area.left : 0;
}

/** Radius of a corner, in px. A round corner cannot be taken for two lines that meet there. */
const ROUND = 5;
/** What the margins of an image of PlantUML differ by at most, in px. */
const MARGIN = 40;

/** Where a sign stands and which way it looks. */
interface Stand { at: Point; toward: Point }

const print = (value: number) => String(Math.round(value * 100) / 100);
const pair = ({ x, y }: Point) => `${print(x)},${print(y)}`;
const opposite = ({ x, y }: Point): Point => ({ x: -x, y: -y });
/** The way from one point to another, with the length 1. */
function direction(from: Point, to: Point): Point {
  const length = distance(from, to) || 1;
  return { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
}
const withAttribute = (tag: string, name: string, value: string) => tag.replace(new RegExp(`(\\s${name}=")[^"]*`), `$1${value}`);

/** The line through these points as path data. */
function pathThrough(points: readonly Point[]): string {
  return points.map((p, i) => {
    const [before, after] = [points[i - 1], points[i + 1]];
    if (!before || !after) return `${before ? 'L' : 'M'}${pair(p)}`;
    const radius = Math.min(ROUND, distance(before, p) / 2, distance(p, after) / 2);
    const [start, end] = [onward(p, direction(p, before), radius), onward(p, direction(p, after), radius)];
    return `L${pair(start)} C${pair(p)} ${pair(p)} ${pair(end)}`;
  }).join(' ');
}

/** Where a point of a sign comes to lie when the sign goes from one stand to another. */
function carried(p: Point, from: Stand, to: Stand): Point {
  const [dx, dy] = [p.x - from.at.x, p.y - from.at.y];
  const ahead = dx * from.toward.x + dy * from.toward.y;
  const aside = dy * from.toward.x - dx * from.toward.y;
  return { x: to.at.x + ahead * to.toward.x - aside * to.toward.y, y: to.at.y + ahead * to.toward.y + aside * to.toward.x };
}

/** An ellipse, a polygon or a path of a sign at its new place. */
function carriedElement(element: string, from: Stand, to: Stand): string {
  const move = (values: readonly number[]) => inPairs(values).map((p) => pair(carried(p, from, to)));
  if (element.startsWith('<ellipse')) {
    const centre = carried({ x: Number(attribute(element, 'cx')), y: Number(attribute(element, 'cy')) }, from, to);
    return withAttribute(withAttribute(element, 'cx', print(centre.x)), 'cy', print(centre.y));
  }
  if (element.startsWith('<polygon')) return withAttribute(element, 'points', move(numbersIn(attribute(element, 'points') ?? '')).join(','));
  const commands = commandsOf(attribute(element, 'd') ?? '').map(({ name, values }) => {
    if (name !== 'A') return `${name}${move(values).join(' ')}`;
    // Only the end of an arc is a place. Its radii and flags stay: a sign is turned, never mirrored.
    const [width, height, ...flags] = values.slice(0, 5);
    return `A${width},${height} ${flags.join(' ')} ${move(values.slice(5)).join(' ')}`;
  });
  return withAttribute(element, 'd', commands.join(' '));
}

/** Where the ball stands, and the way from it to the box that needs the interface. PlantUML draws the socket from its right hand to its left. */
function ballStand(socket: string, ball: string): Stand {
  const [start, end] = commandsOf(attribute(socket, 'd') ?? '').map(({ values }) => inPairs(values.slice(-2))[0]!);
  const right = direction(end!, start!);
  return { at: { x: Number(attribute(ball, 'cx')), y: Number(attribute(ball, 'cy')) }, toward: { x: right.y, y: -right.x } };
}

/** Where an arrowhead points. Drawn as a polygon or as an open head, its tip is the one point it goes through twice. */
function headStand(head: string): Stand {
  const points = inPairs(numbersIn(attribute(head, 'points') ?? attribute(head, 'd') ?? ''));
  const same = (p: Point, q: Point) => distance(p, q) < 0.01;
  const tip = points.find((p, i) => points.slice(i + 1).some((q) => same(p, q))) ?? points[0]!;
  const rest = points.filter((p) => !same(p, tip));
  const middle = { x: rest.reduce((sum, p) => sum + p.x, 0) / rest.length, y: rest.reduce((sum, p) => sum + p.y, 0) / rest.length };
  return { at: tip, toward: direction(middle, tip) };
}

/** The way a line runs at the place on it that is nearest to a point. */
function wayAt({ points }: Line, at: Point): Point {
  const pieces = points.slice(1).map((end, i) => {
    const start = points[i]!;
    const along = direction(start, end);
    const by = Math.min(distance(start, end), Math.max(0, (at.x - start.x) * along.x + (at.y - start.y) * along.y));
    return { along, off: distance(at, onward(start, along, by)) };
  });
  return pieces.reduce((best, piece) => (piece.off < best.off ? piece : best)).along;
}

/** The signs of a line on its new route: ball and socket at their spot, an arrowhead at the end where it was. */
function withSigns(group: string, line: Line, route: readonly Point[], spot: Spot | undefined): string {
  const ball = /<ellipse\b[^>]*>/.exec(group)?.[0];
  const socket = ball && /<path\b[^>]*\sd="[^"]*A[^>]*>/.exec(group)?.[0];
  return group.replace(/<(?:path|polygon|ellipse)\b[^>]*>/g, (element) => {
    if (ball && socket && (element === ball || element === socket)) {
      if (!spot) return element;
      const from = ballStand(socket, ball);
      const was = wayAt(line, from.at);
      const looksBack = was.x * from.toward.x + was.y * from.toward.y < 0;
      return carriedElement(element, from, { at: spot.at, toward: looksBack ? opposite(spot.along) : spot.along });
    }
    const from = headStand(element);
    const [start, second, beforeLast, end] = [route[0]!, route[1]!, route.at(-2)!, route.at(-1)!];
    const atStart = distance(from.at, line.points[0]!) < distance(from.at, line.points.at(-1)!);
    return carriedElement(element, from, atStart ? { at: start, toward: direction(second, start) } : { at: end, toward: direction(beforeLast, end) });
  });
}

/** All texts of a label moved as one block. */
function withLabel(group: string, line: Line, spot: Spot | undefined): string {
  if (!spot || !line.label) return group;
  const [dx, dy] = [spot.label.left - line.label.left, spot.label.top - line.label.top];
  return group.replace(/<text\b[^>]*>/g, (tag) =>
    withAttribute(withAttribute(tag, 'x', print(Number(attribute(tag, 'x')) + dx)), 'y', print(Number(attribute(tag, 'y')) + dy)));
}

function redrawn(group: string, line: Line, route: readonly Point[], spot: Spot | undefined): string {
  const path = /<path\b[^>]*>/.exec(group)![0];
  const [before = '', after = ''] = [group.slice(0, group.indexOf(path)), group.slice(group.indexOf(path) + path.length)];
  return withLabel(before + withAttribute(path, 'd', pathThrough(route)) + withSigns(after, line, route, spot), line, spot);
}

/** The title and the legend moved sideways to the middle of the drawing. PlantUML puts them in the middle of the image, whose margins differ. */
function centred(svg: string, drawing: Drawing): string {
  const area = areaOfDrawing(drawing);
  const frame = /<g class="legend"[^>]*>.*?(<rect\b[^>]*>)/s.exec(svg)?.[1];
  if (!area || !frame) return svg;
  const off = (area.left + area.right) / 2 - (Number(attribute(frame, 'x')) + Number(attribute(frame, 'width')) / 2);
  // Further off than a margin the legend stands beside the drawing.
  if (!(Math.abs(off) < MARGIN)) return svg;
  return svg.replace(/<g class="(?:title|legend)"[^>]*>.*?<\/g>/gs, (group) => group.replace(/(\sx=")([-\d.]+)/g, (_, name: string, x: string) => `${name}${print(Number(x) + off)}`));
}

/** The same drawing with tidy lines; as it came when it has no lines, or when it is no drawing this code understands. */
export function tidyLines(given: string): string {
  let svg = given;
  try {
    const drawing = readDrawing(given);
    svg = centred(given, drawing);
    if (drawing.lines.length === 0) return svg;
    const routes = routeLines(drawing);
    const spots = placeLabels(drawing, routes, union([...drawing.boxes, ...drawing.lines.flatMap((line) => line.label ?? [])])!);
    let index = -1;
    return svg.replace(LINK, (group: string, tag: string, body: string) => {
      index += 1;
      const route = routes[index];
      const tidy = route ? redrawn(body, drawing.lines[index]!, route, spots[index]) : body;
      // A sign without a place that can be read: this line stays as it was.
      return tidy.includes('NaN') ? group : `${tag}${tidy}</g>`;
    });
  } catch {
    // A diagram with the lines PlantUML drew is still a diagram.
    return svg;
  }
}
