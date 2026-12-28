import { describe, expect, it } from 'vitest';
import { fitScale, intoView, MAX_FIT, MIN_START, startOffset, startScale } from './zoom';

describe('fitScale', () => {
  it('shows the whole drawing', () => {
    expect(fitScale({ w: 900, h: 450 }, { w: 1800, h: 450 })).toBe(0.5);
    expect(fitScale({ w: 900, h: 450 }, { w: 900, h: 900 })).toBe(0.5);
  });
  it('enlarges a small drawing only up to MAX_FIT', () => {
    expect(fitScale({ w: 900, h: 900 }, { w: 100, h: 100 })).toBe(MAX_FIT);
  });
  it('falls back to 1 before anything is measured', () => {
    expect(fitScale({ w: 0, h: 0 }, { w: 100, h: 100 })).toBe(1);
  });
});

describe('startScale', () => {
  it('opens a drawing that fits readably as a whole', () => {
    expect(startScale({ w: 900, h: 500 }, { w: 600, h: 400 })).toBe(1.25);
  });
  it('opens a tall drawing at the width of the frame', () => {
    // mama-crm style: fits as a whole only at 0.25, fits the width at 0.9.
    expect(startScale({ w: 900, h: 500 }, { w: 1000, h: 2000 })).toBe(0.9);
  });
  it('opens a wide drawing at the width of the frame, even below the readable scale, so no side is cut', () => {
    // A 1874 x 841 component diagram in a 980 x 390 canvas fits the width at about 0.52.
    expect(startScale({ w: 980, h: 390 }, { w: 1874, h: 841 })).toBeCloseTo(980 / 1874);
    // A 1882 x 2125 one in a 1000 x 420 canvas would fit as a whole only at 0.2.
    expect(startScale({ w: 1000, h: 420 }, { w: 1882, h: 2125 })).toBeCloseTo(1000 / 1882);
  });
  it('does not shrink a very wide drawing below MIN_START', () => {
    // A 4011 x 524 deployment diagram would fit the width at 0.22.
    expect(startScale({ w: 900, h: 440 }, { w: 4011, h: 524 })).toBe(MIN_START);
  });
  it('does not enlarge a tall, narrow drawing past its own size', () => {
    expect(startScale({ w: 1200, h: 400 }, { w: 600, h: 3000 })).toBe(1);
  });
});

describe('startOffset', () => {
  it('centres a drawing that fits', () => {
    expect(startOffset({ w: 900, h: 500 }, { w: 600, h: 400 }, 1)).toEqual({ x: 0, y: 0 });
  });
  it('shows the top of a drawing taller than the room', () => {
    // 2000 tall at 0.9 is 1800 px in a 500 px room: moved down by half the difference.
    expect(startOffset({ w: 900, h: 500 }, { w: 1000, h: 2000 }, 0.9)).toEqual({ x: 0, y: 650 });
  });
  it('shows the left of a drawing wider than the room', () => {
    expect(startOffset({ w: 900, h: 440 }, { w: 4011, h: 524 }, 0.5)).toEqual({ x: (2005.5 - 900) / 2, y: 0 });
  });
});

describe('intoView', () => {
  const area = { left: 100, right: 500, top: 50, bottom: 350 };
  const box = (left: number, top: number, w = 80, h = 40) => ({ left, top, right: left + w, bottom: top + h });
  it('leaves something in sight where it is', () => {
    expect(intoView(area, box(100, 310))).toEqual({ x: 0, y: 0 });
  });
  it('moves something out of sight just inside, from any side', () => {
    expect(intoView(area, box(600, 400))).toEqual({ x: -180, y: -90 });
    expect(intoView(area, box(20, -10))).toEqual({ x: 80, y: 60 });
  });
  it('shows the start of something larger than the area', () => {
    expect(intoView(area, box(200, 100, 900, 700))).toEqual({ x: -100, y: -50 });
  });
});
