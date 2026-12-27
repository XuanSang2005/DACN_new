// Gives every line of a drawing a route of level and upright pieces between its two boxes, which stay where they are. PlantUML's own
// lines bend freely or, with `linetype ortho`, take the shortest way each for itself, so they cross and run side by side without
// need. Here every line takes, of all its possible routes, the one that costs a reader least beside the other lines as they run now.
// They take turns until no line wants to change.

import { BALL, spread } from './line-spacing.js';
import { MARGIN, pointsOf, possibleRoutes, type Route, routesWithThreeCorners, type Side, type Way } from './possible-routes.js';
import { areaOf, type Box, type Drawing, grown, holds, type Line, overlap, type Piece, piecesOf, type Point, type Rect, wayAround } from './svg-drawing.js';

/** A piece of a line, and what the label of the line takes beside it, up to the next one. */
interface RoomyPiece extends Piece { room: number }
/** A route where it runs: free of boxes, with its cost there but without that of the other lines. */
interface Run { points: Point[]; pieces: RoomyPiece[]; cost: number; sides: readonly [Side, Side] }
/** What the route of one line depends on besides the other lines. */
interface Course extends Way {
  /** What it may not pass through, with the distance it keeps. */
  obstacles: Rect[];
  /** The edges of the boxes that hold one of its ends. It has to cross them, but should not run along them. */
  borders: Piece[];
  /** The size of its label with its ball and some air. */
  label: { width: number; height: number };
  /** What a label may not stand on. */
  solid: Rect[];
  /** The boxes that hold one of its ends, or both. */
  frames: Box[];
  hasBall: boolean;
}
/** A route, and what became of it once it was looked at: null when a box is in its way. */
interface Tried extends Route { run?: Run | null }
/** A line that looks for its route. */
interface Search { course: Course; routes: Tried[]; taken?: Run }
interface Choice { run?: Run; cost: number }

/** All distances are in px. Two lines side by side that are nearer than this cannot be told apart. It holds a little beyond their ends. */
const CLOSE = { apart: 12, beyond: 8 };
/** A corner this near to another line looks as if it were a branch of it. */
const TOUCH = 5;
/** From a line to its label and from the label to what stands next to it, together. */
const AIR = 8;
/** Around the name of a box that a line enters. */
const AROUND_NAME = 4;

/** What a reader pays for. A crossing is worth not quite two corners, or 830 px of way (possible-routes.ts). */
const COST = {
  crossing: 10,
  /** For two lines side by side that are too close, and for each px of them if they lie on top of each other. */
  close: 2,
  closePerPx: 0.25,
  /** Per px of two lines with too little room between them for the label of either. */
  narrow: 0.02,
  /** Per px along the edge of a box that holds one of its ends. */
  alongBorder: 0.2,
  /** For a label that has to stand on a box. */
  labelOnBox: 20,
  /** For a line that turns so near to its second box that its ball does not fit in front of it. */
  noRoomForBall: 4,
};
/** In px. A line with a wider label has its place for the sake of it; a number finds room beside a line in any case. */
const WIDE_LABEL = 70;
/** A line that pays more than this for its neighbours may take a third corner. */
const THIRD_CORNER = 25;
/** The search ends after so many rounds in any case. On 160 stored drawings it came to rest after eight at most, mostly after two. */
const ROUNDS = 12;

const withRoom = (pieces: readonly Piece[], { width, height } = { width: 0, height: 0 }): RoomyPiece[] => pieces.map((p) => ({ ...p, room: p.upright ? width : height }));

/** Whether a piece runs through an area. */
const enters = (p: Piece, r: Rect) => (p.upright
  ? p.at > r.left && p.at < r.right && p.to > r.top && p.from < r.bottom
  : p.at > r.top && p.at < r.bottom && p.to > r.left && p.from < r.right);

/** Length that two parallel pieces have beside each other. */
const shared = (p: Piece, q: Piece) => Math.min(p.to, q.to) - Math.max(p.from, q.from);

