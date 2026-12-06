// Whether this screen is a dense one held in the hand (core/sceneShare.ts says what that is and why it's asked):
// the browser's own answer, or the lab's, which plays a phone on this PC's screen.
import { denseScreen } from './sceneShare';
import { tunable } from './tuning';

/**
 * `over`: the device pixels a css pixel past which a held screen is dense. The other two are the lab's, to play a
 * device (`playAsDevice` in tools/lab/node/commandKit.mjs): `held` -1 asks the browser, 0 and 1 say it; `ratio` 0
 * asks the browser, else the device's own pixels a css pixel (its screen there is drawn at more, to load this GPU as
 * the device's is loaded).
 */
export const DENSE_SCREEN = tunable('denseScreen', { over: 3, held: -1, ratio: 0 });

/** the browser's answer to whether its first pointer is a finger, asked once and read live after */
let coarse: MediaQueryList | undefined;

/** Whether the screen the game is shown on now is dense and held in the hand. Read each frame: cheap, and a window
 *  moved to another screen changes its answer with no event. */
export function screenIsDense(): boolean {
  const { over, held, ratio } = DENSE_SCREEN;
  const inHand = held < 0 ? (coarse ??= window.matchMedia('(pointer: coarse)')).matches : held > 0;
  return denseScreen(ratio > 0 ? ratio : window.devicePixelRatio || 1, inHand, over);
}
