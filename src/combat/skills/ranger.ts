// Bow shots; damage follows the usual co-op authority checks. An arrow flies as one does: as fast as the draw sent it
// (a bow's string drives it about in proportion to how far it was drawn), on the lower ballistic arc that crosses its
// target at a man's chest, turning to follow its path, and where it ends it stays (fx/stuckArrows): in the ground, a
// wooden prop, the thicket, a tree beyond it or a foe's body, or off stone onto the floor. The wall is met where it's
// drawn (world/wall.ts): an arrow over it flies on. The ranger's
// other skills: arrowRain.ts, quarryMark.ts, snarebloom.ts (an arrow of these that blooms into vines), strawman.ts.
import {
  AdditiveBlending, Color, DoubleSide, floats, Geometry, Mesh, Node, UnlitMaterial, Vec3,
} from '../../engine/api/index.ts';
import { G } from '../../state';
import { borrowProjectileMesh, spawnProjectile, type Projectile, type TrailOpts } from '../projectiles';
import { hitEnemy } from '../damage';
import type { Blow } from '../fling';
import { addEffect } from '../../fx/effects';
import { nearGlow } from '../../core/materials';
import { burst, debris, particles, col } from '../../fx/particles';
import { sfx } from '../../core/audio';
import { groundHeight } from '../../world/arena';
import { arrowGeometry, ARROW, pullAt } from '../../entities/models/bow';
import { glintMotes, warmGlintMotes } from '../../fx/glintMotes';
import { showLaser, warmLaser, LASER_POINTS } from '../../fx/aimLaser';
import { entry, strikesBody, strikesWithPoint } from '../strikes';
import { arrowMat, stickAt, stickIn, glance, floorIsStone, propIsStone, propSurface, warmStuck, SINK } from '../../fx/stuckArrows';
import { pastWall } from '../../world/edge';
import { FOUNTAIN, inBasin } from '../../world/fountain';
import { wallHit } from '../../world/wall';
import { clamp, rand } from '../../util';
import { tunable } from '../../core/tuning';
import { FULL_DRAW } from '../../data/balance';
import { DUMMY_SACK_BOTTOM } from '../../data/foes/dummy';
import type { Obstacle } from '../../types';
import type { Enemy } from '../../entities/enemy';
import type { Player } from '../../entities/player';
import type { InstantSkill, Needs } from './types';
import { queryFoeBox } from '../../world/foeGrid';

const _loosedFoes: Enemy[] = [];

export const GRAVITY = 9.81;
/** a shot goes through the point aimed at, as though it were no nearer than NEAR (m), no steeper than MAX_PITCH (rad: out
 *  of the draw's reach it falls short) and no further down than MIN_PITCH */
const NEAR = 0.5, MIN_PITCH = -0.6;
export const MAX_PITCH = 0.6;
export const FWD = new Vec3(0, 0, 1);
const _v = new Vec3(), _p = new Vec3(), _d = new Vec3(), _e = new Vec3(), _n = new Vec3();
export { arrowMat };
export const arrowMesh = (): Mesh => new Mesh(arrowGeometry(), arrowMat);
/** an arrow out through a gate, under its arch, is gone this far past the wall (m) */
const GATE_DEPTH = 2, GATE_TOP = 4.5;
/** an arrow's flight ends this far out whatever happens (m): past the furthest trees round the Thornwood */
export const ARROW_EDGE = 62;

/** a streak of light behind an arrow (a shaft is a few pixels from the top-down view, and a fast one is gone in two frames):
 *  two crossed strips along +z from its tail (z = -1, dark: it's added light) to its point (z = 0, bright), seen from any side */
export const streakGeo = (() => {
  const pos: number[] = [], col: number[] = [], w = 0.05;
  for (const [ax, ay] of [[1, 0], [0, 1]]) {
    const v = (sx: number, z: number) => [sx * w * ax, sx * w * ay, z];
    for (const q of [v(-1, -1), v(1, -1), v(1, 0), v(-1, -1), v(1, 0), v(-1, 0)]) { pos.push(...q); const b = q[2] === 0 ? 1 : 0; col.push(b, b, b); }
  }
  const g = new Geometry();
  g.setAttribute('position', floats(pos, 3)); g.setAttribute('color', floats(col, 3));
  return g;
})();
const streakOf = (color: number, k: number, opacity = 1) => nearGlow(new UnlitMaterial({ color: new Color(color).multiplyScalar(k), vertexColors: true, transparent: true, opacity, blending: AdditiveBlending, depthWrite: false, side: DoubleSide }));
export const streakMat = streakOf(0xe6efc4, 2.2);

