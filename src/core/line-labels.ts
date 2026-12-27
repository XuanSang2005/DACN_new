// Finds the place on every line where its label cannot be taken for that of another line: beside its own line, on no box and on no
// other line. PlantUML puts a label at the middle of its line, whatever else is there. A ball stands right in front of the box that
// provides the interface, with its label beside it: like an arrowhead it shows by its place which way the line leads.

import { areaOf, distance, type Drawing, gapBetween, grown, holds, type Line, onward, wayAround, type Point, type Rect } from './svg-drawing.js';

/** Where the ball of a line and its label go. */
export interface Spot {
  /** The place on the line: the centre of the ball, and what the label stands beside. */
  at: Point;
  /** The way the line runs there, from its first box to its second. */
  along: Point;
  label: Rect;
}
interface Candidate extends Spot { ball?: Rect; cost: number }
/**
 * A part of a line without a corner and without another line across it. The label of a line without a ball is easiest to find in the
 * middle of the longest one. `after` is the way from the end of the stretch to the end of the line.
 */
interface Stretch { start: Point; along: Point; length: number; after: number }
/** A label and what decides where it goes. Lines and borders are given as flat areas, one for each straight piece. */
interface Label {
  width: number;
  height: number;
  socket: number;
  stretches: Stretch[];
  own: Rect[];
  others: Rect[];
  borders: Rect[];
  /** Boxes, names of boxes, and labels that do not move. */
  solid: Rect[];
}

/** All distances are in px. From a ball to its label, and from a label to everything else. */
const GAP = 3;
/** From a line without a ball to its label. */
const GAP_TO_LINE = 5;
/** Two labels nearer than this read as one. */
const FACING = 12;
/** Another line this near could be the one a label belongs to: beside a ball the label is plainly at its own, beside a bare line less so. */
const CLEAR = { ball: 7, line: 14 };
/** A level line that ends in front of a label, at its height, seems to lead to it from this far. */
const AHEAD = 20;
/** Between two places that are tried on a line. */
const STEP = 4;
/** From the end of a stretch to the ball. */
const BALL_TO_END = 4;
/** Lines that run through the same gap between boxes have their labels in one column. Their ends differ by no more than this. */
const SAME_GAP = 45;

/** What a place costs. Whatever hides something costs far more than what only looks a little better elsewhere. */
const COST = {
  outsideDrawing: 100,
  onBox: 60,
  onLabel: 60,
  onLine: 45,
  onBorder: 25,
  /** For another line about as near to the label as its own; less the further it is away. */
  nearLine: 15,
  /** For two labels between the same two lines: which one belongs to which is then hard to see. */
  facing: 5,
  /** For a short stretch when the line has a longer one. */
  shortStretch: 3,
  /** Per px that a ball has too little room between the ends of its stretch. */
  cramped: 4,
  /** For the left side of an upright line and the lower side of a level one: labels are looked for on the same side. */
  otherSide: 0.5,
  /** Per px from the middle of the stretch, or from the column of the labels beside it. */
  offMiddle: 0.03,
  /** Per px from a ball to the box it belongs to. */
  offBox: 0.06,
  /** For a label beside a level line that is not in the middle over its ball. */
  offBall: 0.3,
};
/** Rounds in which the labels make room for each other; on 160 stored drawings two were enough. */
const ROUNDS = 6;

const isUpright = ({ along }: { along: Point }) => Math.abs(along.y) > Math.abs(along.x);

/** The straight pieces of a line as flat areas; a slanted one, of a line that stays as it is, becomes several small ones. */
function flatPieces(points: readonly Point[]): Rect[] {
  return points.slice(1).flatMap((end, i) => {
    const start = points[i]!;
    const parts = Math.max(1, Math.ceil(Math.min(Math.abs(end.x - start.x), Math.abs(end.y - start.y)) / STEP));
    const at = (k: number): Point => ({ x: start.x + ((end.x - start.x) * k) / parts, y: start.y + ((end.y - start.y) * k) / parts });
    return Array.from({ length: parts }, (_, k) => areaOf([at(k), at(k + 1)]));
  });
}

