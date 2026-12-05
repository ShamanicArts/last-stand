// `lab doors`: every house's door looked at close to, as a player walking up to it sees it, from outside its cottage
// and from inside its room, square on and from aside, by day and by night (`src/world/door.ts`; from play: "lets make
// house doors fancy from both in/out", a door read as a flat slab). Each picture is a close-up of the door, judged by
// eye and by review: how crafted a door looks no reading here says (read pixel to pixel, or in blocks of 8, the flat
// door and the ledged and braced one read alike, the wood's grain most of either). What is read is its leaf's patch
// of the frame for thin bright lines: the boards' 6 mm gaps let the light behind the leaf through down it, close to.
// Each door's cost is said too (doorsCost.ts). `canary` hangs white slivers 6 mm wide down the first door's leaf.
// `lit` lights the scene evenly besides (a white ambient light while it's pictured): a door inside its room by its
// fires is too dark to judge its make against a reference photographed in soft even light; its leaf isn't read then.
import { AmbientLight, Mesh, shapes, UnlitMaterial, Vec3 } from './sceneApi.ts';
import { screenArea, type Lab, type Pictured } from './lab';
import { G } from '../../../src/state';
import { holdHour } from '../../../src/game/clock';
import { HOUSES, ROOM_IDS, houseDoor, type RoomId } from '../../../src/data/houses';
import { enterRoom, leaveRoom } from '../../../src/game/rooms';
import { groundHeight } from '../../../src/world/ground';
import { drawFrame, pixelLight, type Canvas } from './light';
import { drawnWhole } from './gpuTurns';
import { endFlight, flewFrom, flyTo, takeFlight, type Flown } from './perfFly';
import { standAt } from './draws';
import { standsOut, type StandsOut } from './thinBright';
import { holdDoorGlowOff } from '../../../src/game/doorGlow';

/** the hours read: noon, and midnight by the lamps (outside) and the room's own fires (inside) */
const HOURS = [12, 0];
/** where a door is looked at from: how far out from its leaf (m), how high the eye (m over the leaf's foot), and how
 *  far round from square on (rad) */
export const LOOKS = [
  { name: 'square on', out: 2.6, up: 1.55, aside: 0 },
  { name: 'from aside', out: 2.2, up: 1.45, aside: 0.62 },
  { name: 'close to', out: 1.3, up: 1.25, aside: 0.3 },
];
/** the leaf's patch read, in the door's own frame (m over its foot, and to either side of its middle): well inside the
 *  frame round it, which hides a hand's width of the leaf from aside */
const PATCH = { foot: 0.25, high: 1.35, half: 0.32 };
/** the outside door's foot over the ground (the cottage's sill, `HOUSE_DOOR.sill` in world/village.ts) */
const SILL = 0.66;
/** the inside door: its leaf's middle in its room's frame is on the front wall (z = the room's half depth, less
 *  the leaf's set back into the wall's thickness) */
const IN_SET = 0.12;
/** a pixel stands out of the leaf at this many times its median light, and at least this much over it (of white) */
const TIMES = 3;
const LEAST = 0.012;
/** what a leaf's brightest pixels (their mean, `TOP_SHARE` of them: thinBright.ts) may be before they are lines of
 *  light through it: at most this bright (of white), or else at most `OVER_LEAF` times the leaf's median light. The
 *  boards' 6 mm gaps let the light behind the leaf through as thin bright lines down it, 0.14 to 0.46 on 16 of the 48
 *  looks before the boards were grooved and the leaf shut against a stop, 100 to 460 times the leaf's median (0.001 to
 *  0.002: a dark leaf in shadow). A leaf lit itself is no gap: Odo's Wares by night read 0.12 in its grain under the
 *  lamp beside his door, and its painted leaf (world/doorLook.ts) 0.19 in its grain, 8 times its median of 0.022. The
 *  canary's slivers stand 19 times over the leaf at the least (the library's from aside by night, the slivers lifting
 *  the median themselves): the limit stands between */