/** The angle above level (the lower of the two arcs) that takes an arrow at `v` from `from` through `target`, the point
 *  aimed at (`y` its height over the floor under it): the floor, a log, a foe's head, whatever was under the aim (aimed at
 *  a man's chest over the floor, a log was shot over and a shot at the floor flew on). No steeper than MAX_PITCH (out of
 *  the draw's reach it falls short) and no further down than MIN_PITCH (the pose's reach). */
export function launchPitch(from: Vec3, target: Vec3, v: number, minPitch = MIN_PITCH): number {
  const d = Math.max(NEAR, Math.hypot(target.x - from.x, target.z - from.z)), h = groundHeight(target.x, target.z) + target.y - from.y;
  const v2 = v * v, disc = v2 * v2 - GRAVITY * (GRAVITY * d * d + 2 * h * v2);
  return disc < 0 ? MAX_PITCH : clamp(Math.atan((v2 - Math.sqrt(disc)) / (GRAVITY * d)), minPitch, MAX_PITCH);
}

/** Aim the released arrow and its preview exactly at an exposed dummy post, even up close. */
function releaseAngles(player: Player, origin: Vec3, target: Vec3, speed: number): {
  yaw: number; pitch: number;
} {
  const dummyPost = player.aimFoe?.def.dummy && target.y > 0 && target.y < DUMMY_SACK_BOTTOM;
  const yaw = dummyPost
    ? Math.atan2(target.x - origin.x, target.z - origin.z)
    : player.shotHeading(origin, target);
  const pitch = launchPitch(origin, target, speed, dummyPost ? -Math.PI / 2 : MIN_PITCH);
  return { yaw, pitch };
}

/**
 * Where the pose's shot is aimed from: the nocked arrow's middle as it stands at full draw aimed level, in the hero's
 * frame (m: `ahead` of him, to his `side` as +x is to a hero facing +z, `up` from his feet), not the arrow as posed.
 * The pose tips the arrow by the angle it's given, its middle swinging about a metre between the least and the most, so
 * aimed from the arrow as posed at a point on a prop within a metre of it, each frame's angle moved the arrow to where
 * the next frame's turned it back, and the bow and the trunk flickered between two poses (#317; `lab bowprop`, which
 * holds these to the arrow at a level draw). The preview and the arrow loosed still aim from the arrow itself: read
 * once a frame, they move nothing. `steady` 0 aims the pose from the arrow as posed again (the lab's canary).
 */
const SHOT_FROM = tunable('shotFrom', { ahead: 0.55, side: -0.1, up: 1.58, steady: 1 });

/** The point the pose's shot is aimed from (`SHOT_FROM`); through the eyes, the arrow in view as before. */
export function shotFrom(player: Player): Vec3 {
  if (!SHOT_FROM.steady || player.eyes) return player.castPoint;
  const facing = player.facing, sin = Math.sin(facing), cos = Math.cos(facing);
  const { ahead, side, up } = SHOT_FROM;
  return new Vec3(player.pos.x + ahead * sin + side * cos, player.obj.position.y + up, player.pos.z + ahead * cos - side * sin);
}

/**
 * Where a shot is loosed from: the nocked arrow (`castPoint`), or, where a prop or a foe stands between his body and the
 * arrow (he's pressed against it, the arrow's middle at or past its near face), the point over his feet at the arrow's height,
 * so the flight starts outside the prop and meets it. Loosed from inside it, the drawn-surface test (`propSurface`,
 * cast from the arrow) found no face before it, and the arrow and its aim preview went on through the prop (from
 * Victor on #640: "laser goes through, it should not"; `lab bowprop`).
 */
