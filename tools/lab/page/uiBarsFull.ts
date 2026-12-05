// `lab ui`'s `barsFull` state's measure: the bottom bar's readings with the hero full on maxima that aren't whole
// (`../../../src/ui/barReading.ts`, written by `hud.ts` and drawn by the engine from the page's words). From play,
// "5740 / 5739": the health rounded its value up and its most to the nearest, so a most of 5739.4 read one over
// itself at full health, and the energy rounded down, reading 99 / 100 full on a most of 99.6. Each reading must
// say its most, and never more than it. Its canary writes the health's reading the old way, which must be found.
import { G } from '../../../src/state';
import type { Lab } from './lab';
import type { Found, Planted } from './uiKit';

/** the maxima planted: a health rounded down to say, an energy rounded up */
const MOST = { life: 5739.4, energy: 99.6 };
/** frames for the HUD to write what was set */
const SETTLE = 3;

/** the canary's plant */
export const BARS_FULL_PLANTED: Planted[] = [{ name: 'over its most', what: 'health read the old way, rounded up' }];

/** the hero's own maxima, put back as the state closes */
let kept: { life: number; energy: number } | null = null;

/** The bar's words on the page for `bar` (`life` or `energy`). */
const words = (bar: string): string => document.querySelector(`#bottombar .bar.${bar} .txt`)?.textContent ?? '';

/** The hero full on the planted maxima, the HUD written. */
export async function openBarsFull(lab: Lab): Promise<void> {
  const stats = G.player.stats;
  kept = { life: stats.maxLife, energy: stats.maxEnergy };
  stats.maxLife = MOST.life;
  stats.maxEnergy = MOST.energy;
  // (the lab holds his health at a share of his most each frame)
  lab.lifeShare = 1;
  G.player.energy = MOST.energy;
  await lab.step(SETTLE);
}

/** The hero's own maxima back, full again. */
export async function closeBarsFull(lab: Lab): Promise<void> {
  const stats = G.player.stats;
  if (kept) {
    stats.maxLife = kept.life;
    stats.maxEnergy = kept.energy;
  }
  G.player.energy = stats.maxEnergy;
  await lab.step(1);
}

/** One bar's reading against what it must say full. */
function readingProblems(bar: string, said: string, most: number): string[] {
  const [now, top] = said.split('/').map((part) => Number(part.trim()));
  const want = Math.round(most);
  if (now > top) return [`barsFull: ${bar} reads "${said}", over its most`];
  if (top !== want || now !== want) return [`barsFull: ${bar} reads "${said}" full, not "${want} / ${want}"`];
  return [];
}

/** Each bar's reading full on the planted maxima: its most, never more. The canary writes the old way first. */
export function barsFullShown(canary: boolean): Found {
  if (canary) {
    const life = document.querySelector(`#bottombar .bar.life .txt`);
    if (life) life.textContent = `${Math.ceil(G.player.life)} / ${Math.round(G.player.stats.maxLife)}`;
  }
  const life = words('life');
  const energy = words('energy');
  return {
    lines: [`  full on most ${MOST.life} and ${MOST.energy}: health "${life}", energy "${energy}"`],
    problems: [...readingProblems('health', life, MOST.life), ...readingProblems('energy', energy, MOST.energy)],
  };
}
