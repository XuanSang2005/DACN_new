// How large a drawing is shown in a frame. A scale is CSS pixels per drawing unit: 1 is the size
// PlantUML drew it at, where its text is 13-14 px.

export interface Size { w: number; h: number }
/** A pan in pixels away from the drawing centred in the room. */
export interface Offset { x: number; y: number }

/** Below this scale PlantUML's 13 px labels drop under about 10 px and stop being readable. */
export const READABLE = 0.8;
/** A wide drawing opens at the width of the frame, but not below this: its labels would be specks. */
export const MIN_START = 0.5;
/** A small drawing is enlarged to fill the frame, but not beyond this. */
export const MAX_FIT = 1.7;
export const MIN_SCALE = 0.05;
export const MAX_SCALE = 4;

export const clampScale = (scale: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/** The scale that shows the whole drawing inside `room`. */
export function fitScale(room: Size, drawing: Size): number {
  if (room.w <= 0 || room.h <= 0 || drawing.w <= 0 || drawing.h <= 0) return 1;
  return clampScale(Math.min(room.w / drawing.w, room.h / drawing.h, MAX_FIT));
}

/**
 * The scale a drawing opens at. The whole drawing when that is readable; otherwise as wide as the
 * frame, so neither side is cut, but never above 1 (it is not enlarged past the size it was drawn
 * at) and never below MIN_START (a very wide drawing then opens on its left part).
 */
export function startScale(room: Size, drawing: Size): number {
  const fit = fitScale(room, drawing);
  if (fit >= READABLE) return fit;
  if (drawing.w <= 0) return fit;
  return clampScale(Math.min(1, Math.max(MIN_START, room.w / drawing.w)));
}

/**
 * Where a drawing opens at `scale`: centred along a side it fits in; along a side it is longer
 * than the room, with its start (top, left) at the start of the room. So no view cuts both ends.
 */
export function startOffset(room: Size, drawing: Size, scale: number): Offset {
  const along = (space: number, shown: number) => (shown > space ? (shown - space) / 2 : 0);
  return { x: along(room.w, drawing.w * scale), y: along(room.h, drawing.h * scale) };
}

/** The edges of something on screen, in CSS pixels. */
export interface Edges { left: number; right: number; top: number; bottom: number }

/** How far to move `child` so that it lies inside `area`: not at all when it does, and its start (top, left) wins when it is larger. */
export function intoView(area: Edges, child: Edges): Offset {
  const along = (from: number, to: number, start: number, end: number) =>
    (start < from ? from - start : end > to ? Math.max(from - start, to - end) : 0);
  return { x: along(area.left, area.right, child.left, child.right), y: along(area.top, area.bottom, child.top, child.bottom) };
}