/** The pieces of a line, cut where something runs across them. */
function stretchesOf(points: readonly Point[], across: readonly Rect[]): Stretch[] {
  const lengths = points.slice(1).map((end, i) => distance(points[i]!, end));
  return points.slice(1).flatMap((end, i) => {
    const rest = lengths.slice(i + 1).reduce((sum, l) => sum + l, 0);
    const start = points[i]!;
    const length = distance(start, end);
    const along = { x: (end.x - start.x) / length, y: (end.y - start.y) / length };
    const crossing = across.filter((r) => gapBetween(r, areaOf([start, end])) < 1);
    const cuts = crossing.map((r) => Math.abs(isUpright({ along }) ? (r.top + r.bottom) / 2 - start.y : (r.left + r.right) / 2 - start.x));
    const marks = [0, ...cuts.filter((cut) => cut < length).sort((p, q) => p - q), length];
    return marks.slice(1).map((mark, k) => ({ start: onward(start, along, marks[k]!), along, length: mark - marks[k]!, after: rest + length - mark }));
  });
}

/** From where to where a stretch goes on the axis it runs along. */
function endsOf(stretch: Stretch): [number, number] {
  const end = onward(stretch.start, stretch.along, stretch.length);
  const [p, q] = isUpright(stretch) ? [stretch.start.y, end.y] : [stretch.start.x, end.x];
  return [Math.min(p, q), Math.max(p, q)];
}

/** How far along a stretch its label is wanted: in the middle of what it has in common with the stretches through the same gap. */
function wantedAt(stretch: Stretch, neighbours: readonly Stretch[]): number {
  const [from, to] = endsOf(stretch);
  const sameGap = neighbours.filter((s) => isUpright(s) === isUpright(stretch)).map(endsOf)
    .filter(([p, q]) => Math.abs(p - from) <= SAME_GAP && Math.abs(q - to) <= SAME_GAP);
  const [low, high] = [Math.max(from, ...sameGap.map(([p]) => p)), Math.min(to, ...sameGap.map(([, q]) => q))];
  const middle = low < high ? (low + high) / 2 : (from + to) / 2;
  return Math.abs(middle - (isUpright(stretch) ? stretch.start.y : stretch.start.x));
}

/** From the middle of a line to its label. */
const awayOf = ({ socket }: Label) => (socket > 0 ? socket + GAP : GAP_TO_LINE);

/** The label right and left of an upright line, or above and below a level one; there it may also reach back from the ball, off the box. */
function besideLine(at: Point, along: Point, label: Label): { area: Rect; cost: number }[] {
  const { width, height, socket } = label;
  const away = awayOf(label);
  if (isUpright({ along })) {
    const [top, bottom] = [at.y - height / 2, at.y + height / 2];
    return [{ left: at.x + away, right: at.x + away + width, top, bottom }, { left: at.x - away - width, right: at.x - away, top, bottom }]
      .map((area, side) => ({ area, cost: side * COST.otherSide }));
  }
  const back = Math.sign(along.x) * Math.max(0, width / 2 - socket);
  return [0, ...(socket > 0 && back !== 0 ? [back] : [])].flatMap((by) => {
    const [left, right] = [at.x - by - width / 2, at.x - by + width / 2];
    return [{ left, right, top: at.y - away - height, bottom: at.y - away }, { left, right, top: at.y + away, bottom: at.y + away + height }]
      .map((area, side) => ({ area, cost: side * COST.otherSide + (by === 0 ? 0 : COST.offBall) }));
  });
}

const countNear = (area: Rect, things: readonly Rect[], gap = GAP) => things.filter((thing) => gapBetween(area, thing) < gap).length;

function costOfBall(ball: Rect, { others, solid }: Label): number {
  return COST.onLine * countNear(ball, others) + COST.onBox * countNear(ball, solid);
}

function costOfLabel(area: Rect, drawing: Rect, label: Label): number {
  const { own, others, borders, solid } = label;
  const inside = area.left >= drawing.left && area.right <= drawing.right && area.top >= drawing.top && area.bottom <= drawing.bottom;
  const beside = label.socket > 0 ? CLEAR.ball : CLEAR.line;
  const near = others.reduce((sum, line) => {
    const gap = gapBetween(area, line);
    const leadsToIt = line.top === line.bottom && line.top > area.top && line.top < area.bottom;
    const clear = leadsToIt ? AHEAD : beside;
    return sum + (gap < 1 ? COST.onLine : gap < clear ? COST.nearLine * (1 - gap / (2 * clear)) : 0);
  }, 0);
  const onBorders = countNear(area, borders) + countNear(area, own, GAP - 1);
  return (inside ? 0 : COST.outsideDrawing) + COST.onBox * countNear(area, solid) + COST.onBorder * onBorders + near;
}