export function loosedFrom(player: Player): Vec3 {
  const arrow = player.castPoint, bx = player.pos.x, bz = player.pos.z, dx = arrow.x - bx, dz = arrow.z - bz;
  for (const o of G.arena.obstacles) {
    if (o.h <= arrow.y) continue;
    if (entry(bx, bz, dx, dz, o.x, o.z, o.r) >= 0) return _loosed.set(bx, arrow.y, bz);
  }
  // (a foe he stands against as well: a training dummy close by, from Victor and play, "should not go through when
  // standing close"; a short one too, as an arrow aimed down at it from inside its body passed it: a thornling, 1.1 m
  // tall under the arrow's 1.3, pressed against him. Loosed at the arrow's height, a shot aimed past it still goes over)
  // (from his back, not his middle: a foe's arms reach past its circle into his middle, which the shot then met from
  // inside and passed: `lab shots --close`)
  const way = Math.hypot(dx, dz) || 1, back = player.radius / way;
  const minX = Math.min(bx, arrow.x), maxX = Math.max(bx, arrow.x);
  const minZ = Math.min(bz, arrow.z), maxZ = Math.max(bz, arrow.z);
  queryFoeBox(minX, minZ, maxX, maxZ, _loosedFoes);
  for (let i = 0; i < _loosedFoes.length; i++) {
    const e = _loosedFoes[i];
    if (!e.alive || !e.struckBy(player)) continue;
    if (entry(bx, bz, dx, dz, e.pos.x, e.pos.z, e.radius) >= 0) {
      _loosedFoes.length = 0;
      return _loosed.set(bx - dx * back, arrow.y, bz - dz * back);
    }
  }
  _loosedFoes.length = 0;
  return arrow;
}
const _loosed = new Vec3();

/** An arrow coming down at `tip` going `dir` at `vel`: into the ground, or off it if it's stone. */
export function intoGround(tip: Vec3, vel: Vec3): void {
  tip.y = groundHeight(tip.x, tip.z);
  if (floorIsStone(tip.x, tip.z)) { glance(tip, vel, _n.set(0, 1, 0)); return; }
  stickAt(tip, _d.copy(vel).normalize(), SINK.ground);
  sfx.arrowLand('earth');
}

/** Whether an arrow's point at `at` is in the village fountain's water. */
export const inWater = (at: Vec3): boolean => G.arena.place === 'village' && at.y <= FOUNTAIN.water && inBasin(at.x, at.z);

/** how steep an arrow rests on the basin's floor, a share straight down: the water takes its speed and it settles leaning,
 *  all of it under the surface (standing, half of it rose out of the water and read as drawn over it, a review); how far it
 *  stays off the pedestal and the basin's wall (m), and how far its point goes into the floor */
const RESTS_AT = -0.4;
const OFF_PEDESTAL = 0.62;
const OFF_RIM = 0.1;
const INTO_BASIN = 0.02;
const _down = new Vec3();
const _floor = new Vec3();

/** An arrow into the water at `at` going `vel`: a splash, and it rests on the basin's floor there, under the water (from
 *  play, "arrow rain should cause some arrows underwater"). */
export function intoWater(at: Vec3, vel: Vec3): void {
  debris(_floor.set(at.x, FOUNTAIN.water, at.z), { count: 6, color: 0xcfe4e8, speed: 1.6, size: 0.06, life: 0.4 });
  _down.copy(vel).setY(0).normalize().multiplyScalar(Math.sqrt(1 - RESTS_AT * RESTS_AT)).setY(RESTS_AT);
  _floor.copy(at).setY(FOUNTAIN.floor);
  const out = Math.hypot(_floor.x, _floor.z) || 1;
  const kept = clamp(out, OFF_PEDESTAL, (FOUNTAIN.r - FOUNTAIN.rim) * Math.cos(Math.PI / 8) - OFF_RIM) / out;
  _floor.x *= kept;
  _floor.z *= kept;
  stickAt(_floor, _down, INTO_BASIN);
  sfx.arrowLand('water');
}

/** An arrow into a prop met on its circle at `at`, going `vel`: off it if it's stone, else into it (and down with it when it
 *  breaks), where it draws its surface. False if the arrow's line misses what it draws (past a log's end, between a
 *  cluster's caps): it flies on (dropped there, it lay on the floor short of the log). */
export function intoProp(o: Obstacle, at: Vec3, vel: Vec3): boolean {
  // (where it really meets the prop: met on its circle, an arrow went most of its length into a stump wider than that)
  const dir = _d.copy(vel).normalize(), hit = propSurface(o, at, dir, _n);
  if (!hit) return false;
  if (propIsStone(o)) { glance(hit, vel, _n); return true; }
  stickAt(hit, dir, SINK.prop, o);
  sfx.arrowLand('wood');
  return true;
}

