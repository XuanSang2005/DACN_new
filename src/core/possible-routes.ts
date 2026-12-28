// The routes a line can take between two boxes: level and upright pieces with no corner, one, two or three, from any side of the one
// to any side of the other. Each knows what its shape costs a reader. Whether it is free, and what it costs beside the other lines, is
// for line-routes.ts to say.

import { type Box, type Point, type Rect } from './svg-drawing.js';

export type Side = 'left' | 'right' | 'top' | 'bottom';
/** A place on a side of a box where a line may end: its y on the left and right side, its x on the top and bottom. */
export interface Port {
  side: Side;
  at: number;
  /** What it costs an end not to be in the middle of the side. */
  cost: number;
}
export interface Route {
  start: Port;
  end: Port;
  /** Where it turns on its way, an x and a y in turn. Its last corner follows from where it ends. */
  turns: readonly number[];
  /** What its shape costs. */
  cost: number;
}
/** The two boxes a line joins, and the area it may not leave. */
export interface Way { a: Box; b: Box; area: Rect }

const SIDES: readonly Side[] = ['bottom', 'top', 'right', 'left'];

/** All distances here are in px. From a box to the first corner of its line, and to a line that only passes by. */
export const MARGIN = 12;
/** From the corner of a box to the first port. Nearer to it a line looks as if it missed the box. */
const CORNER = 14;
/** The same for a straight line that has no other place. */
const CORNER_IF_NEEDED = 6;
/** Between two ports, between two places to turn, and between two such places of a route with three corners, which are very many. */
const STEP = { port: 12, turn: 24, turnOfThree: 72 };
/** From a box to one more place to turn, right in front of it: a step looks best at a box, not somewhere between two. */
const IN_FRONT = 14;
/** Ports tried on one side, the nearest to the other box first. A long side has many more, and they lead nowhere better. */
const PORTS = { usual: 12, ofThree: 3 };

/** What a shape costs. The unit is a tenth of a crossing (line-routes.ts). */
const COST = {
  corner: 6,
  /** Per px of way. */
  way: 0.012,
  /** For an end as far from the middle of its side as it can be. */
  offMiddle: 1,
  /** For a straight line near the corner of a box. */
  nearCorner: 8,
  /** Per px from the larger box to the corners of a step: there they leave a long piece at the smaller box, where its label can stand. */
  stepAway: 0.004,
};

const isLevel = (side: Side) => side === 'left' || side === 'right';
const middleOf = (box: Rect, side: Side) => (isLevel(side) ? (box.top + box.bottom) / 2 : (box.left + box.right) / 2);
const pointAt = (box: Rect, { side, at }: Port): Point => (isLevel(side) ? { x: box[side], y: at } : { x: at, y: box[side] });
/** Pairs of sides for a line that leaves and arrives along the same axis, or along two different ones. */
const sidePairs = (sameAxis: boolean) => SIDES.flatMap((from) => SIDES.flatMap((to) =>
  ((isLevel(from) === isLevel(to)) === sameAxis ? [[from, to] as const] : [])));

/** The part of a side a line may touch: not its corners, and of a cube only its front and the outer edge of its other two faces. */
export function sideEnds(box: Box, side: Side, corner = CORNER): [number, number] {
  const [from, to] = isLevel(side) ? [box.top, box.bottom] : [box.left, box.right];
  const isFront = side === 'left' || side === 'top';
  const [low, high] = [isFront ? from + box.depth : from, isFront ? to : to - box.depth];
  const spare = Math.min(corner, (high - low) / 3);
  return [low + spare, high - spare];
}

/** The same for a line that already touches it at `at`, which may be nearer to a corner. */
export function sideEndsAt(box: Box, side: Side, at: number): [number, number] {
  const [low, high] = sideEnds(box, side);
  return at < low || at > high ? sideEnds(box, side, CORNER_IF_NEEDED) : [low, high];
}

/** A port. How far it is from the middle counts in parts of the side: in a small box it is seen sooner. */
function portAt(box: Box, side: Side, at: number): Port {
  const [low, high] = sideEnds(box, side);
  return { side, at, cost: (COST.offMiddle * Math.abs(at - middleOf(box, side))) / Math.max(1, (high - low) / 2) };
}

/** The ports of a side: its middle and even steps from there, and its two ends, where two lines have most room between them. */
function portsOf(box: Box, side: Side): Port[] {
  const [low, high] = sideEnds(box, side);
  const middle = Math.min(high, Math.max(low, middleOf(box, side)));
  const steps = Math.floor((high - low) / 2 / STEP.port);
  const even = Array.from({ length: 2 * steps + 1 }, (_, i) => middle + (i - steps) * STEP.port);
  return [low, ...even.filter((at) => at > low && at < high), high].map((at) => portAt(box, side, at));
}

/** The ports of a side that are nearest to the other box. */
function portsToward(box: Box, side: Side, other: Box, count: number): Port[] {
  const target = middleOf(other, side);
  return portsOf(box, side).sort((p, q) => Math.abs(p.at - target) - Math.abs(q.at - target)).slice(0, count);
}

/** Where a line that leaves this side may turn: evenly over the area and in front of the two boxes, but not before it is clear of its box. */
function turnsFrom(box: Box, side: Side, { a, b, area }: Way, step: number): number[] {
  const [low, high] = isLevel(side) ? [area.left, area.right] : [area.top, area.bottom];
  const even = Array.from({ length: Math.max(0, Math.floor((high - low) / step)) + 1 }, (_, i) => low + i * step);
  const edges = [a, b].map((x) => (isLevel(side) ? [x.left, x.right] : [x.top, x.bottom]));
  const inFront = edges.flatMap(([before = 0, after = 0]) => [before - IN_FRONT, after + IN_FRONT]);
  return [...even, ...inFront].filter((at) => at >= low && at <= high && clears(box, side, at));
}

