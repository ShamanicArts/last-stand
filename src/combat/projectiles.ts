// Generic projectile system used by player skills and enemies.
import {
  AdditiveBlending, Color, ColorRepresentation, LookMaterial, Material, Mesh, UnlitMaterial, Vec3,
} from '../engine/api/index.ts';
import * as shapes from '../engine/api/shapes/index.ts';
import { G } from '../state';
import { foesFire } from './foeFire';
import { particles, col, burst } from '../fx/particles';
import { flash, flashFree, release, type LightSlot } from '../fx/lights';
import type { Enemy } from '../entities/enemy';
import type { Player } from '../entities/player';
import { nearGlow } from '../core/materials';
import { effectLook, rgb, FX_PLAIN_VERTEX, effectShader } from '../engine/effects';
import { hurtProp, PROP_DAMAGE } from '../world/destructible';
import type { Obstacle } from '../types';
import { entry, strikesBody, strikesWithPoint, type Struck } from './strikes';
import { evades, SEEN_AHEAD, type Threat } from '../entities/evade';
import { cutVineAlong } from '../entities/throws';
import {
  beginFoeGridBatch, endFoeGridBatch, foeGridHasEvaders, foeGridMaxRadius, foeGridMaxReach, queryFoeBox, syncFoeGrid,
} from '../world/foeGrid';

const _nearFoes: Enemy[] = [];

const coreGeo = shapes.sphere(1, 12, 8);
const matCache = new Map<string, Material>();
const meshPool = new Map<Material, Mesh[]>();
const MAX_POOL_PER_MAT = 64;

/** Borrow a pooled projectile `Mesh` matching `(geo, mat)` from `G.scene` (zero `Draws.add`/`remove` churn during combat). */
export function borrowProjectileMesh(geo: typeof coreGeo, mat: Material, name = 'projectile'): Mesh {
  const bucket = meshPool.get(mat);
  if (bucket) {
    for (let i = bucket.length - 1; i >= 0; i--) {
      if (bucket[i].geometry === geo) {
        const mesh = bucket.splice(i, 1)[0];
        mesh.visible = true;
        if (mesh.parent !== G.scene) G.scene.add(mesh);
        return mesh;
      }
    }
  }
  const mesh = new Mesh(geo, mat);
  mesh.name = name;
  G.scene.add(mesh);
  return mesh;
}

function releaseProjectileMesh(mesh: Mesh): void {
  const mat = mesh.material as Material;
  let bucket = meshPool.get(mat);
  if (!bucket) {
    bucket = [];
    meshPool.set(mat, bucket);
  }
  if (bucket.length < MAX_POOL_PER_MAT) {
    mesh.visible = false;
    bucket.push(mesh);
  } else {
    G.scene.remove(mesh);
  }
}
/** A hostile bolt's core is energy, not a ball: added light, brightest in the middle, fading to a soft rim (its
 *  look, `ORB_HOOKS`). */
const ORB_DRAW = { transparent: true, blending: AdditiveBlending, depthWrite: false } as const;
/** the orb for the Rust engine (src/engine/effects.ts), the view taken in the world */
const ORB_HOOKS = FX_PLAIN_VERTEX + /* wgsl */ `
fn surface_hook(s: ptr<function, Surface>, in: VertexOut) -> bool {
  let color = m.c[0].rgb;
  let f = max(dot(normalize(in.normal), normalize(g.cam_pos.xyz - in.world)), 0.0);
  (*s).base = vec4f(color * (0.15 + 1.1 * f * f) * fx_near(in.depth), 1.0);
  (*s).fog = 0.0;
  return true;
}
`;
function coreMat(color: ColorRepresentation, intensity: number, orb: boolean): Material {
  const key = `${color}:${intensity}:${orb}`;
  let m = matCache.get(key);
  if (!m) {
    const c = new Color(color).multiplyScalar(intensity);
    m = orb ? effectLook(
        nearGlow(new LookMaterial({ ...ORB_DRAW, uniforms: { uColor: { value: c } } })),
        'bolt-orb', ORB_HOOKS, { numbers(u, out) { rgb(u, 'uColor', out, 0); } })
      : nearGlow(new UnlitMaterial({ color: c }));
    matCache.set(key, m);
  }
  return m;
}

/** Cores for the load-time warm-up: each kind shares its program (the colour is a uniform). */
export const coreSamples = (): Mesh[] => [false, true].map((orb) => new Mesh(coreGeo, coreMat(0xffffff, 4, orb)));