/** An arrow into a foe, struck at `at` going `vel`: it lodges in the body where it meets it, riding it until the body
 *  dissolves; if the line misses the body's surface (the foe's circle is rounder than it), aimed in at its middle. */
/** An arrow's blow on what it kills: carried on along its flight, rising or falling as it flew (one coming down from
 *  high hardly throws it at all: it drops where it stood), where it struck. */
export function arrowBlow(e: Enemy, at: Vec3, vel: Vec3, force: number): Blow {
  const flat = Math.hypot(vel.x, vel.z) || 1e-3;
  return {
    dir: { x: vel.x, z: vel.z }, lift: clamp(vel.y / flat, -0.8, 0.4) + 0.12, force: force * Math.max(0.25, flat / (vel.length() || 1)),
    at: clamp((at.y - e.obj.position.y) / e.height, 0, 1), on: { x: at.x, z: at.z },
  };
}

export function intoFoe(e: Enemy, at: Vec3, vel: Vec3): void {
  if (!e.hasRig) return;
  // (it rides the body as it falls, until the body dissolves)
  const dir = _d.copy(vel).normalize(), gone = () => !e.obj.parent || (!e.alive && e.model.kit.u.uDissolve.value > 0.25);
  if (stickIn(e.obj, _e.copy(at).addScaledVector(dir, -2), dir, gone)) return;
  const y = clamp(at.y, e.obj.position.y + e.height * 0.2, e.obj.position.y + e.height * 0.85);
  _v.set(e.pos.x - at.x, 0, e.pos.z - at.z);
  if (_v.lengthSq() < 1e-6) _v.set(-dir.x, 0, -dir.z);
  _v.normalize();
  stickIn(e.obj, _e.set(e.pos.x - _v.x * (e.radius + 1), y, e.pos.z - _v.z * (e.radius + 1)), _v, gone);
}

const _hit = wallHit();
/** Whether a flight's step from `a` to `b` goes out through a gate, under its arch, into the portal: it's gone. */
function throughGate(a: Vec3, b: Vec3): boolean {
  const w1 = pastWall(G.arena.biome, b.x, b.z, _n);
  if (!w1.gate || w1.by <= GATE_DEPTH || b.y > GATE_TOP) return false;
  return pastWall(G.arena.biome, a.x, a.z, _n).by <= GATE_DEPTH;
}

export type BowDef = Needs<'damage' | 'missiles' | 'spread' | 'speed' | 'range'>;
/** an arrow's speed at a draw `k` (0..1 of its time) */
const arrowSpeed = (def: BowDef, k: number): number => def.speed * pullAt(k);

const _prev = new Vec3();
/** An arrow's flight each frame: falling, turning to follow its path (its vanes keep it so), into the ground point first
 *  (off it on stone), and into the wall where it's drawn (off it if it's stone, into the thicket or a tree beyond it)
 *  or out through a gate. */
function fly(proj: Projectile, dt: number): void {
  _prev.copy(proj.pos).addScaledVector(proj.vel, -dt);
  proj.vel.y -= GRAVITY * dt;
  _v.copy(proj.vel).normalize();
  proj.mesh.quaternion.setFromUnitVectors(FWD, _v);
  _p.copy(proj.pos).addScaledVector(_v, ARROW / 2);
  if (_p.y <= groundHeight(_p.x, _p.z)) { intoGround(_p, proj.vel); proj.kill(); return; }
  if (inWater(_p)) { intoWater(_p, proj.vel); proj.kill(); return; }
  _prev.addScaledVector(_v, ARROW / 2);
  if (throughGate(_prev, _p)) { proj.kill(); return; }
  if (!G.arena.wall.cast(_prev, _p, _hit)) return;
  if (_hit.stone) glance(_hit.point, proj.vel, _hit.normal);
  else { stickAt(_hit.point, _v, SINK.prop); sfx.arrowLand('wood'); }
  proj.kill();
}

/** An arrow meeting a prop: where its point crossed into the prop's circle on its step from `from` to `to`. */
function arrowProp(o: Obstacle, proj: Projectile, from: Vec3, to: Vec3): boolean {
  const dx = to.x - from.x, dz = to.z - from.z;
  const t = Math.max(0, entry(from.x, from.z, dx, dz, o.x, o.z, o.r));
  return intoProp(o, _p.lerpVectors(from, to, t), proj.vel);
}