/** Whether a line that leaves this side and turns at `at` is clear of the box by then. */
const clears = (box: Rect, side: Side, at: number) => (side === 'left' || side === 'top' ? at <= box[side] - MARGIN : at >= box[side] + MARGIN);

const between = (p: number, q: number) => Math.abs(p - q);
const sizeOf = (box: Rect) => box.right - box.left + box.bottom - box.top;

/** A route with corners: one more than it has turns on its way. */
function routeOf({ a, b }: Way, start: Port, end: Port, turns: readonly number[]): Route {
  const sameAxis = isLevel(start.side) === isLevel(end.side);
  // On the axis it starts along it goes from its box over the first turn to the last corner or to the other box; on the other axis likewise.
  const [firstStop, secondStop] = sameAxis ? [b[end.side], end.at] : [end.at, b[end.side]];
  const [first = firstStop, second = secondStop] = turns;
  const length = between(a[start.side], first) + between(first, firstStop) + between(start.at, second) + between(second, secondStop);
  const away = turns.length === 1 ? between(first, sizeOf(b) > sizeOf(a) ? b[end.side] : a[start.side]) : 0;
  const cost = COST.corner * (turns.length + 1) + COST.way * length + COST.stepAway * away + start.cost + end.cost;
  return { start, end, turns, cost };
}

/** The straight routes between two boxes that stand beside or above each other. */
function straightRoutes({ a, b }: Way): Route[] {
  const opposite: [Side, Side, boolean][] = [
    ['right', 'left', a.right < b.left], ['left', 'right', b.right < a.left],
    ['bottom', 'top', a.bottom < b.top], ['top', 'bottom', b.bottom < a.top],
  ];
  return opposite.filter(([, , faces]) => faces).flatMap(([from, to]) => [CORNER, CORNER_IF_NEEDED].flatMap((corner) => {
    const [ofA, ofB] = [sideEnds(a, from, corner), sideEnds(b, to, corner)];
    const [low, high] = [Math.max(ofA[0], ofB[0]), Math.min(ofA[1], ofB[1])];
    if (low > high) return [];
    const ports = [...portsOf(a, from), ...portsOf(b, to)].map((p) => p.at).filter((at) => at >= low && at <= high);
    const shape = COST.way * Math.abs(a[from] - b[to]) + (corner === CORNER ? 0 : COST.nearCorner);
    return [...ports, (low + high) / 2].map((at): Route => {
      const [start, end] = [portAt(a, from, at), portAt(b, to, at)];
      return { start, end, turns: [], cost: shape + start.cost + end.cost };
    });
  }));
}

function routesWithOneCorner(way: Way): Route[] {
  const { a, b } = way;
  return sidePairs(false).flatMap(([from, to]) => portsToward(a, from, b, PORTS.usual).flatMap((start) => portsToward(b, to, a, PORTS.usual)
    .filter((end) => clears(a, from, end.at) && clears(b, to, start.at))
    .map((end) => routeOf(way, start, end, []))));
}

function routesWithTwoCorners(way: Way): Route[] {
  const { a, b } = way;
  return sidePairs(true).flatMap(([from, to]) => {
    const [starts, ends] = [portsToward(a, from, b, PORTS.usual), portsToward(b, to, a, PORTS.usual)];
    const pairs = starts.flatMap((start) => ends.filter((end) => Math.abs(start.at - end.at) >= MARGIN).map((end) => ({ start, end })));
    const turns = turnsFrom(a, from, way, STEP.turn).filter((at) => clears(b, to, at));
    return turns.flatMap((at) => pairs.map(({ start, end }) => routeOf(way, start, end, [at])));
  });
}

/** Routes for a line that otherwise crosses many others. */
export function routesWithThreeCorners(way: Way): Route[] {
  const { a, b } = way;
  return sidePairs(false).flatMap(([from, to]) => {
    const [starts, ends] = [portsToward(a, from, b, PORTS.ofThree), portsToward(b, to, a, PORTS.ofThree)];
    const last = turnsFrom(b, to, way, STEP.turnOfThree);
    return turnsFrom(a, from, way, STEP.turnOfThree).flatMap((first) => last.flatMap((second) =>
      starts.filter((start) => Math.abs(second - start.at) >= MARGIN).flatMap((start) =>
        ends.filter((end) => Math.abs(first - end.at) >= MARGIN).map((end) => routeOf(way, start, end, [first, second])))));
  });
}

export const possibleRoutes = (way: Way): Route[] => [...straightRoutes(way), ...routesWithOneCorner(way), ...routesWithTwoCorners(way)];

/** Its ends and corners. */
export function pointsOf({ a, b }: Way, { start, end, turns }: Route): Point[] {
  const points = [pointAt(a, start)];
  const isStraight = turns.length === 0 && isLevel(start.side) === isLevel(end.side);
  let level = isLevel(start.side);
  for (const at of isStraight ? [] : [...turns, end.at]) {
    const last = points.at(-1)!;
    points.push(level ? { x: at, y: last.y } : { x: last.x, y: at });
    level = !level;
  }
  return [...points, pointAt(b, end)];
}
