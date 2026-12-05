// `lab ui`'s performance overlay at a low frame rate (src/ui/perfHud.ts, drawn by `ui/diagPanels.ts`). Under 20
// frames a second the overlay says its rate to a tenth ("12.3"), and from play: "FPS <20 shows in another style".
// `perfLow` runs the lab's frames at 64, 12.5 and 4 a second, the overlay whole and mini, and pictures each; each time
// every line of one style in it is held to its own width as drawn (the kit draws a panel's words across its box, so a
// box narrower or wider than its words squeezes or stretches them), and its frame rate must read as the frames ran.
// Mini's, said right-aligned in a box of its own, must have a box as wide as its words (two digits wide, "12.0"
// showed "12"). Its canary narrows the frame rate's box to half its words, which must be found.
import { setPerfHudSize, type PerfHudSize } from '../../../src/ui/perfHud';
import { Panel } from '../../../src/ui/kit/panel';
import { uiScales } from '../../../src/ui/scale';
import { drawnFor } from '../../../src/ui/kit/press';
import { MONO } from '../../../src/ui/diagFrame';
import { measure, type TextStyle } from '../../../src/ui/overlay/paint';
import type { Lab, Pictured } from './lab';
import type { Found, Planted } from './uiKit';

/** the rates the overlay is shown at, frames a second: above the tenths, two digits to a tenth and one ("4.0",
 *  where main's mini drew its tenth squeezed in a real browser), each frame on the lab's clock's grid of 1/1024 ms
 *  (15.625, 80 and 250 ms), so a run reads as every other (at 60 one side read 60, one 61) */
const RATES = [64, 12.5, 4];
const SIZES: PerfHudSize[] = ['full', 'mini'];
/** the lab's game time run at a rate before it's read (the overlay draws every 250 ms, rates the last second) */
const RUN_MS = 2500;
/** how far from its own width a line may be drawn (a share of it, and px past it) */
const STRETCH_MOST = 1.1;
const SLACK = 2;
/** how far the overlay's frame rate may read from the frames' own */
const RATE_SLACK = 0.15;
/** mini's frame rate as `ui/diagPanels.ts` says it */
const MINI_FPS: TextStyle = { ...MONO, size: 22, line: 1, weight: 700 };

/** the canary's plant */
export const PERF_LOW_PLANTED: Planted[] = [
  { name: 'squeezed', what: 'frame rate\'s box narrowed to half its words' },
];

/** A line of words as drawn: what it says, its own width and its drawn one (px of the overlay's layout). */
interface Words {
  said: string;
  own: number;
  drawn: number;
}

/** The overlay as drawn and its frame rate, by the page's elements they're drawn for; null where none is drawn. */
function shownPerf(): { root: Panel; fps: Panel } | null {
  const page = document.querySelector('#perf');
  const rate = page?.querySelector('[data-p="fps"]');
  const root = page ? drawnFor(page) : null;
  const fps = rate ? drawnFor(rate) : null;
  return root && fps ? { root, fps } : null;
}

/** Every line of one style said inside `panel`, with its own width and its drawn one. */
function wordsIn(panel: Panel, into: Words[] = []): Words[] {
  const own = panel.wordsWide;
  const box = own === null ? null : panel.rect();
  if (own !== null && box && box.w > 0) into.push({ said: panel.said, own, drawn: box.w / uiScales.ui });
  for (const inside of panel.inside) wordsIn(inside, into);
  return into;
}

/** The lab's frames run at `rate` a second for `RUN_MS`, the overlay at `size`. */
async function runAt(lab: Lab, rate: number, size: PerfHudSize): Promise<void> {
  const clock = window.__labClock;
  const kept = clock.frame;
  clock.frame = 1000 / rate;
  try {
    setPerfHudSize(size, false);
    await lab.step(Math.ceil(RUN_MS / clock.frame));
  } finally {
    clock.frame = kept;
  }
  await lab.step(1);
}

const said = (): string => document.querySelector('#perf [data-p="fps"]')?.textContent ?? '';

/** The overlay's words at `rate` and `size`: none squeezed or stretched, its rate read as the frames ran. */
async function wordsAt(lab: Lab, rate: number, size: PerfHudSize, canary: boolean): Promise<Found> {
  await runAt(lab, rate, size);
  const shown = shownPerf();
  const where = `${size} at ${rate} fps`;
  if (!shown) return { lines: [`  ${where}: no overlay drawn`], problems: [] };
  if (canary) {
    shown.fps.style({ width: (shown.fps.wordsWide ?? 0) / 2, minWidth: 0 });
    await lab.step(2);
  }
  const problems: string[] = [];
  const reads = Number(said());
  if (!(Math.abs(reads - rate) <= rate * RATE_SLACK)) {
    problems.push(`perfLow: ${where}: its frame rate read "${said()}"`);
  }
  const words = wordsIn(shown.root);
  for (const line of words) {
    const off = line.drawn / line.own;
    if (line.drawn > line.own * STRETCH_MOST + SLACK || line.drawn < line.own / STRETCH_MOST - SLACK) {
      const how = off < 1 ? 'squeezed' : 'stretched';
      problems.push(`perfLow: ${where}: "${line.said}" ${how}, drawn ${line.drawn.toFixed(1)} px wide, its words `
        + `${line.own.toFixed(1)} (×${off.toFixed(2)})`);
    }
  }
  if (size === 'mini') problems.push(...miniCut(shown.fps, where));
  const fps = words.find((line) => line.said === said());
  const fpsText = fps ? `drawn ${fps.drawn.toFixed(1)} px, its words ${fps.own.toFixed(1)}` : 'not found as one line';
  return { lines: [`  ${where}: reads "${said()}", ${fpsText}; ${words.length} lines of words read`], problems };
}

/** Mini's frame rate in a box as wide as its words: in one two digits wide, "12.0" was cut to "12". */
function miniCut(fps: Panel, where: string): string[] {
  const wide = (fps.rect()?.w ?? 0) / uiScales.ui;
  const own = measure(said(), MINI_FPS).w;
  if (wide >= own - SLACK) return [];
  return [`perfLow: ${where}: its frame rate "${said()}" cut, its box ${wide.toFixed(1)} px wide, its words `
    + `${own.toFixed(1)}`];
}

/** The overlay put away. */
export async function closePerfLow(lab: Lab): Promise<void> {
  setPerfHudSize('off', false);
  await lab.step(1);
}

/** The overlay at each rate and size, its words held to their widths (`perfLow`). */
export async function perfLowChecked(lab: Lab, canary: boolean): Promise<Found> {
  const lines: string[] = [];
  const problems: string[] = [];
  for (const rate of RATES) {
    for (const size of SIZES) {
      const found = await wordsAt(lab, rate, size, canary && rate < 20);
      lines.push(...found.lines);
      problems.push(...found.problems);
    }
  }
  return { lines, problems };
}

/** The overlay pictured at each rate and size. */
export async function perfLowPictures(lab: Lab): Promise<Pictured[]> {
  const shots: Pictured[] = [];
  for (const rate of RATES) {
    for (const size of SIZES) {
      await runAt(lab, rate, size);
      shots.push(await lab.screen(`perf-${size}-${rate}fps`, [`the overlay ${size} at ${rate} fps`], '#perf'));
    }
  }
  return shots;
}