/** An arrow's way off the bow: heading `yaw`, `pitch` above level. */
const shotDir = (yaw: number, pitch: number): Vec3 => new Vec3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));

const warmArrows = (): Node[] => [arrowMesh(), ...warmStuck(), new Mesh(streakGeo, streakOf(GLINT, 1)), ...warmLaser(), ...warmGlintMotes()];

/** the aim preview's flight is stepped as the arrow's is, a frame at 60 fps (swept, as its collisions are) */
const PREVIEW_DT = 1 / 60;
const _a = new Vec3(), _b = new Vec3(), _w = new Vec3(), _c = new Vec3(), _wn = new Vec3();
const _tip = new Vec3();


/**
 * The path an arrow loosed now would fly (as `fly` and the projectile's own collisions have it): from `origin` along
 * `dir` at `v`, falling, until it sticks in the ground, meets a prop it doesn't clear or the arena's edge, or (unless it
 * goes on through them) a foe. Returns its points and where it strikes (null if it only runs out).
 */
function flightPath(origin: Vec3, dir: Vec3, v: number, radius: number, pierce: boolean): { pts: Vec3[]; end: Vec3 | null } {
  const pts = [origin.clone()], pos = _a.copy(origin), vel = _w.copy(dir).multiplyScalar(v), passed = new Set<Obstacle>();
  const contact = (end: Vec3) => {
    pts.push(end);
    return { pts, end };
  };
  while (pts.length < LASER_POINTS) {
    const px = pos.x, py = pos.y, pz = pos.z;
    pos.addScaledVector(vel, PREVIEW_DT);
    // Bodies and props are tested with the tip before gravity turns the arrow this frame.
    const ahead = _e.copy(vel).setLength(ARROW / 2);
    _c.set(px, py, pz).add(ahead);
    _b.copy(pos).add(ahead);
    let first = Infinity;
    if (!pierce) {
      for (const en of G.enemies) {
        // (struck as the arrow strikes: a rival of his own side passed through, a partner by friendly fire not)
        if (!en.alive || en.invulnerable || !en.struckBy(G.player)) continue;
        const hit = strikesWithPoint(en, _tip.set(px, py, pz), pos, ARROW / 2, radius * 0.5);
        if (hit >= 0) first = Math.min(first, hit);
      }
      if (first <= 1) return contact(new Vec3().lerpVectors(_c, _b, first));
    }
    const low = _b.y - radius * 0.5, tx = _b.x - _c.x, tz = _b.z - _c.z;
    let propEnd: Vec3 | null = null;
    for (const o of G.arena.obstacles) {
      if (o.h <= low || passed.has(o)) continue;
      const k = entry(_c.x, _c.z, tx, tz, o.x, o.z, o.r + radius * 0.5);
      if (k < 0 || k >= first) continue;
      const c = Math.max(0, entry(_c.x, _c.z, tx, tz, o.x, o.z, o.r));
      const surface = propSurface(o, _tip.lerpVectors(_c, _b, c), _e.copy(vel).normalize(), _wn);
      if (!surface) { passed.add(o); continue; }
      first = k;
      propEnd = surface;
    }
    if (propEnd) return contact(propEnd);

    // Ground, water and walls follow the flight update, as they do in fly().
    vel.y -= GRAVITY * PREVIEW_DT;
    ahead.copy(vel).setLength(ARROW / 2);
    _c.set(px, py, pz).add(ahead);
    _b.copy(pos).add(ahead);
    const floor = groundHeight(_b.x, _b.z);
    if (_b.y <= floor || inWater(_b)) {
      const water = _b.y > floor;
      const g0 = _c.y - (water ? FOUNTAIN.water : groundHeight(_c.x, _c.z));
      const g1 = _b.y - (water ? FOUNTAIN.water : floor);
      return contact(new Vec3().lerpVectors(_c, _b, g0 > 0 ? g0 / (g0 - g1) : 0));
    }
    if (throughGate(_c, _b)) return { pts, end: null };
    if (G.arena.wall.cast(_c, _b, _hit)) return contact(_hit.point.clone());
    pts.push(_b.clone());
  }
  return { pts, end: null };
}

