// Breakable scenery: low props (stumps, logs, boulders, drums, gravestones, sarcophagi) have hit points
// and give way to focused fire, an enemy's included, so nobody can sit behind one for the whole wave.
// A prop is one or more of the obstacle circles; when it breaks its circles leave the biome's list (the
// flow field is rebuilt from `state.rev`), its mesh goes, and rubble flies. Tall props (the trees round the ring, pillars,
// walls, the lights) stay. The fight's owner deals the damage (`simulates`); a co-op guest is told which
// prop's health (`setPropSink` / `setPropLife`). A damaged prop shows a bar for a few seconds. A new run brings everything back (`restoreProps`).
// A prop raised in the fight (the ranger's Hedgeward: `raiseProp`) is one like any other, worn by the same hits; and
// every breakable prop is worn by the foes' blows that land on it (`hurtPropsNear`), and broken outright by a big foe
// walking into it (`trampleProps`: from the owner, "Big enemies should break it by simply walking over it").
import { Hit, InstancedMesh, Mat4, Mesh, Node, PointLight, Points, Raycaster, Vec3 } from '../engine/api/index.ts';
import type { Obstacle } from '../types';
import type { Updater } from './props';
import { simulates, hurtsProps } from '../net/role';
import type { Player } from '../entities/player';
import { burst, debris, smokePuff } from '../fx/particles';
import { rubble, BREAKS, type RubbleKind } from '../fx/rubble';
import { addShake } from '../core/renderer';
import { sfx } from '../core/audio';
import { G } from '../state';
import { anchorLabel, removeLabel } from '../ui/floaters';
import { ORDER, type Label } from '../ui/overlay/layer';
import { gaugeArt } from '../ui/overlay/bars';
import { AHEAD } from '../engine/pipelinesAside';

export interface Prop {
  id: number;
  life: number;
  max: number;
  broken: boolean;
  color: number;
  /** what it's made of: the pieces it breaks into */
  kind: RubbleKind;
  /** its circles, and the biome's list they stand in */
  parts: Obstacle[];
  list: Obstacle[];
  hide(): void;
  show(): void;
  /** what it draws, met by a ray (an arrow finds where it goes in: the circles are only rough) */
  raycast(ray: Raycaster, hits: Hit[]): void;
  /** each mesh it draws, its world matrix up to date (its top's shape, `propTopAt`) */
  surfaces(visit: (mesh: Mesh) => void): void;
  chipT: number;
  /** game time of the last damage, and its health bar while it shows */
  hurtT: number;
  bar: Label | null;
  /** how its health is told to every game, where its index in the biome's list isn't the same on each (a prop raised
   *  in the fight: by where it stands); none: by `id` */
  tell?: (life: number) => void;
}

/** Bumped whenever the set of obstacles changes, so the navigation grid follows */
export const state = { rev: 0 };

/** How much one strike takes off a prop's `hp`: a player's bolt, an enemy's bolt, a melee swing (a hero's or a foe's
 *  blow, its slam), a second of the Void Lance */
export const PROP_DAMAGE = { bolt: 1, hostile: 0.5, swing: 1, beam: 3, /** a blast (a Starfall shard) */ blast: 2, /** a nova, a war cry */ burst: 4, /** per second, in a channelled area (Maelstrom, Tempest) */ zone: 3, /** a charge running one down */ trample: 3 };
/** a foe this wide or wider (m, its body's radius: the Brute 0.8, the Hulk 0.75, the bosses) breaks a breakable prop
 *  it walks into */
export const TRAMPLES_FROM = 0.7;

let propSink: (id: number, life: number) => void = () => {};
/** the fight's owner reports each prop's health as it changes (0: broken) */
export function setPropSink(fn: typeof propSink): void { propSink = fn; }

/** a bar shows this long after the last damage, then fades */
const BAR_SHOWN = 5, BAR_FADE = 0.6;

/** A biome's breakable props, made as it's built */
export class PropSet {
  readonly list: Prop[] = [];
  constructor(private obstacles: Obstacle[]) {}
  /** The obstacle circles pushed since `from` (an index into the list) become one prop of `hp`. `hide` /
   *  `show` take its look away and bring it back. */
  add(from: number, hp: number, color: number, look: PropLook, kind: RubbleKind = 'stone'): void {
    const parts = this.obstacles.slice(from);
    const prop: Prop = { id: this.list.length, life: hp, max: hp, broken: false, color, kind, parts, list: this.obstacles, chipT: 0, hurtT: -1e9, bar: null, ...look };
    for (const o of parts) o.prop = prop;
    this.list.push(prop);
  }
}