/** What two pieces of different lines cost each other. */
function clash(p: RoomyPiece, q: RoomyPiece): number {
  if (p.upright !== q.upright) {
    const meet = p.at > q.from - TOUCH && p.at < q.to + TOUCH && q.at > p.from - TOUCH && q.at < p.to + TOUCH;
    return meet ? COST.crossing : 0;
  }
  const apart = Math.abs(p.at - q.at);
  const room = Math.max(CLOSE.apart, Math.min(p.room, q.room));
  const length = shared(p, q) + CLOSE.beyond;
  if (apart >= room || length <= 0) return 0;
  const close = apart < CLOSE.apart ? COST.close + COST.closePerPx * length * (1 - apart / CLOSE.apart) : 0;
  return close + COST.narrow * length * (1 - apart / room);
}

/** Length of a line along these borders. */
function alongBorders(pieces: readonly Piece[], borders: readonly Piece[]): number {
  const near = (p: Piece, border: Piece) => p.upright === border.upright && Math.abs(p.at - border.at) < CLOSE.apart;
  return pieces.reduce((sum, p) => sum + borders.reduce((length, border) => length + (near(p, border) ? Math.max(0, shared(p, border)) : 0), 0), 0);
}

/** Whether the label finds a place beside one of the pieces that is free of boxes: in the middle of it, or halfway to one of its ends. */
function hasPlaceForLabel(pieces: readonly Piece[], { label: { width, height }, solid }: Course): boolean {
  return pieces.some((p) => [0.5, 0.25, 0.75].some((part) => {
    const middle = p.from + part * (p.to - p.from);
    const around: Rect = p.upright
      ? { left: p.at - width, right: p.at + width, top: middle - height / 2, bottom: middle + height / 2 }
      : { left: middle - width / 2, right: middle + width / 2, top: p.at - height, bottom: p.at + height };
    const [before, after] = p.upright
      ? [{ ...around, right: p.at }, { ...around, left: p.at }]
      : [{ ...around, bottom: p.at }, { ...around, top: p.at }];
    return !solid.some((box) => overlap(box, before)) || !solid.some((box) => overlap(box, after));
  }));
}

/** Whether no box is in the way of these pieces. Of its own two boxes only the ends of a line may come near. */
function isFree(course: Course, pieces: readonly Piece[]): boolean {
  const [a, b] = [grown(course.a, MARGIN - 1), grown(course.b, MARGIN - 1)];
  const last = pieces.length - 1;
  return !pieces.some((p, i) => course.obstacles.some((o) => enters(p, o)) || (i > 0 && enters(p, a)) || (i < last && enters(p, b)));
}

/** What a line pays for where it runs, without the other lines: along the edge of a frame, and for a ball without room. */
function costOfPlace({ borders, hasBall }: Course, pieces: readonly Piece[]): number {
  const last = pieces.at(-1)!;
  return COST.alongBorder * alongBorders(pieces, borders) + (hasBall && last.to - last.from < MARGIN + BALL ? COST.noRoomForBall : 0);
}

/** The route where it runs, or null when a box is in the way. */
function runOf(course: Course, route: Route): Run | null {
  const points = pointsOf(course, route);
  const pieces = withRoom(piecesOf(points), course.label);
  if (!isFree(course, pieces)) return null;
  const cost = route.cost + costOfPlace(course, pieces) + (hasPlaceForLabel(pieces, course) ? 0 : COST.labelOnBox);
  return { points, pieces, cost, sides: [route.start.side, route.end.side] };
}

/** What the line has to mind on its way, or undefined when it cannot be drawn anew: an end is unknown, or stands in the other one. */
function courseOf(line: Line, boxes: readonly Box[], whole: Rect): Course | undefined {
  const [a, b] = [boxes.find((x) => x.id === line.from), boxes.find((x) => x.id === line.to)];
  if (!a || !b || a === b || holds(a, b) || holds(b, a) || line.points.length < 2) return undefined;
  const holders = boxes.filter((x) => holds(x, a) || holds(x, b));
  const ofBoth = holders.filter((x) => holds(x, a) && holds(x, b));
  const innermost = ofBoth.reduce<Box | undefined>((best, x) => (best && best.path.length > x.path.length ? best : x), undefined);
  const inTheWay = boxes.filter((x) => x !== a && x !== b && !holders.includes(x) && !holds(a, x) && !holds(b, x));
  const { left, top, right, bottom } = line.label ?? { left: 0, top: 0, right: 0, bottom: 0 };
  const besideLine = (line.socket ?? 0) + AIR;
  return {
    a, b,
    area: innermost ? grown(innermost, -MARGIN) : whole,
    obstacles: [...inTheWay.map((x) => grown(x, MARGIN)), ...holders.flatMap((x) => (x.title ? [grown(x.title, AROUND_NAME)] : []))],
    borders: holders.filter((x) => !ofBoth.includes(x)).flatMap((x) => piecesOf(wayAround(x))),
    label: { width: right - left + besideLine, height: bottom - top + besideLine },
    solid: [a, b, ...inTheWay],
    frames: holders,
    hasBall: line.socket !== undefined,
  };
}