/** The aim preview of a drawn shot on the local hero's own screen: each arrow's path if it were loosed now
 *  (no weaker than the least draw, as it would leave), shown through `fx/aimLaser`. */
function previewShot(player: Player, def: BowDef, k: number, radius: number, pierce: boolean): void {
  if (!player.local) return;
  const origin = loosedFrom(player).clone(), target = player.aim, v = arrowSpeed(def, Math.max(k, def.minDraw ?? 0));
  const { yaw, pitch } = releaseAngles(player, origin, target, v);
  const paths = [];
  for (let i = 0; i < def.missiles; i++) paths.push(flightPath(origin, shotDir(yaw + (i - (def.missiles - 1) / 2) * def.spread, pitch), v, radius, pierce));
  showLaser(paths);
}

/** a piercing shot's tracer: its longest (m), and how long it fades once the arrow's gone (s) */
const TRACE = 14, TRACE_FADE = 0.3;
const GLINT = 0xf3dc9a;

/** how far each hero's shot was drawn last frame (its ready sound as it reaches full) */
const drawnTo = new WeakMap<Player, number>();
/**
 * Every drawn shot's arrowhead once the bow is drawn to full, the sign the shot strikes hardest (Lancewood Shot
 * harder still): motes of light drawn in onto it until it's loosed (fx/glintMotes.ts, seen in every view), and the
 * bow's ready sound as it comes to full. Nothing while it's drawn: shown then too, the light didn't say when it was
 * full. (Glow particles fade out within 3.5 m of the camera, so through the eyes they showed nothing; a star of light
 * on the head and bursts of glints as it came to full read as a bright spark.)
 */
function drawGlint(player: Player, k: number): void {
  const was = drawnTo.get(player) ?? 0;
  drawnTo.set(player, k);
  if (k < FULL_DRAW) return;
  glintMotes(player);
  if (was < FULL_DRAW && player.local) sfx.bowReady();
}

/** the casts whose arrows' taking from the quiver, and whose draw, have been heard */
const fetched = new WeakSet<object>(), drawing = new WeakSet<object>();
/** the share of a fetch, and of a shot's follow-through, at which the arrow is heard onto the string */
const NOCKED_AT = 0.9, RELOADED_AT = 0.7;

/**
 * A drawn shot's own sounds, for the archer's ears alone (the hero on this screen): its arrows taken from the quiver,
 * if the string had too few, and the bow creaking as it bends, until the shot is loosed or let down. Watched, as
 * nothing says a cast ended.
 */
function drawSound(player: Player, def: BowDef, k: number): void {
  const cast = player.casting;
  if (!cast || !player.local || player.quiet) return;
  if (cast.nockT && !fetched.has(cast)) { fetched.add(cast); fetchSound(player, cast.nockT, def.missiles); }
  if (k <= 0 || drawing.has(cast)) return;
  drawing.add(cast);
  const hush = sfx.bowDraw((cast.drawT ?? def.draw ?? 1) * (1 - k), def.missiles > 1 || def.falloff ? 1 : 0);
  if (hush) addEffect({ update: () => { if (!cast.fired && player.casting === cast) return true; hush(); return false; }, dispose: hush });
}

/** `n` arrows heard out of the quiver and onto the string over the `fetch` s it takes (the archer's ears alone). */
export function fetchSound(player: Player, fetch: number, n: number): void {
  if (player.local && !player.quiet) sfx.nock(fetch * NOCKED_AT, n);
}

/** The next arrow heard onto the string in the `after` s that follow a shot (the archer's ears alone). */
export function reloadSound(player: Player, after: number): void {
  if (player.local && !player.quiet) sfx.nock(after / (1 + player.stats.castSpeed / 100) * RELOADED_AT);
}

/** a drawn shot's damage drawn less than full: the square of the draw, or in step with it (`cast`, `drawCurve`) */
export const SHORT_DRAW = 'less drawn short';

/** A drawn shot as it's held: where it would fly, its arrowhead's glint at full draw and the bow's sounds (`radius`
 *  the arrow's, `pierce` a shot through foes). */
export function chargingShot(player: Player, def: BowDef, k: number, radius = 0.22, pierce = false): void {
  previewShot(player, def, k, radius, pierce);
  drawGlint(player, k);
  drawSound(player, def, k);
}

/** A drawn shot's way off the bow at `target` for a draw of `power`: where from, how fast, and its heading and pitch;
 *  its glint let go. */