/** All places for a label along its line, the cheapest first. */
function candidatesFor(label: Label, neighbours: readonly Stretch[], drawing: Rect): Candidate[] {
  const hasBall = label.socket > 0;
  const longest = Math.max(...label.stretches.map((s) => s.length));
  return label.stretches.flatMap((stretch) => {
    const { along, length } = stretch;
    const toEnd = hasBall ? label.socket + BALL_TO_END : isUpright(stretch) ? label.height / 2 + GAP : STEP;
    const keep = Math.min(toEnd, length / 2);
    const wanted = hasBall ? length - keep : Math.min(length - keep, Math.max(keep, wantedAt(stretch, neighbours)));
    const steps = Math.ceil(length / STEP);
    const even = Array.from({ length: 2 * steps + 1 }, (_, i) => wanted + (i - steps) * STEP);
    const ofStretch = hasBall ? COST.cramped * (toEnd - keep) + COST.offBox * stretch.after : COST.shortStretch * (1 - length / longest);
    return even.filter((by) => by >= keep && by <= length - keep).flatMap((by) => {
      const at = onward(stretch.start, along, by);
      const ball = hasBall ? grown(areaOf([at]), label.socket) : undefined;
      const shared = ofStretch + (hasBall ? COST.offBox : COST.offMiddle) * Math.abs(by - wanted) + (ball ? costOfBall(ball, label) : 0);
      return besideLine(at, along, label).map(({ area, cost }): Candidate => ({ at, along, label: area, ball, cost: shared + cost + costOfLabel(area, drawing, label) }));
    });
  }).sort((p, q) => p.cost - q.cost);
}

/** What the labels and balls of two lines cost each other. */
function clash(a: Candidate, b: Candidate): number {
  const [ofA, ofB] = [a, b].map((c) => [c.label, ...(c.ball ? [c.ball] : [])]) as [Rect[], Rect[]];
  const facing = gapBetween(a.label, b.label) < FACING ? COST.facing : 0;
  return facing + COST.onLabel * ofA.reduce((sum, area) => sum + countNear(area, ofB), 0);
}

/** Lets every label take its cheapest place beside the others as they stand now, until none moves. */
function settle(candidates: readonly (readonly Candidate[])[]): (Candidate | undefined)[] {
  const taken: (Candidate | undefined)[] = candidates.map(() => undefined);
  // Those with the least choice first.
  const order = candidates.flatMap((c, i) => (c.length > 0 ? [i] : [])).sort((i, j) => candidates[j]![0]!.cost - candidates[i]![0]!.cost);
  for (let round = 0; round < ROUNDS; round++) {
    let moved = false;
    for (const i of order) {
      let best: { candidate?: Candidate; cost: number } = { cost: Infinity };
      for (const candidate of candidates[i]!) {
        if (candidate.cost >= best.cost) break;
        const cost = taken.reduce((sum, other, j) => sum + (other && j !== i ? clash(candidate, other) : 0), candidate.cost);
        if (cost < best.cost) best = { candidate, cost };
      }
      moved ||= best.candidate !== taken[i];
      taken[i] = best.candidate;
    }
    if (!moved) break;
  }
  return taken;
}

/** The place of the ball and the label of every line on its route; undefined for a line with neither, or without a new route. */
export function placeLabels({ boxes, lines }: Drawing, routes: readonly (readonly Point[] | undefined)[], drawing: Rect): (Spot | undefined)[] {
  const drawn = lines.map((line, i) => flatPieces(routes[i] ?? line.points));
  const frames = boxes.filter((b) => boxes.some((x) => holds(b, x)));
  const borders = frames.flatMap((b) => flatPieces(wayAround(b)));
  const staying = lines.flatMap((line, i) => (!routes[i] && line.label ? [line.label] : []));
  const solid = [...boxes.filter((b) => !frames.includes(b)), ...frames.flatMap((b) => (b.title ? [b.title] : [])), ...staying];
  const labelOf = (line: Line, i: number): Label | undefined => {
    const route = routes[i];
    if (!route || (!line.label && !line.socket)) return undefined;
    const others = drawn.flatMap((pieces, j) => (j === i ? [] : pieces));
    const { left, top, right, bottom } = line.label ?? { left: 0, top: 0, right: 0, bottom: 0 };
    const stretches = stretchesOf(route, [...others, ...borders]);
    return { width: right - left, height: bottom - top, socket: line.socket ?? 0, stretches, own: drawn[i]!, others, borders, solid };
  };
  const labels = lines.map(labelOf);
  const longest = labels.flatMap((label) => (label ? [label.stretches.reduce((best, s) => (s.length > best.length ? s : best))] : []));
  return settle(labels.map((label) => (label ? candidatesFor(label, longest, drawing) : [])));
}