export interface TrailOpts { color: ColorRepresentation; colorEnd?: ColorRepresentation; intensity?: number; size?: number; rate?: number; life?: number }

export interface ProjectileOpts {
  pos: Vec3;
  /** normalized direction */
  dir: Vec3;
  speed: number;
  radius?: number;
  life?: number;
  /** hostile projectiles hit the players, friendly ones hit enemies */

  hostile?: boolean;
  /** a hostile shot's foe: any other foe it meets on its way it strikes (`onHit`: foes' friendly fire) */
  shooter?: Enemy;
  color?: ColorRepresentation;
  size?: number;
  intensity?: number;
  /** attach a dynamic light of this intensity (0 = none); a hostile bolt's only takes a free light */
  glow?: number;
  trail?: TrailOpts;
  /** steering rate towards the nearest enemy in front (rad/s-ish) */
  homing?: number;
  /** test the whole flight segment: fast, narrow arrows otherwise skip small targets at low frame rates */
  swept?: boolean;
  /** it hits only a foe it's level with (an arrow on its arc flies over heads): one whose body it meets, as drawn,
   *  before its point goes into the ground in front of it */
  level?: boolean;
  /** how far ahead of where it is it strikes (m): an arrow's point, half its length on (struck with its middle, an
   *  arrow aimed low at a foe went into the ground in front of it first) */
  point?: number;
  /** it goes on through every foe it hits (once each), stopped only by the world */
  pierce?: boolean;
  ignore?: Set<Enemy>;
  /** a mesh of its own instead of the glowing core (sized by the caller) */
  mesh?: Mesh;
  /** true when `mesh` was acquired via `borrowProjectileMesh` and should be recycled back to the pool on kill */
  pooledMesh?: boolean;
  /** every frame of its flight, after it moved (its own look: spin, trail...) */
  tick?(proj: Projectile, dt: number): void;
  onHit?(target: Enemy | Player, proj: Projectile): void;
  onExpire?(proj: Projectile): void;
  /** it met a prop's circle (`o`, on its step from `from` to `to`, its point's with a `tip`): instead of fading out where
   *  it is, it ends as this has it (true: the prop takes the blow) or flies on past that prop (false: its circle is
   *  rounder than what it draws, and missed it) */
  onProp?(o: Obstacle, proj: Projectile, from: Vec3, to: Vec3): boolean;
  /** how far ahead of where it is it meets a prop (m): an arrow's point. A projectile with one meets the props before
   *  its own flight (`tick`) can put it in the ground: tested by its middle after that, an arrow aimed low at the
   *  ranger's wall put its point in the ground at the wall's foot first and stood there, dealing nothing (from
   *  Victor's review of #647: "Sometimes arrow can fly through without dealing damage, I get it more than half the
   *  time") */
  tip?: number;
  /** how far from the middle it's gone (m, 28 by default): an arrow meets the wall itself */
  edge?: number;
  /** the hero whose shot it is: a foe that sees it coming may get out of its way (entities/evade.ts) */
  by?: Player;
  /** the foes that have seen it coming, shared by a cast's shots (a volley's arrows, a bolt's splits): each foe judged
   *  once a cast (each arrow of five judged alone, a foe got out of nearly every volley) */
  judged?: Set<Enemy>;
}

const _to = new Vec3(), _from = new Vec3(), _hits: Enemy[] = [], _along: number[] = [], _order: number[] = [];
const _heads: boolean[] = [], _struck: Struck = { head: false };
const _ahead = new Vec3(), _stepFrom = new Vec3(), _stepTo = new Vec3();
const _flat = new Vec3();

/** whether the props are met by a projectile's middle after its own flight, as before its `tip` (the lab's canary) */
let propsLate = false;

/** The lab's canary: props met by a projectile's middle after its own flight (`lab hedgeward --canary`'s played). */
export function holdPropsAfterFlight(late: boolean): void {
  propsLate = late;
}