const TOP_MOST = 0.13;
const OVER_LEAF = 12;
/** the canary's slivers: how many, how wide and how far off the leaf (m: past the latch's grip and the speak-hole) */
const SLIVERS = { count: 4, wide: 0.006, off: 0.1 };
const SETTLE = 4;
/** `lit`'s even light: a white ambient light's strength, as a soft overcast day lights a thing all round */
const EVEN_LIGHT = 1.6;
/** where the hero waits out of the pictures, outside (m aside of the door, out from it) and inside (the room's frame) */
const HERO_ASIDE = 4.5;

/** One side of a door: where its leaf's middle is, the way out of its face, and how its patch's corners are laid. */
export interface DoorSide {
  middle: Vec3;
  out: Vec3;
  corners: Vec3[];
}

/** A door looked at: which, from where and when, and what its patch read. */
interface Read {
  id: RoomId;
  side: 'outside' | 'inside';
  look: string;
  hour: number;
  found: StandsOut;
}

/** The door's side whose foot's middle is `foot` and whose face looks along `out`. */
function sideAt(foot: Vec3, out: Vec3): DoorSide {
  const along = new Vec3(out.z, 0, -out.x);
  const corner = (side: number, up: number): Vec3 =>
    foot.clone().addScaledVector(along, side * PATCH.half).setY(foot.y + up);
  const corners = [
    corner(-1, PATCH.foot),
    corner(1, PATCH.foot),
    corner(1, PATCH.foot + PATCH.high),
    corner(-1, PATCH.foot + PATCH.high),
  ];
  const middle = foot.clone().setY(foot.y + PATCH.foot + PATCH.high / 2);
  return { middle, out, corners };
}

/** House `id`'s door from outside its cottage. */
export function outsideOf(id: RoomId): DoorSide {
  const door = houseDoor(id);
  const out = new Vec3(Math.sin(door.facing), 0, Math.cos(door.facing));
  const foot = new Vec3(door.x, groundHeight(door.x, door.z) + SILL, door.z);
  return sideAt(foot, out);
}

/** House `id`'s door from inside its room (its room shown). */
export function insideOf(id: RoomId): DoorSide {
  const room = G.arena.rooms[id].group;
  room.updateMatrixWorld(true);
  const foot = room.localToWorld(new Vec3(0, 0, HOUSES[id].half[1] - IN_SET));
  const front = room.localToWorld(new Vec3(0, 0, 0));
  const out = front.sub(foot).setY(0).normalize();
  return sideAt(foot, out);
}

/** Where `door` is looked at from by `look`. */
function viewOf(door: DoorSide, look: (typeof LOOKS)[number]): Flown {
  const way = door.out.clone().applyAxisAngle(new Vec3(0, 1, 0), look.aside);
  const pos = door.middle.clone().addScaledVector(way, look.out);
  pos.y = door.corners[0].y - PATCH.foot + look.up;
  const toward = door.middle.clone().sub(pos).normalize();
  // (a yaw's forward is (-sin, -cos))
  return { pos, yaw: Math.atan2(-toward.x, -toward.z), pitch: Math.asin(toward.y) };
}

/** Whether (x, y) lies within the four-sided patch `quad` (its corners in order round it). */
function within(quad: [number, number][], x: number, y: number): boolean {
  let turn = 0;
  for (let i = 0; i < quad.length; i++) {
    const [ax, ay] = quad[i];
    const [bx, by] = quad[(i + 1) % quad.length];
    const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (cross !== 0) {
      if (turn && Math.sign(cross) !== turn) return false;
      turn = Math.sign(cross);
    }
  }
  return true;
}

/** Each pixel's light within the patch of `frame` that `corners` (round it in order) take on the screen (the frame
 *  reads from its bottom row up). */