const _p = new Vec3();
/** how a prop is hidden, shown and met by a ray */
export type PropLook = {
  hide(): void; show(): void; raycast(ray: Raycaster, hits: Hit[]): void;
  surfaces(visit: (mesh: Mesh) => void): void;
};
/** the meshes' surfaces a ray meets (not a glow's points) */
const castAll = (objs: Node[]) => (ray: Raycaster, hits: Hit[]): void => {
  for (const o of objs) o.traverse((c) => { if ((c as Mesh).isMesh && c.visible) (c as Mesh).raycast(ray, hits); });
};
/** each of the meshes shown (not a glow's points), its world matrix up to date */
const surfacesOf = (objs: Node[]) => (visit: (mesh: Mesh) => void): void => {
  for (const o of objs) {
    o.updateWorldMatrix(true, true);
    o.traverse((c) => { if ((c as Mesh).isMesh && c.visible) visit(c as Mesh); });
  }
};
/** hide / show for one instance of an InstancedMesh (call once the instance is placed) */
export function instanceLook(mesh: InstancedMesh, i: number): PropLook {
  const m = new Mat4();
  mesh.getMatrixAt(i, m);
  const gone = new Mat4().makeScale(1e-4, 1e-4, 1e-4).setPosition(_p.setFromMatrixPosition(m));
  const set = (to: Mat4): void => { mesh.setMatrixAt(i, to); mesh.instanceMatrix.needsUpdate = true; };
  // (a ray against this instance alone: its geometry where the instance stands)
  const one = new Mesh(mesh.geometry, mesh.material);
  one.matrixAutoUpdate = false;
  const placed = (): Mesh => {
    mesh.updateWorldMatrix(true, false);
    one.matrixWorld.multiplyMatrices(mesh.matrixWorld, m);
    return one;
  };
  const raycast = (ray: Raycaster, hits: Hit[]): void => placed().raycast(ray, hits);
  return { hide: () => set(gone), show: () => set(m), raycast, surfaces: (visit) => visit(placed()) };
}
/** hide / show for plain meshes (they're kept out of the shadow bake, so they cast for themselves) */
export function meshLook(...meshes: Node[]): PropLook {
  for (const m of meshes) m.userData.noBake = true;
  return { hide: () => meshes.forEach((m) => { m.visible = false; }), show: () => meshes.forEach((m) => { m.visible = true; }), raycast: castAll(meshes), surfaces: surfacesOf(meshes) };
}

const centre = (p: Prop, out: Vec3): Vec3 => {
  out.set(0, 0, 0);
  for (const o of p.parts) out.x += o.x, out.z += o.z;
  return out.multiplyScalar(1 / Math.max(1, p.parts.length)).setY(Math.min(1, Math.max(...p.parts.map((o) => o.h)) * 0.5));
};

/** Wear a prop down by `amount` (only where the fight is simulated). Returns true if it broke. */
export function hurtProp(o: Obstacle, amount: number): boolean {
  const p = o.prop;
  if (!p || p.broken || !simulates()) return false;
  p.life -= amount;
  if (p.life <= 0) { breakProp(p); tellLife(p, 0); return true; }
  showBar(p);
  const now = performance.now();
  if (now - p.chipT > 140) {
    p.chipT = now;
    tellLife(p, Math.round(p.life * 10) / 10);
    debris(centre(p, _p), { count: 3, color: p.color, speed: 3, size: 0.12, life: 0.7 });
    rubble(_p.x, _p.z, { count: 1, color: p.color, kind: p.kind, radius: 0.4, height: 0.3, size: 0.1, speed: 2 });
    sfx.chip(p.kind);
  }
  return false;
}

/** A prop's health told to every game: by its own way, or its index in the biome's list. */
const tellLife = (p: Prop, life: number): void => (p.tell ? p.tell(life) : propSink(p.id, life));

/** An area attack of `by` (a circle at x, z): every prop it touches takes `amount`, once per call (a `seen`
 *  set makes it once for a moving one, like Crescent's) */
