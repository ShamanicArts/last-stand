// `lab village --only curbsShownAgain`: the square's curbs (`curbs` in village.ts), hidden and shown again, are drawn
// again in the frame after. `lab shimmer` once kept them out of what it hides, taken for never drawn again once hidden
// and shown; with each read a frame after its switch (the engine shows a mesh's `visible` a frame late:
// `settledFrame`) they come back like every other part, and this holds them to it. By noon from above, over the
// square, every frame drawn at one moment: the curbs' own pixels (the frame with them against the frame without, any
// that differ by `CURB_LEAST`), at least `LEAST_CURB` of them, and in each of `CYCLES` hides and shows the frame
// after the show as it was before the first hide, within `MOST_OFF` of their pixels. `canary` leaves them hidden in
// the last cycle, which must be caught.
import type { Lab, Pictured } from './lab';
import { G } from '../../../src/state';
import { holdHour } from '../../../src/game/clock';
import { drawFrame, pixelLight, type Canvas, type CanvasBox } from './light';
import { viewBy } from './villageHallCull';
import type { Mesh } from './sceneApi.ts';

/** the frames given to settle after a move */
const SETTLE = 15;
/** how far a pixel's light may differ for it to count as the curbs' (shares of white) */
const CURB_LEAST = 0.01;
/** the fewest of the curbs' pixels the view must hold, or it measured nothing */
const LEAST_CURB = 400;
/** the most of the curbs' pixels that may differ once they're shown again */
const MOST_OFF = 0.02;
/** the times they're hidden and shown again */
const CYCLES = 20;
/** a frame read only to be drawn: the engine shows a mesh's `visible` a frame late */
const UNREAD: CanvasBox = { left: 0, bottom: 0, width: 1, height: 1 };

/** What the check found, as the village's checks report it. */
interface Checked { lines: string[]; problems: string[]; caught: boolean | null; moments: Pictured[] }

/** The frame after one drawn and left unread: drawn as the engine shows what's hidden or shown now. */
function settledFrame(lab: Lab): Canvas {
  drawFrame(lab, UNREAD);
  return drawFrame(lab);
}

/** The pixels at which two frames of one size differ in light by more than `least`. */
function differing(one: Canvas, other: Canvas, least: number): number[] {
  const found: number[] = [];
  for (let at = 0; at < one.pixels.length; at += 4) {
    if (Math.abs(pixelLight(one, at) - pixelLight(other, at)) > least) found.push(at);
  }
  return found;
}

/** The village's curbs, the one mesh by their name. */
function curbsMesh(): Mesh {
  const found = G.scene.getObjectByName('curbs') as Mesh | undefined;
  if (!found?.isMesh) throw new Error('lab: village: no curbs mesh in the scene');
  return found;
}

/** The share of `theirs` (pixels) at which `frame` differs from `before`. */
function shareOff(before: Canvas, frame: Canvas, theirs: number[]): number {
  if (!theirs.length) return 0;
  const off = new Set(differing(before, frame, CURB_LEAST));
  return theirs.filter((at) => off.has(at)).length / theirs.length;
}

/** The curbs hidden and shown again are drawn as before, every time (left hidden the last time, with `canary`). */
export async function curbsShownAgain(lab: Lab, canary: boolean): Promise<Checked> {
  holdHour(12);
  const curbs = curbsMesh();
  try {
    await viewBy(lab, 'top');
    await lab.step(SETTLE);
    // (every frame drawn at one moment, the game's clock standing: stepped between, the clouds' shadows, the grass
    // and the water moved 0.7 Mpx of a frame)
    const before = settledFrame(lab);
    let theirs: number[] = [];
    let worst = 0;
    for (let cycle = 0; cycle < CYCLES; cycle++) {
      curbs.visible = false;
      const hidden = settledFrame(lab);
      if (cycle === 0) theirs = differing(before, hidden, CURB_LEAST);
      curbs.visible = !(canary && cycle === CYCLES - 1);
      worst = Math.max(worst, shareOff(before, settledFrame(lab), theirs));
    }
    const moments = [await lab.screen('the square from above, its curbs shown again')];
    const lines = [`curbs: ${theirs.length} pixels theirs from above by noon; hidden and shown ${CYCLES} times, `
      + `at worst ${(worst * 100).toFixed(1)}% of them not as before`];
    const problems: string[] = [];
    if (theirs.length < LEAST_CURB) problems.push(`curbs: only ${theirs.length} of their pixels in view`);
    const lost = worst > MOST_OFF;
    if (lost) problems.push(`curbs: shown again, ${(worst * 100).toFixed(1)}% of their pixels not drawn as before`);
    if (canary) return { lines, problems: [], caught: lost, moments };
    return { lines, problems, caught: null, moments };
  } finally {
    curbs.visible = true;
    holdHour(null);
  }
}
