// How much of the screen the scene is drawn at (pure, no imports: Node runs it as it is, the lab's unit tests
// import it). The canvas, the labels and the panels keep the screen's own pixels whatever this says: the scene alone
// is drawn at a share of them each way and scaled up by the grade (core/renderer.ts).
//
// Three things say it, in this order: the player's Resolution where they chose one (100, 75, 50 or 25%: honoured as
// it is, at every level); left on Auto, the level's own share on a dense screen held in the hand (`denseShare` in
// data/quality.ts); and a harness's budget of pixels over both.
//
// A dense screen is a phone's of over three device pixels a css pixel: an S25 Edge's 3.75 is 3120 by 1440 on a
// 6.7 inch panel, 513 pixels an inch, where 75% each way is 2340 by 1080, 385 an inch, 56% of the pixels to draw.
// Counted as a share of the screen and only there, never as a number of pixels: 2.55 million as a count cut every
// 1440p and 4K monitor, whose pixels are each seen, by a fifth to a half each way, and said nothing of a phone
// denser still. A desktop's ratio is its OS's scaling, which says nothing of how dense its pixels are (a 4K
// monitor at 300% reads 3 too), so a screen is dense only where the hand holds it: the browser's primary pointer
// coarse, a finger.

/** a scene of fewer pixels than the screen's renders a share of its pixels each way rounded down to a multiple of
 *  this (a power of two: the share times the screen's pixels comes out the same whatever the OS's scaling) */
export const SHARE_STEP = 1 / 256;

/** The player's Resolution: a share of the screen's pixels each way of their own, or left to the level. */
export type Resolution = number | 'auto';

/** Whether a screen of `ratio` device pixels a css pixel, `held` in the hand or not, is dense: over `over` of them. */
export const denseScreen = (ratio: number, held: boolean, over: number): boolean => held && ratio > over;

/** The share each way the Resolution asks for: the player's own, else the level's (`levelShare`) on a `dense`
 *  screen and the whole screen on any other. */
export function resolutionOf(choice: Resolution, levelShare: number, dense: boolean): number {
  const share = choice === 'auto' ? (dense ? levelShare : 1) : choice;
  return Math.min(1, Math.max(SHARE_STEP, share));
}

/** The share each way the scene is drawn at on a screen of `screenPixels`: the Resolution's (`resolution`), less
 *  where a harness's `budget` of pixels is under it, in whole steps. */
export function sceneShareOf(screenPixels: number, resolution: number, budget: number): number {
  const asked = screenPixels * resolution * resolution;
  const budgeted = budget >= asked ? 1 : Math.sqrt(budget / asked);
  const share = budgeted * resolution;
  if (share >= 1) return 1;
  return Math.max(SHARE_STEP, Math.floor(share / SHARE_STEP) * SHARE_STEP);
}
