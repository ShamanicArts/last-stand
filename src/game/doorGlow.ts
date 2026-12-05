// The door the hero comes near lit and glowing, so it reads as a thing to use whatever the hour (from play: "we need to
// give the door some light when you come near... and glowing... to tell that its interactible... its sometimes too
// dark when its not against the sun"): the nearest house door within `DOOR_LIGHT.far` eases in a warm light over its
// step, from the pool (fx/lights.ts: no light added to the scene, nothing compiles), and its paint and iron glow
// (world/doorGlow.ts). The glow breathes slowly (well under the 1.5 a second anything large may pulse at).
import { Maths, Vec3 } from '../engine/api/index.ts';
import { G } from '../state';
import type { VillageObject } from '../data/village';
import { groundHeight } from '../world/ground';
import { glowDoor } from '../world/doorGlow';
import { flash, release, type LightSlot } from '../fx/lights';
import { LAMP_SOFT } from '../core/lamps';

/** the light: its colour, strength (candela), reach (m), how far out from the door toward where it's used from and
 *  how high over its floor it hangs (m); how near the hero comes before it begins to light and where it's full (m),
 *  how fast it eases (per s), and the glow's breath (its period, s, and how deep, of 1) */
export const DOOR_LIGHT = {
  color: 0xffc890, intensity: 26, distance: 5, out: 0.7, over: 2.6,
  far: 6, full: 3, eases: 4, breath: 2.6, deep: 0.25,
};

let lit: VillageObject | null = null;
let share = 0;
let clock = 0;
let slot: LightSlot | null = null;
/** whether a harness holds every door dark (tools/lab `doors`: its make read as it was, and its glow's canary) */
let heldOff = false;
const at = new Vec3();

/** How near the hero is to door `o` (m), or Infinity where it isn't his floor's. */
function offFrom(o: VillageObject): number {
  const p = G.player.pos;
  if (Math.abs(groundHeight(p.x, p.z) - groundHeight(o.at[0], o.at[1])) > 0.9) return Infinity;
  return Math.hypot(p.x - o.at[0], p.z - o.at[1]);
}

/** The light's place before door `o`: out toward where it's stood at to be used, over its floor. */
function placeBefore(o: VillageObject): void {
  const dx = o.stand[0] - o.at[0], dz = o.stand[1] - o.at[1];
  const long = Math.hypot(dx, dz) || 1;
  at.set(o.at[0] + (dx / long) * DOOR_LIGHT.out, groundHeight(o.at[0], o.at[1]) + DOOR_LIGHT.over,
    o.at[1] + (dz / long) * DOOR_LIGHT.out);
}

/** A frame of the doors' light and glow: `doors` the doors where he is (`on`: he walks the village). */
export function glowDoors(doors: readonly VillageObject[], on: boolean, dt: number): void {
  let best: VillageObject | null = null, bestOff = DOOR_LIGHT.far;
  if (on && !heldOff) {
    for (const o of doors) {
      const off = offFrom(o);
      if (off < bestOff) { best = o; bestOff = off; }
    }
  }
  // (another door nearer: the one lit goes out first, then the next lights)
  const wanted = best && best === lit
    ? 1 - Maths.smoothstep(bestOff, DOOR_LIGHT.full, DOOR_LIGHT.far) : 0;
  // (held dark by a harness, at once: its reading of the door as it was waits for no easing)
  share = heldOff ? 0 : Maths.damp(share, wanted, DOOR_LIGHT.eases, dt);
  if (best !== lit && share < 0.01) {
    if (lit) glowDoor(lit.id, 0);
    lit = best;
    share = 0;
  }
  clock += dt;
  const breath = 1 - DOOR_LIGHT.deep * (0.5 - 0.5 * Math.cos((clock / DOOR_LIGHT.breath) * Math.PI * 2));
  if (lit) glowDoor(lit.id, share * breath);
  if (lit && share > 0.01) {
    if (!slot) {
      slot = flash({ color: DOOR_LIGHT.color, intensity: 0, distance: DOOR_LIGHT.distance, life: 1, hold: Infinity,
        follow: () => at });
      // (soft close to, as a lamp is: hard, the step under it burned white)
      slot.light.decay = 2 + LAMP_SOFT;
    }
    placeBefore(lit);
    slot.peak = DOOR_LIGHT.intensity * share;
  } else if (slot) {
    release(slot);
    slot = null;
  }
}

/** Every door held dark (`held`), or lit by where the hero is again. */
export function holdDoorGlowOff(held: boolean): void {
  heldOff = held;
}

/** The door lit now and how much (tools/lab reads it). */
export const doorGlowNow = (): { id: string | null; share: number } => ({ id: lit?.id ?? null, share });