export class Projectile {
  readonly pos: Vec3;
  readonly vel: Vec3;
  readonly speed: number;
  readonly radius: number;
  life: number;
  readonly hostile: boolean;
  /** a hostile shot's foe, which it passes through (`ProjectileOpts.shooter`) */
  readonly shooter?: Enemy;
  readonly homing: number;
  readonly swept: boolean;
  readonly level: boolean;
  readonly point: number;
  readonly pierce: boolean;
  readonly ignore: Set<Enemy>;
  readonly onHit?: ProjectileOpts['onHit'];
  /** whether the foe `onHit` is told of now was met on its head (`strikesBody`'s `onHead`: a headshot); never for one
   *  struck within its circle alone, nor for a player */
  onHead = false;
  readonly tick?: ProjectileOpts['tick'];
  /** its own mesh (not a glowing core): it may come close to the lens */
  readonly ownMesh: boolean;
  private readonly pooledMesh: boolean;
  /** the mesh's full scale */
  readonly size: number;
  readonly onExpire?: ProjectileOpts['onExpire'];
  readonly onProp?: ProjectileOpts['onProp'];
  readonly tip: number;
  /** the props it has flown past (their circles, not what they draw) */
  readonly passed = new Set<Obstacle>();
  readonly edge: number;
  readonly by?: Player;
  /** the foes that have seen it coming (each judged once a cast, `foresee`) */
  readonly judged: Set<Enemy>;
  readonly trail?: TrailOpts;
  readonly color: ColorRepresentation;
  alive = true;
  trailAcc = 0;
  readonly mesh: Mesh;
  readonly light: LightSlot | null;

  constructor(o: ProjectileOpts) {
    this.pos = o.pos.clone();
    this.vel = o.dir.clone().multiplyScalar(o.speed);
    this.speed = o.speed;
    this.radius = o.radius ?? 0.3;
    this.life = o.life ?? 2;
    this.hostile = !!o.hostile;
    this.shooter = o.shooter;
    this.homing = o.homing ?? 0;
    this.swept = !!o.swept;
    this.level = !!o.level;
    this.point = o.point ?? 0;
    this.pierce = !!o.pierce;
    this.ignore = o.ignore ?? new Set();
    this.onHit = o.onHit;
    this.tick = o.tick;
    this.ownMesh = !!o.mesh;
    this.pooledMesh = !o.mesh || !!o.pooledMesh;
    this.onExpire = o.onExpire;
    this.onProp = o.onProp;
    this.tip = o.tip ?? 0;
    this.edge = o.edge ?? 28;
    this.by = o.hostile ? undefined : o.by;
    this.judged = o.judged ?? new Set();
    this.trail = o.trail;
    this.color = o.color ?? 0xffffff;
    if (o.mesh) {
      this.mesh = o.mesh;
      this.mesh.name = 'projectile';
      this.mesh.position.copy(this.pos);
      if (this.mesh.parent !== G.scene) G.scene.add(this.mesh);
    } else {
      this.mesh = borrowProjectileMesh(coreGeo, coreMat(this.color, o.intensity ?? 4, this.hostile));
      this.mesh.scale.setScalar(o.size ?? 0.12);
      this.mesh.position.copy(this.pos);
    }
    this.size = this.mesh.scale.x;
    const lo = { color: this.color, intensity: o.glow, distance: 6, life: 1, hold: 99, follow: this.mesh };
    this.light = !o.glow ? null : this.hostile ? flashFree(lo) : flash(lo);
  }