function patchLights(frame: Canvas, corners: Vec3[]): Float32Array {
  const quad = corners.map((corner): [number, number] => {
    const ndc = corner.clone().project(G.camera);
    return [(ndc.x + 1) / 2 * frame.width, (ndc.y + 1) / 2 * frame.height];
  });
  const xs = quad.map(([x]) => x);
  const ys = quad.map(([, y]) => y);
  const left = Math.max(0, Math.ceil(Math.min(...xs)));
  const right = Math.min(frame.width - 1, Math.floor(Math.max(...xs)));
  const bottom = Math.max(0, Math.ceil(Math.min(...ys)));
  const top = Math.min(frame.height - 1, Math.floor(Math.max(...ys)));
  const lights: number[] = [];
  for (let y = bottom; y <= top; y++) {
    for (let x = left; x <= right; x++) {
      if (within(quad, x, y)) lights.push(pixelLight(frame, (y * frame.width + x) * 4));
    }
  }
  return Float32Array.from(lights);
}

/** White slivers 6 mm wide hung down `door`'s leaf, as its gaps' light would read; returns what takes them away. */
function hangSlivers(door: DoorSide): () => void {
  const material = new UnlitMaterial({ color: 0xffffff });
  const geometry = shapes.box(SLIVERS.wide, PATCH.high, SLIVERS.wide);
  const along = new Vec3(door.out.z, 0, -door.out.x);
  const slivers = Array.from({ length: SLIVERS.count }, (_, at) => {
    const sliver = new Mesh(geometry, material);
    sliver.name = 'canary sliver';
    const side = ((at + 0.5) / SLIVERS.count - 0.5) * 2 * PATCH.half;
    sliver.position.copy(door.middle).addScaledVector(along, side).addScaledVector(door.out, SLIVERS.off);
    sliver.rotation.y = Math.atan2(door.out.x, door.out.z);
    G.scene.add(sliver);
    return sliver;
  });
  return () => {
    for (const sliver of slivers) G.scene.remove(sliver);
    geometry.dispose();
    material.dispose();
  };
}

/** `door` looked at by `look`: read, and pictured round it. */
export async function lookAt(lab: Lab, door: DoorSide, look: (typeof LOOKS)[number]): Promise<StandsOut> {
  const flown = viewOf(door, look);
  flyTo(flown);
  await lab.step(SETTLE);
  if (!flewFrom(flown)) throw new Error('lab: doors: the free camera never flew where it was put');
  let frame: Canvas | null = null;
  await drawnWhole(() => {
    frame = drawFrame(lab);
  });
  const lights = patchLights(frame!, door.corners);
  if (lights.length < 2000) throw new Error(`lab: doors: the leaf's patch is ${lights.length} pixels of the frame`);
  return standsOut(lights, TIMES, LEAST);
}

/** The corners round the whole door and its frame, for the picture's crop. */
export function wholeDoor(door: DoorSide): Vec3[] {
  const along = new Vec3(door.out.z, 0, -door.out.x);
  const foot = door.corners[0].clone().addScaledVector(along, PATCH.half).setY(door.corners[0].y - PATCH.foot - 0.15);
  const reach = 1.0;
  const high = 2.75;
  return [-1, 1].flatMap((s) => [0, high].map((up) => foot.clone().addScaledVector(along, s * reach).setY(foot.y + up)));
}

/** What `doors` read: a line a door's side, its problems, its pictures, and whether its canary was caught. */
export interface DoorsRead {
  lines: string[];
  problems: string[];
  moments: Pictured[];
  caught: boolean | null;
}

/** One side of every house's door read and pictured at each hour and look. */
async function readSide(lab: Lab, id: RoomId, side: 'outside' | 'inside', canary: boolean, reads: Read[],
  moments: Pictured[]): Promise<void> {
  const door = side === 'outside' ? outsideOf(id) : insideOf(id);
  const takeDown = canary ? hangSlivers(door) : () => {};
  try {
    for (const hour of HOURS) {
      holdHour(hour);
      for (const look of LOOKS) {
        const found = await lookAt(lab, door, look);
        reads.push({ id, side, look: look.name, hour, found });
        const label = `${id} ${side}, ${look.name}, ${hour} h`;
        const notes = [`brightest ${found.top.toFixed(3)} of white, median ${found.median.toFixed(3)}`];
        moments.push(await lab.screen(label, notes, screenArea(wholeDoor(door), 24)));
      }
    }
  } finally {
    takeDown();
  }
}