export function loosing(player: Player, def: BowDef, target: Vec3, power: number): {
  origin: Vec3; v: number; pull: number; yaw: number; pitch: number;
} {
  const origin = loosedFrom(player).clone(), pull = pullAt(power), v = arrowSpeed(def, power);
  drawnTo.delete(player);
  return { origin, v, pull, ...releaseAngles(player, origin, target, v) };
}

/** What an arrow loosed by `looseArrow` does besides its own strike. */
export interface ArrowHooks { onHit?(enemy: Enemy, proj: Projectile): void; trail?: TrailOpts }

/**
 * One arrow off the bow from `origin` along heading `yaw` and `pitch` at `v`, as Nockshot's flies: striking the
 * first foe it meets for `damage` (a headshot always critical), sticking where it ends. `judged`: the volley its
 * foes see coming as one (entities/evade.ts).
 */
export function looseArrow(
  player: Player, def: BowDef, from: { origin: Vec3; v: number; yaw: number; pitch: number },
  damage: number, knock: number, pull: number, judged: Set<Enemy>, hooks: ArrowHooks = {},
): Projectile {
  const dir = shotDir(from.yaw, from.pitch);
  const mesh = borrowProjectileMesh(arrowGeometry(), arrowMat, 'projectile');
  mesh.scale.setScalar(1);
  mesh.quaternion.setFromUnitVectors(FWD, dir);
  return spawnProjectile({
    pos: from.origin, dir, speed: from.v, radius: 0.22, life: 4, mesh, pooledMesh: true, color: 0xd3bf8d, swept: true, level: true, point: ARROW / 2, tip: ARROW / 2, tick: fly, edge: ARROW_EDGE, onProp: arrowProp, by: player, judged,
    trail: hooks.trail,
    onHit(enemy, proj) {
      intoFoe(enemy as Enemy, proj.pos, proj.vel);
      // (one that strikes the head is a headshot, always a critical hit: #750)
      hitEnemy(enemy as Enemy, damage, { by: player, skill: def, tags: def.tags, type: 'physical', knock, head: proj.onHead,
      at: proj.pos,
        from: { x: proj.pos.x - proj.vel.x, z: proj.pos.z - proj.vel.z }, flight: proj.vel,
        blow: arrowBlow(enemy as Enemy, proj.pos, proj.vel, 0.9) });
      burst(proj.pos, { count: 6, color: 0xd3bf8d, speed: 2, life: 0.2, size: 0.07 });
      sfx.arrowHit(0.6 + 0.4 * pull);
      hooks.onHit?.(enemy as Enemy, proj);
    },
  });
}

export const bowShot: InstantSkill = {
  anim: 'bow', warm: warmArrows, cutsVines: true,
  pitch: (player, def, k, target) => launchPitch(shotFrom(player), target, arrowSpeed(def as BowDef, k)),
  hits(rawDef) {
    const def = rawDef as BowDef;
    const arrows = def.missiles > 1 ? `${def.missiles} arrows, ` : '';
    return [{ per: 'arrow', base: def.damage, least: 0, type: 'physical', note: `${arrows}at full draw, ${SHORT_DRAW}` }];
  },
  charging(player, def, k) { chargingShot(player, def as BowDef, k); },
  cast(player, rawDef, target, power) {
    const def = rawDef as BowDef, from = loosing(player, def, target, power), pull = from.pull;
    // (the string gives the arrow the energy the bow stored, which goes with the square of the draw: that is its blow;
    // a skill may take it in step with the draw instead, `drawCurve`, so a quick shot is worth loosing)
    const damage = def.damage * pull ** (def.drawCurve ?? 2), knock = (def.knock ?? 0) * pull;
    // (a volley seen coming as one: entities/evade.ts)
    const judged = new Set<Enemy>();
    for (let i = 0; i < def.missiles; i++) {
      const yaw = from.yaw + (i - (def.missiles - 1) / 2) * def.spread;
      looseArrow(player, def, { ...from, yaw }, damage, knock, pull, judged);
    }
    if (def.missiles > 1) sfx.fan(pull); else sfx.bow(pull);
    reloadSound(player, def.castTime);
  },
};