/** The best route of a line beside the other lines as they run now. */
function choose({ course, routes }: Search, others: readonly RoomyPiece[]): Choice {
  let best: Choice = { cost: Infinity };
  for (const route of routes) {
    if (route.cost >= best.cost) break; // the shapes of all that follow cost more already
    if (route.run === undefined) route.run = runOf(course, route);
    if (!route.run) continue;
    let { cost } = route.run;
    for (const p of route.run.pieces) for (const q of others) if (cost < best.cost) cost += clash(p, q);
    if (cost < best.cost) best = { run: route.run, cost };
  }
  return best;
}

const byCost = (p: Route, q: Route) => p.cost - q.cost;

/** Lets the lines choose in turns until none wants to change. */
function settle(searches: readonly Search[], othersOf: (search: Search) => RoomyPiece[]): void {
  for (let round = 0; round < ROUNDS; round++) {
    let changed = false;
    for (const search of searches) {
      const { run } = choose(search, othersOf(search));
      changed ||= run !== search.taken;
      search.taken = run;
    }
    if (!changed) return;
  }
}

/** The points of these lines once each stands evenly between its neighbours (line-spacing.ts). */
function spacedOut(lines: readonly { course: Course; taken: Run }[]): (readonly Point[])[] {
  const tracks = lines.map(({ course, taken }) => ({
    a: course.a, b: course.b, sides: taken.sides, points: taken.points, frames: course.frames, ball: course.hasBall, wide: course.label.width > WIDE_LABEL,
    solid: [...course.solid.filter((r) => r !== course.a && r !== course.b), ...course.frames.flatMap((f) => (f.title ? [f.title] : []))],
  }));
  return spread(tracks, (index, now) => {
    const { course } = lines[index]!;
    const others = now.flatMap((points, j) => (j === index ? [] : withRoom(piecesOf(points))));
    return (points) => {
      const pieces = withRoom(piecesOf(points));
      if (!isFree(course, pieces)) return Infinity;
      return costOfPlace(course, pieces) + others.reduce((sum, q) => sum + pieces.reduce((all, p) => all + clash(p, q), 0), 0);
    };
  });
}

/** The ends and corners of every line, in the order of the drawing; undefined for a line that has to stay as it is. */
export function routeLines({ boxes, lines }: Drawing): (Point[] | undefined)[] {
  const whole = areaOf([...boxes.flatMap(wayAround), ...lines.flatMap((l) => l.points)]);
  const all = lines.map((line): Search | undefined => {
    const course = courseOf(line, boxes, whole);
    return course && { course, routes: possibleRoutes(course).sort(byCost) };
  });
  // The plainest first: what they take is what the others have to go around.
  const searches = all.filter((s) => s !== undefined).sort((s, t) => (s.routes[0]?.cost ?? 0) - (t.routes[0]?.cost ?? 0));
  const othersOf = (search: Search) => searches.flatMap((s) => (s === search || !s.taken ? [] : s.taken.pieces));
  settle(searches, othersOf);
  const crowded = searches.filter((search) => {
    const { run, cost } = choose(search, othersOf(search));
    return !run || cost - run.cost > THIRD_CORNER;
  });
  for (const search of crowded) search.routes = [...search.routes, ...routesWithThreeCorners(search.course)].sort(byCost);
  if (crowded.length > 0) settle(searches, othersOf);
  const taken = all.filter((s) => s?.taken !== undefined) as (Search & { taken: Run })[];
  const even = spacedOut(taken);
  return all.map((search) => {
    const index = taken.findIndex((t) => t === search);
    return index < 0 ? undefined : [...even[index]!];
  });
}