/** The hero put out of the pictures: aside of house `id`'s door outside, or in its room's far corner. */
function heroAside(id: RoomId, side: 'outside' | 'inside'): void {
  if (side === 'inside') {
    const [hx, hz] = HOUSES[id].half;
    const room = G.arena.rooms[id].group;
    const spot = room.localToWorld(new Vec3(hx - 1.2, 0, -hz + 1.2));
    G.player.place(spot, 0);
    return;
  }
  const door = houseDoor(id);
  const along = new Vec3(Math.cos(door.facing), 0, -Math.sin(door.facing));
  const x = door.x + along.x * HERO_ASIDE;
  const z = door.z + along.z * HERO_ASIDE;
  G.player.place(new Vec3(x, groundHeight(x, z), z), door.facing);
}

/** Each house's door, outside and in, read and pictured; `only` the houses whose id holds it. */
export async function doors(lab: Lab, only: string, canary: boolean, evenly = false): Promise<DoorsRead> {
  const reads: Read[] = [];
  const moments: Pictured[] = [];
  const ids = ROOM_IDS.filter((id) => id.includes(only)).slice(0, canary ? 1 : undefined);
  if (!ids.length) throw new Error(`lab: doors: no house's id holds "${only}"`);
  await standAt(lab, { biome: G.arena.biome, view: 'third', village: true, hour: 12 });
  // (the lobby's crest, drawn at the top of the screen, stood over the doors' heads)
  const crest = document.querySelector<HTMLElement>('.menu-crest');
  const crestWas = crest?.style.display ?? '';
  if (crest) crest.style.display = 'none';
  takeFlight();
  const even = new AmbientLight(0xffffff, EVEN_LIGHT);
  even.name = 'lab doors even light';
  if (evenly) G.scene.add(even);
  // (the doors read as they're made: dark, the glow a hero near one lights held off, read by doorsGlow.ts)
  holdDoorGlowOff(true);
  try {
    for (const id of ids) {
      heroAside(id, 'outside');
      await readSide(lab, id, 'outside', canary, reads, moments);
      enterRoom(id);
      await lab.until(() => G.arena.room === id, 600, `lab: doors: the ${id}'s room never showed`);
      heroAside(id, 'inside');
      try {
        await readSide(lab, id, 'inside', canary, reads, moments);
      } finally {
        leaveRoom(true);
        await lab.step(2);
      }
    }
  } finally {
    endFlight();
    holdDoorGlowOff(false);
    G.scene.remove(even);
    holdHour(null);
    if (crest) crest.style.display = crestWas;
  }
  const lines = reads.map((read) => `${HOUSES[read.id].name} ${read.side}, ${read.look}, ${read.hour} h: its `
    + `brightest pixels ${read.found.top.toFixed(3)} of white (median ${read.found.median.toFixed(3)})`);
  const lit = reads.filter((read) => read.found.top > TOP_MOST && read.found.top > read.found.median * OVER_LEAF);
  const problems = lit.map((read) => `${HOUSES[read.id].name}'s door ${read.side}, ${read.look} at ${read.hour} h: `
    + `bright lines down its leaf, its brightest pixels ${read.found.top.toFixed(3)} of white, `
    + `${(read.found.top / Math.max(read.found.median, 1e-4)).toFixed(0)} times its median (at most ${TOP_MOST} `
    + `or ${OVER_LEAF} times)`);
  if (evenly) return { lines, problems: [], moments, caught: null };
  if (canary) return { lines, problems: [], moments, caught: problems.length === reads.length };
  return { lines, problems, moments, caught: null };
}