export function hurtPropsIn(by: Player, x: number, z: number, radius: number, amount: number, seen?: Set<Prop>): void {
  if (!hurtsProps(by)) return;
  hurtPropsNear(x, z, radius, amount, seen);
}

const _hurtSeen = new Set<Prop>();
let _breakRef: Obstacle[] | null = null;
let _breakRev = -1;
const _breakables: Obstacle[] = [];

/** Cached list of currently-unbroken breakable obstacles (rebuilt only on biome load or prop break/raise). */
function liveBreakables(): readonly Obstacle[] {
  const obs = G.arena.obstacles;
  if (obs !== _breakRef || state.rev !== _breakRev) {
    _breakRef = obs;
    _breakRev = state.rev;
    _breakables.length = 0;
    for (let i = 0; i < obs.length; i++) {
      const o = obs[i];
      if (o.prop && !o.prop.broken) _breakables.push(o);
    }
  }
  return _breakables;
}

/** Every prop a circle at (x, z) touches takes `amount`, once per call: a foe's blow or slam landing there, or a
 *  hero's area (`hurtPropsIn`). Where the fight is simulated alone (`hurtProp`). */
export function hurtPropsNear(x: number, z: number, radius: number, amount: number, seen?: Set<Prop>): void {
  const list = liveBreakables();
  if (list.length === 0) return;
  const hit = seen ?? _hurtSeen;
  if (!seen) _hurtSeen.clear();
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    const p = o.prop;
    if (!p || p.broken || hit.has(p)) continue;
    const dx = o.x - x, dz = o.z - z, lim = radius + o.r;
    if (dx * dx + dz * dz > lim * lim) continue;
    hit.add(p);
    hurtProp(o, amount);
  }
  if (!seen) _hurtSeen.clear();
}
/** A big foe's body of `radius` at (x, z) breaking every breakable prop it walks into (`TRAMPLES_FROM`): as it's kept
 *  off the props, before it's pushed off one. Where the fight is simulated alone (`hurtProp`). */
export function trampleProps(x: number, z: number, radius: number): void {
  if (radius < TRAMPLES_FROM) return;
  const list = liveBreakables();
  if (list.length === 0) return;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    const p = o.prop;
    if (!p || p.broken) continue;
    const dx = o.x - x, dz = o.z - z, lim = o.r + radius;
    if (dx * dx + dz * dz >= lim * lim) continue;
    hurtProp(o, p.life);
  }
}

/**
 * A breakable prop raised in the fight (a hero's wall): its circles `parts` into the arena's obstacles from now on,
 * worn and broken as every other prop is, its health told to every game by `tell`. Not one of the biome's: a new run
 * doesn't bring it back, and it goes for good when broken or lowered (`lowerProp`).
 */
export function raiseProp(parts: Obstacle[], hp: number, color: number, look: PropLook, kind: RubbleKind,
  tell: (life: number) => void): Prop {
  const list = G.arena.obstacles;
  const prop: Prop = { id: -1, life: hp, max: hp, broken: false, color, kind, parts, list, chipT: 0, hurtT: -1e9, bar: null, tell, ...look };
  for (const o of parts) o.prop = prop;
  list.push(...parts);
  state.rev++;
  return prop;
}

/** A prop raised in the fight taken away whole (its wave cleared, a newer one raised): its circles out, no rubble. */
export function lowerProp(p: Prop): void {
  hideBar(p);
  let changed = false;
  for (const o of p.parts) {
    const i = p.list.indexOf(o);
    if (i >= 0) { p.list.splice(i, 1); changed = true; }
  }
  if (changed) state.rev++;
}

/** A prop's health as the fight's owner reports it (a co-op guest) */
export function setPropLife(p: Prop, life: number): void {
  if (life <= 0) { breakProp(p); return; }
  p.life = life;
  showBar(p);
}

/** The bar over a damaged prop: unlike a foe's red one it's a stone-coloured, notched gauge with a diamond,
 *  and it goes a few seconds after the last blow */