  /** Advance; returns false once the projectile is gone. */
  update(dt: number): boolean {
    this.life -= dt;
    if (this.life <= 0) return this.expire();

    if (this.homing && !this.hostile) {
      const t = this.findTarget();
      if (t) {
        _to.set(t.pos.x - this.pos.x, 0, t.pos.z - this.pos.z).normalize().multiplyScalar(this.speed);
        this.vel.lerp(_to, Math.min(1, this.homing * dt));
        this.vel.setLength(this.speed);
      }
    }
    const px = this.pos.x, py = this.pos.y, pz = this.pos.z;
    this.pos.addScaledVector(this.vel, dt);
    this.mesh.position.copy(this.pos);
    // in first person a bolt aimed at the player flies at the lens: it shrinks away over its last metres
    // (a glowing core sooner, it would fill the view) rather than vanishing at once
    const d = this.pos.distanceTo(G.camera.position), [d0, d1] = this.ownMesh ? [0.6, 2] : [1.2, 3.5];
    const k = Math.min(1, Math.max(0, (d - d0) / (d1 - d0)));
    this.mesh.scale.setScalar(this.size * k * k * (3 - 2 * k));
    this.mesh.visible = k > 0;
    if (this.by) this.foresee(this.by);
    if (this.level && !this.hostile && this.strikeFoes(_from.set(px, py, pz))) return false;
    // (a hero's arrow low over a vine cuts it: it goes on through it only if it pierces)
    if (this.level && this.by && cutVineAlong(_from.set(px, py, pz), this.pos) && !this.pierce) return this.kill();
    // (by its point, before its own flight can put that point in the ground)
    const tipFirst = this.tip > 0 && !propsLate;
    if (tipFirst && this.meetsProp(px, py, pz)) return false;
    this.tick?.(this, dt);
    // (its own flight may end it: an arrow into the ground, past a foe it went through first, which takes it: a
    // Lancewood Shot at a ducked foe's feet went through what was left of it into the ground)
    if (!this.alive) {
      if (!this.level && !this.hostile) this.strikeFoes(_from.set(px, py, pz));
      return false;
    }

    if (this.trail) {
      const tr = this.trail;
      this.trailAcc += dt * (tr.rate ?? 90);
      const c = col(tr.color, tr.intensity ?? 2.5), ce = col(tr.colorEnd ?? tr.color, 0.4);
      while (this.trailAcc >= 1) {
        this.trailAcc -= 1;
        const f = Math.random();
        particles.glow.spawn({
          x: this.pos.x - this.vel.x * dt * f, y: this.pos.y - this.vel.y * dt * f, z: this.pos.z - this.vel.z * dt * f,
          vx: (Math.random() - 0.5) * 0.6, vy: (Math.random() - 0.5) * 0.6, vz: (Math.random() - 0.5) * 0.6,
          life: tr.life ?? 0.35, size: tr.size ?? 0.3, sizeEnd: 0.02, color: c, colorEnd: ce, drag: 3,
        });
      }
    }

    // world collision
    if (Math.hypot(this.pos.x, this.pos.z) > this.edge) return this.expire();
    if (!tipFirst && this.meetsProp(px, py, pz)) return false;

    // target collision
    if (this.hostile) {
      for (const p of G.players) {
        if (p.active && this.distanceSq(p.pos.x, p.pos.z, px, pz) < (p.radius + this.radius) ** 2) {
          this.onHit?.(p, this);
          return this.kill();
        }
      }
      const foe = this.shooter && this.foeMet(px, pz);
      if (foe) {
        this.onHit?.(foe, this);
        return this.kill();
      }
    } else if (!this.level && this.strikeFoes(_from.set(px, py, pz))) return false;
    return true;
  }

  /** The foe other than its shooter this frame's step from (`px`, `pz`) met, under its top (a hostile shot's). */
  private foeMet(px: number, pz: number): Enemy | null {
    if (!foesFire()) return null;
    const pad = this.radius + foeGridMaxRadius();
    const minX = (px < this.pos.x ? px : this.pos.x) - pad;
    const maxX = (px > this.pos.x ? px : this.pos.x) + pad;
    const minZ = (pz < this.pos.z ? pz : this.pos.z) - pad;
    const maxZ = (pz > this.pos.z ? pz : this.pos.z) + pad;
    const count = queryFoeBox(minX, minZ, maxX, maxZ, _nearFoes);
    let met: Enemy | null = null;
    for (let i = 0; i < count; i++) {
      const e = _nearFoes[i];
      if (e === this.shooter || !e.alive || e.spawning || e.tossed || e.buried || e.standIn || this.pos.y > e.height) continue;
      if (this.distanceSq(e.pos.x, e.pos.z, px, pz) < (e.radius + this.radius) ** 2) { met = e; break; }
    }
    _nearFoes.length = 0;
    return met;
  }

  /**
   * Whether this frame's step from (px, py, pz) met a prop, which then took it: only what reaches up to it (it flies
   * over low cover), by its point where it has a `tip`. True: it's gone.
   */
  private meetsProp(px: number, py: number, pz: number): boolean {
    const ahead = _ahead.copy(this.vel).setLength(propsLate ? 0 : this.tip);
    const from = _stepFrom.set(px, py, pz).add(ahead), to = _stepTo.copy(this.pos).add(ahead);
    const low = to.y - this.radius * 0.5;
    for (const o of G.arena.obstacles) {
      if (o.h <= low || this.passed.has(o) || this.stepDistanceSq(o.x, o.z, from, to) >= (o.r + this.radius * 0.5) ** 2) continue;
      if (this.onProp) {
        if (!this.onProp(o, this, from, to)) { this.passed.add(o); continue; }
        hurtProp(o, PROP_DAMAGE.bolt);
        this.kill();
        return true;
      }
      hurtProp(o, this.hostile ? PROP_DAMAGE.hostile : PROP_DAMAGE.bolt);
      this.expire();
      return true;
    }
    return false;
  }

