// `lab cursor --parts prompt`: the cursor Alt holds over mouse look, on a screen the engine draws as a sheet (from
// play, the performance report's prompt over the village in a close view: "cannot press buttons with ALT hold"). The
// prompt is drawn by the kit (`ui/toastSheet.ts`), its page's buttons kept out of sight, and its presses reach them
// through `kit/forward.ts`; the cursor asked the kit's pressables alone, so it found nothing under it there and its
// click went nowhere. In each close view in the village the pointer is locked for mouse look and the prompt shown;
// Alt held, the mouse moved onto its Not now must leave the cursor there, lit, and its click must put the prompt away.
// With the canary Ctrl is held instead, a key that frees nothing: the prompt must be found still asking.
import { middleOf } from './lab';
import type { Lab, PagePoint, Pictured, Report } from './lab';
import type { ViewMode } from '../../../src/core/renderer';
import { askNow, putAway } from '../../../src/perf/consent';
import { takeLock } from './cursor';
import { holdDown, intoVillage, letGo, middleOfWindow, moveHeld, toView, type WorldHeld } from './cursorWorld';

/** the frames the prompt's sheet has to draw, and its click to be heard */
const SETTLE = 4;
/** what the canary's prompt left asking must raise */
export const PROMPT_CANARY = 'still asks';

/** One close view's round over the prompt. */
interface PromptRound {
  /** the prompt shown before the cursor reached it */
  shown: boolean;
  /** whether the drawn cursor is lit over Not now */
  lit: boolean;
  /** whether its click put the prompt away */
  putAway: boolean;
  moments: Pictured[];
}

const yes = (value: boolean): string => (value ? 'yes' : 'no');

/** Whether the prompt asks now (its page's element in its asking state, drawn by the kit as it is). */
const asking = (): boolean => document.getElementById('perf-ask')?.classList.contains('asking') ?? false;

/** Whether the cursor the game draws is shown lit (its art the hand's). */
function cursorLit(): boolean {
  const cursor = document.getElementById('alt-cursor');
  return !!cursor?.checkVisibility() && cursor.classList.contains('lit');
}

/** The prompt's Not now, where it's drawn. */
function notNow(): PagePoint {
  const button = document.querySelector<HTMLElement>('#perf-ask .pa-later');
  if (!button) throw new Error('lab: cursor: the prompt has no Not now');
  return middleOf(button);
}

/** One close view's round: the prompt shown, Not now clicked with `held` held. */
async function promptRound(lab: Lab, view: ViewMode, held: WorldHeld): Promise<PromptRound> {
  await toView(lab, view);
  await takeLock(lab);
  await lab.mouseTo(middleOfWindow());
  await askNow();
  await lab.step(SETTLE, () => ({ keys: [] }));
  const shown = asking();
  if (!shown) return { shown, lit: false, putAway: false, moments: [] };
  await holdDown(lab, held);
  const button = notNow();
  await moveHeld(lab, held, button);
  const lit = cursorLit();
  const moments = [await lab.screen(`${view}: ${held.label} held over the prompt's Not now`)];
  await lab.click(button);
  await lab.step(SETTLE, () => ({ keys: [held.name] }));
  const wentAway = !asking();
  await moveHeld(lab, held, middleOfWindow(), button);
  await letGo(lab, held);
  // (left asking, as the canary leaves it: the next view's round shows it afresh)
  putAway();
  return { shown, lit, putAway: wentAway, moments };
}

/** The prompt part's report: each close view's round in the village, `held` held for the cursor. */
export async function promptPart(lab: Lab, views: ViewMode[], held: WorldHeld): Promise<Report> {
  const lines: string[] = [];
  const problems: string[] = [];
  const moments: Pictured[] = [];
  await intoVillage(lab);
  for (const view of views) {
    const found = await promptRound(lab, view, held);
    moments.push(...found.moments);
    lines.push(`prompt, ${view}`);
    if (!found.shown) {
      problems.push(`${view}: the performance report's prompt never showed`);
      continue;
    }
    lines.push(`  over its Not now: the cursor lit ${yes(found.lit)}`);
    lines.push(`  its click: the prompt put away ${yes(found.putAway)}`);
    if (!found.lit) problems.push(`${view}: the cursor over the prompt's Not now isn't lit`);
    if (!found.putAway) problems.push(`${view}: ${held.label} held, the click on Not now left the prompt: it ${PROMPT_CANARY}`);
  }
  // (out of the lock, top-down: the game lets go of it itself)
  await toView(lab, 'top');
  lab.pointerLock(false);
  return { text: lines.join('\n'), problems, moments };
}