function showBar(p: Prop): void {
  p.hurtT = G.time;
  if (!p.bar) {
    const bar = p.bar = anchorLabel(ORDER.bar, () => {
      const age = G.time - p.hurtT;
      if (p.broken || age > BAR_SHOWN + BAR_FADE) { hideBar(p); return null; }
      bar.alpha = age <= BAR_SHOWN ? 1 : 1 - (age - BAR_SHOWN) / BAR_FADE;
      // over its top, but no higher than a man: a pillar's own top is off the frame when close to it
      return centre(p, new Vec3()).setY(Math.min(2.2, Math.max(...p.parts.map((o) => o.h)) + 0.3));
    }, true);
  }
  p.bar.show(gaugeArt(p.life / p.max));
}
function hideBar(p: Prop): void { removeLabel(p.bar); p.bar = null; }

/** hide / show for everything a builder put in `group` (built into it instead of the scene): its meshes go
 *  (and stay out of the shadow bake), its animation stops (the `updaters` it added since `from`), and its
 *  lights go dark but stay in the scene, since a different light count would recompile every shader */
export function groupLook(group: Node, updaters: Updater[], from: number): PropLook {
  const lights: [PointLight, number][] = [], shown: Node[] = [];
  group.traverse((o) => {
    if ((o as PointLight).isPointLight) lights.push([o as PointLight, (o as PointLight).intensity]);
    else if ((o as Mesh).isMesh || (o as Points).isPoints) { shown.push(o); o.userData.noBake = true; }
  });
  let gone = false;
  for (let i = from; i < updaters.length; i++) { const u = updaters[i]; updaters[i] = (dt, t) => { if (!gone) u(dt, t); }; }
  return {
    hide() { gone = true; for (const o of shown) o.visible = false; for (const [l] of lights) l.intensity = 0; },
    show() { gone = false; for (const o of shown) o.visible = true; for (const [l, v] of lights) l.intensity = v; },
    raycast: castAll(shown.filter((o) => (o as Mesh).isMesh)),
    surfaces: surfacesOf(shown.filter((o) => (o as Mesh).isMesh)),
  };
}

/** The prop goes: its circles, its mesh, and a burst of rubble */
export function breakProp(p: Prop): void {
  if (p.broken) return;
  p.broken = true; p.life = 0;
  p.hide();
  hideBar(p);
  for (const o of p.parts) { const i = p.list.indexOf(o); if (i >= 0) p.list.splice(i, 1); }
  AHEAD.propsRev = ++state.rev;
  // (a kind with a break of its own, a wall of stakes, sets its pieces itself, `BREAKS` in fx/rubble.ts)
  const own = BREAKS[p.kind];
  const c = centre(p, _p), size = own ? own.as : Math.max(...p.parts.map((o) => o.r)) + p.parts.length * 0.25;
  // the prop comes apart: chunks that fly, bounce and lie a few seconds before they crumble away
  const reach = Math.max(...p.parts.map((o) => Math.hypot(o.x - c.x, o.z - c.z) + o.r));
  const height = Math.min(2, Math.max(...p.parts.map((o) => o.h))) * 0.7;
  if (own) rubble(c.x, c.z, { count: own.count, color: p.color, kind: p.kind, radius: reach * own.spread, height, size: own.size, speed: own.speed });
  else rubble(c.x, c.z, { count: Math.min(36, Math.round(8 + size * 10) * (p.kind === 'wood' ? 1.4 : 1)), color: p.color, kind: p.kind, radius: reach * 0.8, height, size: 0.16 + size * 0.09, speed: 2.5 + size });
  debris(c, { count: 8, color: p.color, speed: 4 + size * 2, size: 0.14 });
  smokePuff(c, { count: 4 + Math.round(size * 3), color: p.color, alpha: 0.4, size: 0.8 + size * 0.4, sizeEnd: 2 + size, life: 1.2, speed: 1.6 });
  burst(c, { count: 6, color: 0xffd9a0, intensity: 1.5, speed: 4, life: 0.35, size: 0.1, gravity: 8 });
  addShake(0.06 + size * 0.05);
  sfx.crumble();
}

/** Bring every prop of the set back (a new run, the lobby) */
export function restoreProps(props: Prop[]): void {
  let changed = false;
  for (const p of props) {
    if (!p.broken && p.life === p.max) continue;
    p.life = p.max;
    hideBar(p);
    if (p.broken) { p.broken = false; p.list.push(...p.parts); p.show(); }
    changed = true;
  }
  if (changed) AHEAD.propsRev = ++state.rev;
}