  /** The foes that see it coming within `SEEN_AHEAD` of its flight, each judged once (`evades`): one that blinks out
   *  of its way is passed by, and one that ducks is struck only where its drawn body is left over the ground. */
  private foresee(by: Player): void {
    if (!foeGridHasEvaders()) return;
    const speed = Math.hypot(this.vel.x, this.vel.z);
    if (speed < 1e-3) return;
    const x = this.pos.x, z = this.pos.z, dx = this.vel.x * SEEN_AHEAD, dz = this.vel.z * SEEN_AHEAD;
    const pad = this.radius + foeGridMaxReach();
    const minX = x + (dx < 0 ? dx : 0) - pad;
    const maxX = x + (dx > 0 ? dx : 0) + pad;
    const minZ = z + (dz < 0 ? dz : 0) - pad;
    const maxZ = z + (dz > 0 ? dz : 0) + pad;
    const count = queryFoeBox(minX, minZ, maxX, maxZ, _nearFoes);
    let blinked = false;
    for (let i = 0; i < count; i++) {
      const e = _nearFoes[i];
      if (!e.def.evade || this.ignore.has(e) || this.judged.has(e)) continue;
      if (entry(x, z, dx, dz, e.pos.x, e.pos.z, Math.max(e.radius, e.reach.out) + this.radius) < 0) continue;
      this.judged.add(e);
      const way = { x: this.vel.x / speed, z: this.vel.z / speed };
      const threat: Threat = { kind: 'shot', x, z, way, half: this.radius };
      if (!evades(e, by, threat) || e.def.evade.how !== 'blink') continue;
      blinked = true;
      // (blinked out of the cast's way: every shot of it passes it by, a volley's other arrows too)
      for (const shot of G.projectiles) if (shot.judged === this.judged) shot.ignore.add(e);
    }
    _nearFoes.length = 0;
    if (blinked) syncFoeGrid(G.enemies);
  }

  /** The foes this frame's step from `from` strikes, struck: the first alone (true: it's gone), or going on through
   *  them each, in the order the step meets them. */
  private strikeFoes(from: Vec3): boolean {
    _hits.length = 0; _along.length = 0; _heads.length = 0;
    const pad = this.radius + this.point + foeGridMaxReach();
    const minX = (from.x < this.pos.x ? from.x : this.pos.x) - pad;
    const maxX = (from.x > this.pos.x ? from.x : this.pos.x) + pad;
    const minZ = (from.z < this.pos.z ? from.z : this.pos.z) - pad;
    const maxZ = (from.z > this.pos.z ? from.z : this.pos.z) + pad;
    const count = queryFoeBox(minX, minZ, maxX, maxZ, _nearFoes);
    for (let i = 0; i < count; i++) {
      const e = _nearFoes[i];
      if (!e.alive || e.invulnerable || this.ignore.has(e) || !e.struckBy(this.by)) continue;
      const t = this.strikes(e, from);
      if (t >= 0) { _hits.push(e); _along.push(t); _heads.push(_struck.head); }
    }
    _nearFoes.length = 0;
    if (!_hits.length) return false;
    _order.length = 0;
    for (let i = 0; i < _hits.length; i++) _order.push(i);
    _order.sort((i, j) => _along[i] - _along[j]);
    if (!this.pierce) {
      this.pos.lerpVectors(from, this.pos, _along[_order[0]]);
      this.onHead = _heads[_order[0]];
      this.onHit?.(_hits[_order[0]], this);
      this.onHead = false;
      this.kill();
      return true;
    }
    for (const i of _order) {
      this.ignore.add(_hits[i]);
      this.onHead = _heads[i];
      this.onHit?.(_hits[i], this);
    }
    this.onHead = false;
    return false;
  }

  /**
   * Where along this frame's step from `from` it strikes `e` (0..1), or -1: a level shot (an arrow) where it meets
   * its body (`strikesBody`: struck within its circle and under its height, it flew through a boss's arms and crown
   * and struck a small foe it went by); any other there or within its circle, at any height.
   */
  private strikes(e: Enemy, from: Vec3): number {
    // (by its point, cast from its middle: strikes.ts `strikesWithPoint`)
    const body = strikesWithPoint(e, from, this.pos, this.point, this.radius * 0.5, _struck);
    if (this.level) return body;
    const dx = this.pos.x - from.x, dz = this.pos.z - from.z, r = e.radius + this.radius;
    const circle = this.swept ? entry(from.x, from.z, dx, dz, e.pos.x, e.pos.z, r) : (this.distanceSq(e.pos.x, e.pos.z, from.x, from.z) < r * r ? 1 : -1);
    // (ducked, it's struck only where what's left of it stands over the ground: entities/evade.ts)
    if (circle < 0 || e.ducked > 0) return body;
    // (struck in its circle before its body is met this step, where its line goes on through the body says whether
    // it's a headshot: Lancewood Shot, which strikes by its circle, struck no head)
    if (body < 0) this.headOnAhead(e);
    return body < 0 ? circle : Math.min(body, circle);
  }

