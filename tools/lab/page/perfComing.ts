// `lab perf --coming <foe>`: a crowd of one kind of foe risen in a block ahead of the hero and walking at him, every
// one in the camera's view, the hero unhurt so the crowd stays on him (from the owner, #1149: "an honest scene where
// we are looking at foes moving towards player, so they're all in the view... use mossback or husks"). The phase
// times its frames as `perf` times any phase; this module rises the crowd and counts the foes the camera sees.
import { Vec3 } from './sceneApi.ts';
import type { Lab } from './lab';
import type { EnemyId } from '../../../src/data/enemies';
import type { Enemy } from '../../../src/entities/enemy';
import { ENEMIES } from '../../../src/data/enemies';
import { G } from '../../../src/state';
import { heroUnhurt } from './crowdTimes';
import { holdZoom } from '../../../src/core/renderer';

/** the block's nearest row ahead of the hero (m): close enough that the far rows stay in the top view */
const NEAREST_ROW = 3.5;
/** the room a foe is given in the block, in its radii: they rise apart, not pushed out of each other */
const ROOM_IN_RADII = 2.4;
/** the block four times as wide as deep: the top view sees farther across than up the screen */
const WIDE_TO_DEEP = 4;
/** the frames given to a foe's rising before the crowd is timed (s at most) */
const RISE_WAIT = 300;
/** the top view's zoom raised by this much a try until the whole crowd is in view, and the most it's raised to (the
 *  camera's far plane, 300 m, is 10 times its distance at 1) */
const ZOOM_STEP = 1.1;
const ZOOM_MOST = 9;

/** The crowd risen, and what puts the hero's hurt back. */
export interface Coming {
  foes: Enemy[];
  /** the top view's zoom the crowd was seen whole at: 1 is the game's own, more is further out */
  zoom: number;
  back: () => void;
}

/** `count` foes of `kind` risen in a block up the screen from the hero, and the hero made unhurt. */
export async function crowdComing(lab: Lab, kind: EnemyId, count: number): Promise<Coming> {
  if (!(kind in ENEMIES)) throw new Error(`perf --coming: no foe called ${kind}`);
  const hero = G.player;
  const room = ENEMIES[kind].radius * ROOM_IN_RADII;
  const columns = Math.max(1, Math.ceil(Math.sqrt(count * WIDE_TO_DEEP)));
  const ahead = upTheScreen();
  const side = new Vec3(ahead.z, 0, -ahead.x);
  const foes = Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / columns);
    const column = i % columns - (columns - 1) / 2;
    const at = hero.pos.clone()
      .addScaledVector(ahead, NEAREST_ROW + row * room)
      .addScaledVector(side, column * room);
    return lab.spawnFoe(kind, at);
  });
  const hurtBack = heroUnhurt();
  const back = (): void => {
    hurtBack();
    holdZoom(null);
  };
  try {
    await lab.until(() => foes.every((foe) => foe.spawning <= 0), RISE_WAIT, 'the crowd never rose');
    const zoom = await zoomToSeeAll(lab, foes);
    return { foes, zoom, back };
  } catch (error) {
    back();
    throw error;
  }
}

/** The living foes and how many the camera sees, and of those it doesn't, how many are past each edge. */
export interface Seen {
  alive: number;
  seen: number;
  past: { left: number; right: number; top: number; bottom: number };
}

/** The top view held at the least zoom from the game's own (1) out that sees every foe, raised a step a frame: a
 *  crowd past some 200 mossbacks doesn't fit the game's own view at 1920x1080. Returns the zoom held. */
async function zoomToSeeAll(lab: Lab, foes: Enemy[]): Promise<number> {
  let zoom = 1;
  for (;;) {
    holdZoom({ least: zoom, most: zoom });
    await lab.step(1);
    const { alive, seen } = foesSeen(foes);
    if (seen === alive || zoom >= ZOOM_MOST) return zoom;
    zoom = Math.min(ZOOM_MOST, zoom * ZOOM_STEP);
  }
}

/** The way along the ground the camera looks: up the screen from the hero, in any view (his facing pointed down
 *  it in the top view, and half the block stood past the screen's bottom). */
function upTheScreen(): Vec3 {
  const looking = G.camera.getWorldDirection(new Vec3());
  looking.y = 0;
  return looking.normalize();
}

/** How many of the living foes the camera sees: each one's middle inside the view's edges, in front of it. */
export function foesSeen(foes: Enemy[]): Seen {
  const camera = G.camera;
  const middle = new Vec3();
  let alive = 0;
  let seen = 0;
  const past = { left: 0, right: 0, top: 0, bottom: 0 };
  for (const foe of foes) {
    if (!foe.alive) continue;
    alive++;
    middle.set(foe.pos.x, foe.pos.y + foe.height * 0.5, foe.pos.z).project(camera);
    const inside = Math.abs(middle.x) <= 1 && Math.abs(middle.y) <= 1 && middle.z < 1;
    if (inside) seen++;
    if (middle.x < -1) past.left++;
    if (middle.x > 1) past.right++;
    if (middle.y > 1) past.top++;
    if (middle.y < -1) past.bottom++;
  }
  return { alive, seen, past };
}
