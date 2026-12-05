// `lab doors --glow`: every house's door lit and glowing as the hero comes near it, outside and in, by day and night
// (game/doorGlow.ts; from play: "we need to give the door some light when you come near... and glowing... to tell
// that its interactible... its sometimes too dark when its not against the sun"). Each door is read square on twice,
// held dark and with the hero standing beside it, its leaf's median light compared: lit, it must be `GAIN` times
// brighter, and its brightest pixels under `BURNT` (the step and leaf burned white under a light too near). The hero
// walked off, its light must go out. `canary` holds the glow off for the lit reading too: every door must read unlit.
import { Vec3 } from './sceneApi.ts';
import { screenArea, type Lab, type Pictured } from './lab';
import { G } from '../../../src/state';
import { holdHour } from '../../../src/game/clock';
import { HOUSES, HOUSE_OBJECTS, ROOM_IDS, type RoomId } from '../../../src/data/houses';
import type { VillageObject } from '../../../src/data/village';
import { enterRoom, leaveRoom } from '../../../src/game/rooms';
import { groundHeight } from '../../../src/world/ground';
import { doorGlowNow, holdDoorGlowOff } from '../../../src/game/doorGlow';
import { endFlight, takeFlight } from './perfFly';
import { standAt } from './draws';
import { LOOKS, insideOf, lookAt, outsideOf, wholeDoor, type DoorSide } from './doorsLook';

const HOURS = [12, 0];
/** how many times brighter a lit leaf's median must read than the leaf held dark, and the most its brightest pixels
 *  may be (of white) */
const GAIN = 1.5;
const BURNT = 0.85;
/** the frames its light is given to come up or go out (it eases at 4 a second: 99% in some 70 frames) */
const EASE_FRAMES = 90;
/** where the hero stands while it's lit: beside where it's used from (m across the door), out of the square view */
const BESIDE = 1.6;
/** how far off he walks for its light to go out (m from the door) */
const OFF = 9;

/** A door's object: `<house>Door` outside, `<house>Out` in its room. */
function objectOf(id: RoomId, side: 'outside' | 'inside'): VillageObject {
  const name = `${id}${side === 'outside' ? 'Door' : 'Out'}`;
  const found = HOUSE_OBJECTS.find((o) => o.id === name);
  if (!found) throw new Error(`lab: doors: no object ${name}`);
  return found;
}

/** The hero put `across` m aside of where `o` is used from and `back` m further out (in its room's frame inside). */
function heroBy(o: VillageObject, side: 'outside' | 'inside', id: RoomId, across: number, back: number): void {
  const dx = o.stand[0] - o.at[0], dz = o.stand[1] - o.at[1];
  const long = Math.hypot(dx, dz) || 1;
  const x = o.stand[0] + (dz / long) * across + (dx / long) * back;
  const z = o.stand[1] - (dx / long) * across + (dz / long) * back;
  if (side === 'outside') {
    G.player.place(new Vec3(x, groundHeight(x, z), z), 0);
    return;
  }
  G.player.place(G.arena.rooms[id].group.localToWorld(new Vec3(x, 0, z)), 0);
}

/** What `doors --glow` read: a line a door's side and hour, its problems, its pictures, its canary. */
export interface GlowRead {
  lines: string[];
  problems: string[];
  moments: Pictured[];
  caught: boolean | null;
}

/** One side of house `id`'s door read dark, lit by the hero beside it, and dark again as he walks off. */
async function readSide(lab: Lab, id: RoomId, side: 'outside' | 'inside', canary: boolean, read: GlowRead,
  unlit: boolean[]): Promise<void> {
  const door: DoorSide = side === 'outside' ? outsideOf(id) : insideOf(id);
  const o = objectOf(id, side);
  const name = `${HOUSES[id].name} ${side}`;
  for (const hour of HOURS) {
    holdHour(hour);
    heroBy(o, side, id, BESIDE, 0);
    holdDoorGlowOff(true);
    await lab.step(2);
    const dark = await lookAt(lab, door, LOOKS[0]);
    read.moments.push(await lab.screen(`${name}, ${hour} h, held dark`, [`median ${dark.median.toFixed(3)}`],
      screenArea(wholeDoor(door), 24)));
    holdDoorGlowOff(canary);
    await lab.step(EASE_FRAMES);
    const now = doorGlowNow();
    const lit = await lookAt(lab, door, LOOKS[0]);
    const gain = lit.median / Math.max(dark.median, 1e-4);
    read.moments.push(await lab.screen(`${name}, ${hour} h, hero beside it`,
      [`median ${lit.median.toFixed(3)}, ${gain.toFixed(2)} times dark, brightest ${lit.top.toFixed(3)}`],
      screenArea(wholeDoor(door), 24)));
    read.lines.push(`${name}, ${hour} h: lit ${now.id ?? 'none'} at ${now.share.toFixed(2)}, its leaf's median `
      + `${dark.median.toFixed(3)} dark to ${lit.median.toFixed(3)} (${gain.toFixed(2)} times), brightest `
      + `${dark.top.toFixed(3)} to ${lit.top.toFixed(3)}`);
    unlit.push(gain < GAIN);
    if (canary) continue;
    if (now.id !== o.id || now.share < 0.95) {
      read.problems.push(`${name}, ${hour} h: the hero beside it lit ${now.id ?? 'no door'} at ${now.share.toFixed(2)}`);
    }
    if (gain < GAIN) {
      read.problems.push(`${name}, ${hour} h: its leaf lit ${gain.toFixed(2)} times its dark (at least ${GAIN})`);
    }
    if (lit.top > BURNT) {
      read.problems.push(`${name}, ${hour} h: its brightest pixels ${lit.top.toFixed(3)} of white, burnt (at most `
        + `${BURNT})`);
    }
    heroBy(o, side, id, 0, OFF);
    await lab.step(EASE_FRAMES);
    const after = doorGlowNow();
    // (its own light out: a neighbour's door he walked toward may light, Odo's and the records' stand 10 m apart)
    if (side === 'outside' && after.id === o.id && after.share > 0.01) {
      read.problems.push(`${name}, ${hour} h: ${OFF} m off, still lit at ${after.share.toFixed(2)}`);
    }
  }
}

/** Each house's door, outside and in, read dark and lit by the hero beside it; `only` the houses whose id holds it. */
export async function doorsGlow(lab: Lab, only: string, canary: boolean): Promise<GlowRead> {
  const read: GlowRead = { lines: [], problems: [], moments: [], caught: null };
  const unlit: boolean[] = [];
  const ids = ROOM_IDS.filter((id) => id.includes(only)).slice(0, canary ? 1 : undefined);
  if (!ids.length) throw new Error(`lab: doors: no house's id holds "${only}"`);
  await standAt(lab, { biome: G.arena.biome, view: 'third', village: true, hour: 12 });
  const crest = document.querySelector<HTMLElement>('.menu-crest');
  const crestWas = crest?.style.display ?? '';
  if (crest) crest.style.display = 'none';
  takeFlight();
  try {
    for (const id of ids) {
      await readSide(lab, id, 'outside', canary, read, unlit);
      enterRoom(id);
      await lab.until(() => G.arena.room === id, 600, `lab: doors: the ${id}'s room never showed`);
      try {
        await readSide(lab, id, 'inside', canary, read, unlit);
      } finally {
        leaveRoom(true);
        await lab.step(2);
      }
    }
  } finally {
    endFlight();
    holdDoorGlowOff(false);
    holdHour(null);
    if (crest) crest.style.display = crestWas;
  }
  if (canary) read.caught = unlit.every(Boolean);
  return read;
}