  /** Whether its line on from here meets `e`'s head before the rest of its body, across the whole of the foe's reach
   *  (into `_struck`): none if the line goes by its body. */
  private headOnAhead(e: Enemy): void {
    const across = 2 * (Math.max(e.radius, e.reach.out) + this.radius) + this.point;
    _stepTo.copy(this.vel).setLength(across).add(_stepFrom.copy(this.pos));
    _stepFrom.copy(this.vel).setLength(-across).add(this.pos);
    if (strikesBody(e, _stepFrom, _stepTo, this.radius * 0.5, _struck) < 0) _struck.head = false;
  }

  findTarget(): Enemy | null {
    let best: Enemy | null = null, bd = 49;
    const fwd = this.vel;
    const count = queryFoeBox(this.pos.x - 7, this.pos.z - 7, this.pos.x + 7, this.pos.z + 7, _nearFoes);
    for (let i = 0; i < count; i++) {
      const e = _nearFoes[i];
      if (!e.alive || e.ally || this.ignore.has(e)) continue;
      const dx = e.pos.x - this.pos.x, dz = e.pos.z - this.pos.z;
      const d = dx * dx + dz * dz;
      if (d < bd && dx * fwd.x + dz * fwd.z > 0) { bd = d; best = e; }
    }
    _nearFoes.length = 0;
    return best;
  }

  private distanceSq(x: number, z: number, px: number, pz: number): number {
    return this.stepDistanceSq(x, z, _flat.set(px, 0, pz), this.pos);
  }

  /** The square of the least distance on the ground from (x, z) to its step from `from` to `to`, or to `to` alone
   *  unless it's `swept`. */
  private stepDistanceSq(x: number, z: number, from: Vec3, to: Vec3): number {
    if (!this.swept) return (to.x - x) ** 2 + (to.z - z) ** 2;
    const dx = to.x - from.x, dz = to.z - from.z, lengthSq = dx * dx + dz * dz;
    const t = lengthSq > 0 ? Math.max(0, Math.min(1, ((x - from.x) * dx + (z - from.z) * dz) / lengthSq)) : 0;
    return (from.x + dx * t - x) ** 2 + (from.z + dz * t - z) ** 2;
  }

  expire(): false {
    this.onExpire?.(this);
    burst(this.pos, { count: 6, color: this.color, speed: 2, life: 0.3, size: 0.2 });
    return this.kill();
  }

  kill(): false {
    // (once: a shot its flight ended may still strike the foe it went through first)
    if (!this.alive) return false;
    this.alive = false;
    if (this.pooledMesh) releaseProjectileMesh(this.mesh);
    else G.scene.remove(this.mesh);
    release(this.light);
    return false;
  }
}

export function spawnProjectile(opts: ProjectileOpts): Projectile {
  const p = new Projectile(opts);
  G.projectiles.push(p);
  return p;
}

export function updateProjectiles(dt: number): void {
  const list = G.projectiles;
  if (!list.length) return;
  if (G.enemies.length) {
    beginFoeGridBatch(G.enemies);
    try {
      for (let i = list.length - 1; i >= 0; i--) {
        if (!list[i].update(dt)) list.splice(i, 1);
      }
    } finally {
      endFoeGridBatch();
    }
    return;
  }
  for (let i = list.length - 1; i >= 0; i--) {
    if (!list[i].update(dt)) list.splice(i, 1);
  }
}

export function clearProjectiles(): void {
  for (const p of G.projectiles) if (p.alive) p.kill();
  G.projectiles.length = 0;
  for (const bucket of meshPool.values()) {
    for (let i = 0; i < bucket.length; i++) G.scene.remove(bucket[i]);
    bucket.length = 0;
  }
  meshPool.clear();
}

// (its effect's shader listed for the engine as this module loads: joined with the other effects')
effectShader('bolt-orb', ORB_HOOKS);
