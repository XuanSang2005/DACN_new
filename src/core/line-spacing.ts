// The last step of the routes (line-routes.ts): every line keeps its way and moves aside until the lines stand evenly between what is
// left and right of them, boxes, borders and other lines. The routes are chosen from places at fixed steps, so without this two lines
// run side by side in front of a box while the rest of the gap is empty, and three lines leave a box at three different distances.

import { MARGIN, type Side, sideEnds, sideEndsAt } from './possible-routes.js';
import { type Box, type Piece, piecesOf, type Point, type Rect, wayAround } from './svg-drawing.js';

/** A line on its route. */
export interface Track {
  a: Box;
  b: Box;
  /** The sides of the two boxes it ends at. */
  sides: readonly [Side, Side];
  points: readonly Point[];
  /** What it may not come near, its own two boxes left out: boxes and the names of frames. */
  solid: readonly Rect[];
  /** The boxes that hold one of its ends, or both. */
  frames: readonly Rect[];
  /** Whether it carries a ball, which stands at its second box. */
  ball: boolean;
  /** Whether its label is so wide that the line was given its place for the sake of it. */
  wide: boolean;
}

/** All distances are in px. A line this far from what stands beside it is far enough: it does not look for the middle of a wide gap. */
const ENOUGH = 28;
/** What a ball takes in front of its box, before the line may turn. */
export const BALL = 18;
/** Two pieces are beside each other also when the one begins this far behind the end of the other. */
const BEYOND = 8;
/** The lines come to rest when none moves further than this; they do after a few rounds. */
const REST = 0.25;
const ROUNDS = 40;

const isBeside = (p: Piece, from: number, to: number) => from < p.to + BEYOND && to > p.from - BEYOND;

/** The route with one of its pieces moved to another place; the pieces before and after it become longer or shorter. */
function withPieceAt(points: readonly Point[], k: number, at: number): Point[] {
  const { upright } = piecesOf(points)[k]!;
  return points.map((p, i) => (i !== k && i !== k + 1 ? p : upright ? { ...p, x: at } : { ...p, y: at }));
}

/** From where to where a piece may move: along the sides of its boxes, and not so far that the piece before or after it turns round. */
function limitsOf({ a, b, sides, points, ball }: Track, k: number): [number, number] {
  const last = points.length - 2;
  const { upright, at } = piecesOf(points)[k]!;
  const place = (p: Point) => (upright ? p.x : p.y);
  const limits: [number, number][] = [
    ...(k === 0 ? [sideEndsAt(a, sides[0], at)] : []), ...(k === last ? [sideEndsAt(b, sides[1], at)] : []),
  ];
  const keepAway = (from: number, by: number) => limits.push(at > from ? [Math.min(at, from + by), Infinity] : [-Infinity, Math.max(at, from - by)]);
  if (k > 0) keepAway(place(points[k - 1]!), MARGIN);
  if (k < last) keepAway(place(points[k + 2]!), k + 1 === last && ball ? MARGIN + BALL : MARGIN);
  return [Math.max(...limits.map(([low]) => low)), Math.min(...limits.map(([, high]) => high))];
}

/** Where a piece stands evenly between its neighbours. */
function evenPlace(track: Track, k: number, others: readonly Piece[]): number {
  const { a, b, sides, points, solid, frames, ball, wide } = track;
  const last = points.length - 2;
  const piece = piecesOf(points)[k]!;
  const sidesOf = (r: Rect): Piece[] => piecesOf(wayAround(r)).filter((p) => p.upright === piece.upright);
  const isEnd = k === 0 || k === last;
  const beside = [
    ...[...solid, ...frames, ...(k === 0 ? [] : [a]), ...(k === last ? [] : [b])].flatMap(sidesOf), ...others.filter((p) => p.upright === piece.upright),
  ].filter((p) => isBeside(piece, p.from, p.to)).map((p) => p.at);
  // Along the side of a box a line stands between its corners.
  const corners = [...(k === 0 ? sideEnds(a, sides[0], 0) : []), ...(k === last ? sideEnds(b, sides[1], 0) : [])];
  const before = Math.max(...[...beside, ...corners].filter((at) => at < piece.at));
  const after = Math.min(...[...beside, ...corners].filter((at) => at > piece.at));
  // The ball needs its room in front of the second box.
  const taken = ball && k === last - 1 ? BALL : 0;
  const box = b[sides[1]];
  const [low, high] = [before + (before === box ? taken : 0), after - (after === box ? taken : 0)];
  const middle = (low + high) / 2;
  if ((isEnd && !wide) || high - low <= 2 * ENOUGH) return middle;
  return Math.min(high - ENOUGH, Math.max(low + ENOUGH, piece.at));
}

/** What a route of the line at this index costs beside the other lines as they run now, Infinity when a box is in its way. */
export type CostBeside = (index: number, now: readonly (readonly Point[])[]) => (points: readonly Point[]) => number;

/** The points of every line after they made room for each other. No line moves to a place that costs more. */
export function spread(tracks: readonly Track[], costBeside: CostBeside): (readonly Point[])[] {
  const now = tracks.map((t) => t.points);
  for (let round = 0; round < ROUNDS; round++) {
    let furthest = 0;
    tracks.forEach((given, i) => {
      const others = now.flatMap((points, j) => (j === i ? [] : piecesOf(points)));
      const costOf = costBeside(i, now);
      for (let k = 0; k < given.points.length - 1; k++) {
        const track = { ...given, points: now[i]! };
        const { at } = piecesOf(track.points)[k]!;
        const [low, high] = limitsOf(track, k);
        const wanted = Math.min(high, Math.max(low, evenPlace(track, k, others)));
        if (!Number.isFinite(wanted) || Math.abs(wanted - at) < REST) continue;
        const cost = costOf(track.points);
        const better = [wanted, (at + wanted) / 2].map((place) => withPieceAt(track.points, k, place)).find((points) => costOf(points) <= cost);
        if (!better) continue;
        now[i] = better;
        furthest = Math.max(furthest, Math.abs(wanted - at));
      }
    });
    if (furthest < REST) break;
  }
  return now;
}