/**
 * Lancewood Shot: drawn while held like any shot, and driven through every foe in its line, each one it passes
 * through taking less (`falloff`); loosed at full draw it strikes harder (`fullBonus`), its arrowhead glinting there
 * as every drawn shot's does. Props and walls still stop it.
 */
export const piercingShot: InstantSkill = {
  anim: 'bow', warm: warmArrows, pitch: bowShot.pitch, cutsVines: true,
  hits(rawDef) {
    const def = rawDef as BowDef & Needs<'falloff'>;
    const bonus = def.fullBonus ?? 0;
    const shares = def.falloff.map((share) => `${Math.round(share * 100)}%`).join(', ');
    const note = `at full draw (+${Math.round(bonus * 100)}%), ${SHORT_DRAW}; each foe it passes through takes less: ${shares}`;
    return [{ per: 'foe', base: def.damage * (1 + bonus), least: 0, type: 'physical', note }];
  },
  charging(player, def, k) {
    previewShot(player, def as BowDef, k, 0.24, true);
    drawGlint(player, k);
    drawSound(player, def as BowDef, k);
  },
  cast(player, rawDef, target, power) {
    const def = rawDef as BowDef & Needs<'falloff'>, origin = loosedFrom(player).clone(), pull = pullAt(power), v = arrowSpeed(def, power);
    const full = power >= FULL_DRAW;
    drawnTo.delete(player);
    const damage = def.damage * pull * pull * (full ? 1 + (def.fullBonus ?? 0) : 1), knock = (def.knock ?? 0) * pull;
    const { yaw, pitch } = releaseAngles(player, origin, target, v);
    const dir = shotDir(yaw, pitch);
    const mesh = borrowProjectileMesh(arrowGeometry(), arrowMat, 'projectile');
    mesh.scale.setScalar(1);
    mesh.quaternion.setFromUnitVectors(FWD, dir);
    let through = 0;
    const pr = spawnProjectile({
      // (through everything on its line, short foes too: it flies near level, and over the nearest heads a line shot missed them)
      pos: origin, dir, speed: v, radius: 0.24, life: 3, mesh, pooledMesh: true, color: 0xd3bf8d, swept: true, pierce: true, tip: ARROW / 2, tick: fly, edge: ARROW_EDGE, onProp: arrowProp, by: player,
      trail: { color: GLINT, colorEnd: 0x5a4020, intensity: full ? 1.3 : 0.55, size: full ? 0.13 : 0.08, rate: full ? 90 : 40, life: 0.28 },
      onHit(enemy, proj) {
        const share = def.falloff[Math.min(through++, def.falloff.length - 1)];
        hitEnemy(enemy as Enemy, damage * share, { by: player, skill: def, tags: def.tags, type: 'physical', knock: knock * share,
          head: proj.onHead, at: proj.pos,
          from: { x: proj.pos.x - proj.vel.x, z: proj.pos.z - proj.vel.z }, flight: proj.vel,
          blow: arrowBlow(enemy as Enemy, proj.pos, proj.vel, full ? 1.3 : 1) });
        burst(proj.pos, { count: 8, color: 0xd3bf8d, speed: 2.4, life: 0.22, size: 0.07 });
        debris(proj.pos, { count: 3, color: 0x6a4a2a, speed: 2, size: 0.05, life: 0.5 });
        sfx.arrowHit(full ? 1.3 : 0.7 + 0.4 * pull, true);
      },
    });
    // its line through the pack, a streak behind the arrow from the bow, fading once it's down
    const mat = streakOf(GLINT, full ? 1.6 : 0.9), trace = new Mesh(streakGeo, mat), from = origin.clone();
    trace.frustumCulled = false; G.scene.add(trace);
    let gone = 0;
    addEffect({
      update(dt) {
        if (pr.alive) {
          _d.copy(pr.pos).addScaledVector(_e.copy(pr.vel).normalize(), ARROW / 2);
          trace.position.copy(_d); trace.quaternion.setFromUnitVectors(FWD, _e);
          trace.scale.set(full ? 1.4 : 1, full ? 1.4 : 1, Math.min(TRACE, _d.distanceTo(from)));
        } else gone += dt;
        mat.opacity = 1 - gone / TRACE_FADE;
        return gone < TRACE_FADE;
      },
      dispose() { G.scene.remove(trace); mat.dispose(); },
    });
    sfx.lancewood(pull, full);
    reloadSound(player, def.castTime);
  },
};
