// Enemy behaviors. Each AI sets e.desired (velocity), e.targetFacing via
// e.faceTo(), and starts timed actions whose events apply the effects.
// An enemy goes for its target (e.target, the nearest player in the fight). What its attacks look
// like goes through `fx`, which co-op guests replay: their copies of the enemies don't think.
import { Vec3 } from '../engine/api/index.ts';
import { syncCrowdUnder } from '../engine/crowd';
import { G } from '../state';
import { DAMAGE_COLORS, FOE_SPACE, FRIENDLY_FIRE, partyScale, STRIKE_MOVING } from '../data/balance';
import { foeFire, foesFire } from '../combat/foeFire';
import { simulates } from '../net/role';
import { hurtPlayer, DAMAGE_TYPES, type Attacker } from '../combat/damage';
import { spawnProjectile, type Projectile } from '../combat/projectiles';
import { sporeOrb, sporeOrbTick } from '../fx/sporeOrb';
import { riftBolt, riftBoltTick, riftBoltLaunch, riftBoltImpact, riftBoltFizzle } from '../fx/riftBolts';
import { telegraph, shockwave, decal, groundFlash } from '../fx/effects';
import { burst, debris, smokePuff } from '../fx/particles';
import { flash } from '../fx/lights';
import { addShake } from '../core/renderer';
import { sfx } from '../core/audio';
import { rand } from '../util';
import { navTarget, lineClear, propAcross, steerClear, MARGIN } from '../world/navigation';
import { hasFoeInLine, nearestBlockingFoe, queryFoeBox, type BlockingFoeHit } from '../world/foeGrid';
import { lures, lureAt, type Lure } from '../combat/lures';
import { hurtProp, hurtPropsNear, PROP_DAMAGE, setPropLife, TRAMPLES_FROM } from '../world/destructible';
import { wardAt } from '../world/wards';
// Circular (spawner -> enemy -> enemyAI -> spawner) but only used at runtime, which is safe.
import { spawnEnemy } from './spawner';
import {
  MAX_SWARM_LAVA, MAX_SWARM_VINES, activeLavaCount, activeVineCount, lavaChunk, lavaFlight, releaseFrom, vineAt,
} from './throws';
import { phaseBegun } from './bossKit';
import { AI_TABLE, FX_TABLE, type FoeFx } from './foeKit';
import './allFoes';
import type { Enemy } from './enemy';
import type { Player } from './player';
import type { DamageType, EnemyAIKind } from '../types';
import { BOSS_AI, ENEMIES, type EnemyId } from '../data/enemies';

const _dir = new Vec3();
const _way = { x: 0, z: 0 };
const _blockHit: BlockingFoeHit = { foe: null, hitR: 0 };
const _slamHits: Enemy[] = [];
/** O(1) enemy lookup by id, rebuilt lazily once per game tick to avoid O(N) `G.enemies.find` per swing/bolt/slam. */
const _byId = new Map<number, Enemy>();
let _byIdAt = -1;
export function enemyById(id: number): Enemy | undefined {
  if (_byIdAt !== G.time || _byId.size !== G.enemies.length) {
    _byId.clear();
    for (let i = 0; i < G.enemies.length; i++) {
      const e = G.enemies[i];
      _byId.set(e.id, e);
    }
    _byIdAt = G.time;
  }
  return _byId.get(id);
}
/** Per-frame attack-token budgets in dense swarms so hundreds of stacked foes don't spawn 1,000+ vines/slams/bolts at once. */
let _swarmSwingsAt = -1, _swarmSwings = 0;
let _swarmSlamsAt = -1, _swarmSlams = 0;
let _swarmThrowsAt = -1, _swarmThrows = 0;
let _swarmBoltsAt = -1, _swarmBolts = 0;
let _swarmSlamFxAt = -1, _swarmSlamFx = 0;
function takeSwarmMeleeToken(): boolean {
  if (G.enemies.length < 100) return true;
  if (_swarmSwingsAt !== G.time) { _swarmSwingsAt = G.time; _swarmSwings = 0; }
  if (_swarmSwings >= 14) return false;
  _swarmSwings++;
  return true;
}
function takeSwarmSlamToken(): boolean {
  if (G.enemies.length < 60) return true;
  if (_swarmSlamsAt !== G.time) { _swarmSlamsAt = G.time; _swarmSlams = 0; }
  if (_swarmSlams >= 2) return false;
  _swarmSlams++;
  return true;
}
function takeSwarmThrowToken(what: 'lava' | 'vine'): boolean {
  if (G.enemies.length < 60) return true;
  if (what === 'vine' ? activeVineCount() >= MAX_SWARM_VINES : activeLavaCount() >= MAX_SWARM_LAVA) return false;
  if (_swarmThrowsAt !== G.time) { _swarmThrowsAt = G.time; _swarmThrows = 0; }
  if (_swarmThrows >= 2) return false;
  _swarmThrows++;
  return true;
}
function takeSwarmBoltToken(): boolean {
  if (G.enemies.length < 60) return true;
  if (G.projectiles.length >= 48) return false;
  if (_swarmBoltsAt !== G.time) { _swarmBoltsAt = G.time; _swarmBolts = 0; }
  if (_swarmBolts >= 4) return false;
  _swarmBolts++;
  return true;
}

/** Move along (dx, dz), bent round any obstacle ahead within `reach` (by default ~1s of walking). */
export function seek(e: Enemy, dx: number, dz: number, dist: number, speedMul = 1, reach = e.speed * speedMul): void {
  if (dist < 1e-3) return;
  steerClear(e.pos.x, e.pos.z, e.radius, dx / dist, dz / dist, Math.max(reach, e.radius + 1), _way);
  roundFoes(e, _way, Math.min(dist, FOE_SPACE.look), e.speed * speedMul);
  e.desired.set(_way.x * e.speed * speedMul, 0, _way.z * e.speed * speedMul);
}

/** The heading `way` (unit) of foe `e` turned onto the tangent round the nearest foe within `reach` ahead holding it
 *  up (`FOE_SPACE`), on the side it already passes on, as `steerClear` goes round a prop: a pack's back ones come
 *  round its front ones, and a quick one round a brute, closing on the hero from the sides. */
function roundFoes(e: Enemy, way: { x: number; z: number }, reach: number, speed: number): void {
  // In dense swarms (>=120 foes), skip quadratic tangent steering around packed neighbors; separation handles spreading.
  const n = G.enemies.length;
  if (n >= 150) return;
  const maxPasses = n >= 80 ? 1 : 2;
  let ux = way.x, uz = way.z;
  let last: Enemy | null = null;
  for (let pass = 0; pass < maxPasses; pass++) {
    if (!nearestBlockingFoe(e, ux, uz, way.x, way.z, reach, speed, last, _blockHit)) break;
    const hit = _blockHit.foe!, hitR = _blockHit.hitR;
    last = hit;
    const ox = hit.pos.x - e.pos.x, oz = hit.pos.z - e.pos.z, d = Math.hypot(ox, oz);
    if (d < 1e-3) break;
    const s = ox * uz - oz * ux >= 0 ? 1 : -1;
    const a = s * (d > hitR ? Math.asin(hitR / d) : Math.PI / 2);
    const c = Math.cos(a), sn = Math.sin(a), bx = ox / d, bz = oz / d;
    ux = bx * c - bz * sn; uz = bx * sn + bz * c;
  }
  _blockHit.foe = null;
  way.x = ux; way.z = uz;
}

/** Head for the target, around whatever stands between; with no way round left, through the breakable prop in the
 *  way (from the owner: "small mobs supposed to always go around unless they can't (all blocked)"). */
export function chase(e: Enemy, speedMul = 1): void {
  const p = e.target!;
  if (!navTarget(e.pos.x, e.pos.z, e.radius, p.pos.x, p.pos.z, p.slot, _way) && breakThrough(e)) return;
  // the line to the waypoint is already clear: look no further than it
  const dx = _way.x - e.pos.x, dz = _way.z - e.pos.z, d = Math.hypot(dx, dz);
  seek(e, dx, dz, d, speedMul, Math.min(d, e.speed * speedMul));
}

/** how far into its blow's reach a foe breaking its way through comes up to the prop (m) */
const BREAK_IN = 0.2;

/** A foe with no way round to its target walking up to the breakable prop across its line and striking it with its
 *  own blow, a prop's swing (dealt where the fight is simulated alone, `hurtProp`). False if none is in its way. */
function breakThrough(e: Enemy): boolean {
  const p = e.target!.pos, o = propAcross(e.pos.x, e.pos.z, p.x, p.z, e.radius);
  if (!o) return false;
  const dx = o.x - e.pos.x, dz = o.z - e.pos.z, d = Math.hypot(dx, dz);
  e.faceTo(o.x, o.z);
  if (d > o.r + e.radius + Math.min(e.def.range, 1.2) - BREAK_IN) {
    seek(e, dx, dz, d, 1, Math.min(d, e.speed));
    return true;
  }
  if (e.action || e.cd > 0) return true;
  e.cd = e.def.cooldown;
  const d2 = e.def, hit = d2.windup / (d2.windup + d2.recover);
  e.startAction('attack', d2.windup + d2.recover, [[hit, () => { if (o.prop && !o.prop.broken) hurtProp(o, PROP_DAMAGE.swing); }]]);
  return true;
}

/** Height a hostile bolt flies at. */
const BOLT_Y = 1.1;
/** A bolt leaves the caster's tip wherever it is and settles to BOLT_Y over this many metres. */
const SETTLE = 2.2;
/** Would a bolt from this enemy reach the target, or hit an obstacle first? (It flies over low cover.) */
function canShoot(e: Enemy): boolean {
  const p = e.target!.pos, r = (e.def.projectile?.radius ?? 0.3) * 0.5;
  return lineClear(e.pos.x, e.pos.z, p.x, p.z, r, BOLT_Y - r);
}

/** Whether another foe stands across the line of fire from `e` to its target (`FRIENDLY_FIRE.clear` past both
 *  bodies): a shot there would strike it. */
function foeInLine(e: Enemy): boolean {
  // (foes' fire off in the room: a shot passes them by)
  if (!foesFire()) return false;
  const p = e.target!.pos, r = (e.def.projectile?.radius ?? 0.3) + FRIENDLY_FIRE.clear;
  return hasFoeInLine(e, p.x, p.z, r);
}

/** Whether `target` is a foe (a shot or a slam struck one of its own) and not a hero. */
const isFoe = (target: Enemy | Player): target is Enemy => !('cls' in target);

/**
 * A foe's attack landing on another foe (`FRIENDLY_FIRE`): dealt where the fight is simulated (a guest's copy
 * shows it as the host's reports have it), never on a dummy, a duel's stand-in or one rising or under the floor.
 */
export function strayHit(foe: Enemy, damage: number, type: DamageType, from: Vec3): void {
  if (!foesFire() || !simulates()) return;
  if (!foe.alive || foe.spawning || foe.buried || foe.def.dummy || foe.standIn) return;
  foe.takeDamage(damage * foeFire.share, { type, from });
}

/** A foe's bolt striking what it met: a hero (his own game hurts him) or another foe. */
function boltStruck(target: Enemy | Player, damage: number, type: DamageType, pos: Vec3, by: Attacker): void {
  if (isFoe(target)) strayHit(target, damage, type, pos);
  else hurtPlayer(target, damage, type, pos, by);
}

// --- what attacks look like -----------------------------------------------------------
/** Where co-op sends each attack effect to the guests (set by net/sync on the host). */
let fxSink: ((name: FxName, args: number[]) => void) | null = null;
export function setFxSink(fn: typeof fxSink): void { fxSink = fn; }

/**
 * The visible side of enemy attacks, by name with plain numeric arguments, so a co-op guest can
 * replay each one as the host plays it. Each game judges the hits in them on its own player, as
 * its own screen shows the blow (combat/damage `hurtPlayer`).
 */
const CORE_FX = {
  strike(x: number, z: number) {
    burst(new Vec3(x, 1.1, z), { count: 10, color: 0xff3020, speed: 4, life: 0.35, size: 0.2 });
  },
  /** enemy `id`'s blow at the player in `slot`, judged by that player's game where it shows the enemy (dazed there,
   *  by its own hero's blink on its way to the host, it strikes no one) */
  melee(id: number, slot: number, damage: number) {
    const e = enemyById(id), p = G.player;
    if (!e || p.slot !== slot || !p.active || e.dazed > 0) return;
    const dist = Math.hypot(p.pos.x - e.pos.x, p.pos.z - e.pos.z);
    if (dist >= e.def.range + p.radius + 0.3 || !e.inFront(p.pos.x, p.pos.z, 1.3)) return;
    hurtPlayer(p, damage, e.def.damageType, e.pos, { foe: e, attack: 'strike' });
    FX.strike(p.pos.x, p.pos.z);
  },
  /** enemy `id`'s slam; whoever stands in it is hit (`damage` of DAMAGE_TYPES[`type`]) */
  slam(x: number, z: number, radius: number, color: number, boss: number, damage = 0, type = 4, id = -1) {
    // (it wears the breakable props it lands on, as a hero's blow does: dealt where the fight is simulated alone)
    if (damage > 0) hurtPropsNear(x, z, radius, PROP_DAMAGE.swing);
    const pos = new Vec3(x, 0, z);
    const p = G.player;
    const slammer = id >= 0 ? enemyById(id) ?? null : null;
    if (damage > 0 && p.active && Math.hypot(p.pos.x - x, p.pos.z - z) < radius + p.radius) {
      hurtPlayer(p, damage, DAMAGE_TYPES[type], pos, { foe: slammer, attack: 'slam' });
    }
    // (and every other foe in its ring, a boss's own guard too: `FRIENDLY_FIRE`; its own kind too unless it spares
    // them, `sparesItsKind`: a brute's slam leaves brutes standing)
    if (damage > 0) {
      const spared = slammer?.def.sparesItsKind ? slammer.type : null;
      const hitCount = queryFoeBox(x - radius, z - radius, x + radius, z + radius, _slamHits);
      for (let i = 0; i < hitCount; i++) {
        const o = _slamHits[i];
        if (o.id === id || o.type === spared || Math.hypot(o.pos.x - x, o.pos.z - z) >= radius + o.radius) continue;
        strayHit(o, damage, DAMAGE_TYPES[type], pos);
      }
      _slamHits.length = 0;
    }
    const heavySwarm = !boss && G.enemies.length >= 100;
    if (_swarmSlamFxAt !== G.time) { _swarmSlamFxAt = G.time; _swarmSlamFx = 0; }
    _swarmSlamFx++;
    if (!heavySwarm || _swarmSlamFx <= 3) {
      shockwave(pos, { color, intensity: 2.5, from: 0.5, to: radius * 1.15, life: 0.5 });
      if (!heavySwarm) shockwave(pos, { color: 0xffffff, intensity: 1, from: 0.2, to: radius * 0.8, life: 0.3 });
      groundFlash(pos, { color, intensity: 2, radius: radius * 1.1, life: 0.4 });
      debris(pos, { count: heavySwarm ? 10 : 22, speed: radius * 2 });
      smokePuff(pos, { count: heavySwarm ? 4 : 10, color: 0x1a1612, size: 1.4, sizeEnd: 3.5, speed: radius });
      if (!heavySwarm || _swarmSlamFx <= 1) decal(pos, { type: 'scorch', size: radius * 1.1, life: heavySwarm ? 3 : 8 });
      flash({ color, intensity: 40, distance: radius * 4, life: 0.35, pos: { x, y: 1.5, z } });
      addShake(boss ? 0.8 : 0.45);
      sfx.slam();
    }
  },
  /** a bolt from enemy `id` (its damage rides along for the game that deals it) */
  bolt(id: number, ox: number, oz: number, angle: number, damage: number, oy = BOLT_Y) {
    const e = enemyById(id);
    const pj = e?.def.projectile;
    if (!e || !pj) return;
    _dir.set(Math.sin(angle), 0, Math.cos(angle));
    // the trail's many overlapping particles add up, so it dims with the square of glow
    const glow = pj.glow ?? 1, size = pj.radius * (pj.core ?? 0.7), type: DamageType = e.def.damageType;
    const by = { foe: e, attack: 'bolt' } as const;
    const onHit = (target: Enemy | Player, proj: Projectile) => {
      boltStruck(target, damage, type, proj.pos, by);
      burst(proj.pos, { count: 16, color: pj.color, speed: 4, life: 0.4, size: 0.3 });
      if (pj.look === 'spore') smokePuff(proj.pos, { count: 6, color: pj.trail, alpha: 0.4, size: 0.6, sizeEnd: 1.8, life: 0.9, rise: 0.4 });
    };
    const oy0 = Math.min(2, Math.max(0.7, oy)), pos = new Vec3(ox, oy0, oz);
    // out of the pod, then level: hits and the clear-shot check assume BOLT_Y
    const settle = (p: Projectile): void => { p.pos.y = BOLT_Y + (oy0 - BOLT_Y) * Math.max(0, 1 - Math.hypot(p.pos.x - ox, p.pos.z - oz) / SETTLE); };
    if (pj.look === 'void' || pj.look === 'magma') {
      const look = pj.look, acc = { t: 0, a: 0 }, smoke = pj.trail ?? 0x100818;
      riftBoltLaunch(look, pos, pj.color, size);
      spawnProjectile({
        pos, dir: _dir, speed: pj.speed, radius: pj.radius, life: 3, hostile: true, shooter: e, color: pj.color, mesh: riftBolt(look, pj.color, size),
        tick: (p, dt) => { settle(p); riftBoltTick(look, p.mesh, p.pos, p.vel, pj.color, smoke, dt, acc); },
        onHit: (target, proj) => { boltStruck(target, damage, type, proj.pos, by); riftBoltImpact(look, proj.pos, pj.color, smoke, size); },
        onExpire: (proj) => riftBoltFizzle(look, proj.pos, pj.color, smoke, size),
      });
      return;
    }
    if (pj.look === 'spore') {
      const acc = { t: 0 }, smoke = pj.trail ?? 0x2c4a1c;
      spawnProjectile({
        pos, dir: _dir, speed: pj.speed, radius: pj.radius, life: 3, hostile: true, shooter: e, color: pj.color, mesh: sporeOrb(pj.color, size),
        tick: (p, dt) => { settle(p); sporeOrbTick(p.mesh, p.pos, pj.color, smoke, dt, acc); }, onHit,
      });
      return;
    }
    spawnProjectile({
      pos, dir: _dir, speed: pj.speed, radius: pj.radius, life: 3, hostile: true, shooter: e,
      color: pj.color, size, intensity: 3.5 * glow, glow: 2, tick: settle,
      trail: { color: pj.color, colorEnd: pj.trail ?? 0x200030, intensity: 1.3 * glow * glow, size: size * 2.3, rate: 60, life: 0.4 },
      onHit,
    });
  },
  /** the red ring where a slam will land; it goes if the enemy dies or is dazed before it lands */
  tele(id: number, x: number, z: number, radius: number, dur: number, color: number) {
    const tg = telegraph({ x, z }, radius, dur, color);
    const e = enemyById(id);
    e?.onDeath.push(() => tg.cancel());
    e?.onDazed.push(() => tg.cancel());
  },
  /** a hero's wall's health as the fight's owner deals it (a prop raised in the fight, world/wards.ts: found by where
   *  it stands, as its index in the biome's list differs from game to game) */
  ward(x: number, z: number, life: number) {
    const ward = wardAt(x, z);
    if (ward) setPropLife(ward.prop, life);
  },
  /** a blow landing on a lure (combat/lures.ts) */
  lureHit(x: number, z: number) {
    lureAt(x, z)?.struck();
    sfx.strawHit();
  },
  summon(x: number, z: number, color: number) {
    shockwave({ x, z }, { color, intensity: 3, from: 1, to: 8, life: 0.8 });
    addShake(0.4);
  },
  cast() { sfx.witchCast(); },
  /** foe `id` thrown off a charge as it stops (`Enemy.toss`): it flies as thrown where it's simulated, and a co-op
   *  guest's copy rises and falls as the host's reports carry it on */
  toss(id: number, vx: number, vz: number, vy: number) {
    G.enemies.find((e) => e.id === id)?.toss(vx, vz, vy);
  },
  /** a chunk of lava thrown by foe `id` (of kind ENEMY_IDS[`kind`]) from (ox, oy, oz) to land at (tx, tz) in `flight` s
   *  (entities/throws.ts) */
  lava(id: number, kind: number, ox: number, oy: number, oz: number, tx: number, tz: number, flight: number, damage: number) {
    lavaChunk(id, ENEMY_IDS[kind], ox, oy, oz, tx, tz, flight, damage);
  },
  /** a vine sent by a foe of kind ENEMY_IDS[`kind`] from (ox, oz) along `angle` for `length` m (entities/throws.ts) */
  vine(kind: number, ox: number, oz: number, angle: number, length: number) {
    vineAt(ENEMY_IDS[kind], ox, oz, angle, length);
  },
  // --- the bosses (entities/bossKit.ts, and each boss's own) ---
  /** boss `id` entered phase `phase` (its banner, its cue; its own gameplay where it's simulated) */
  bossPhase(id: number, phase: number) {
    const e = G.enemies.find((x) => x.id === id);
    if (e) phaseBegun(e, phase);
  },
  /** boss `id`'s weak-spot window opened for `seconds` */
  bossWeak(id: number, seconds: number) {
    const e = G.enemies.find((x) => x.id === id);
    if (e) e.weak = seconds;
  },
  /** boss `id` warded by its guards (`on` 1) or no longer (0) */
  bossWard(id: number, on: number) {
    const e = G.enemies.find((x) => x.id === id);
    if (e) e.warded = !!on;
  },
  /** foe `id` getting out of a hero's attack (entities/evade.ts): ducked where it stands (`how` 1) or blinked to (x, z) */
  evade(id: number, how: number, x: number, z: number) {
    G.enemies.find((e) => e.id === id)?.evade(how, x, z);
  },
};
/** every effect by name: these and each foe's own (registered by its file in entities/foes/, `foeKit.ts`) */
export const FX = Object.assign(FX_TABLE, CORE_FX) as unknown as typeof CORE_FX & FoeFx;
export type FxName = keyof typeof FX;
/** the foes' kinds by number, as the `lava` and `vine` fx name them */
const ENEMY_IDS = Object.keys(ENEMIES) as EnemyId[];

/** Play an attack effect here and on every co-op guest. */
export function fx<K extends FxName>(name: K, ...args: Parameters<(typeof FX)[K]>): void {
  (FX[name] as (...a: number[]) => void)(...(args as number[]));
  fxSink?.(name, args as number[]);
}

// --- attacks ------------------------------------------------------------------------
/** The blow at the target, judged by the target's own game (a partner's where its player sees it). */
/** A small foe's swing walks on after its hero while he's past `keep` of its reach (`STRIKE_MOVING`): stood still
 *  through it, a hero walking past was out of reach as it landed. */
function strikeMoving(e: Enemy, dx: number, dz: number, dist: number): void {
  if (e.action?.name !== 'attack' || e.radius > STRIKE_MOVING.upTo) return;
  if (dist > (e.def.range + e.target!.radius) * STRIKE_MOVING.keep) seek(e, dx, dz, dist, STRIKE_MOVING.pace);
}

function meleeStrike(e: Enemy): void {
  fx('melee', e.id, e.target!.slot, e.damage);
}

/** A slam: everyone standing in it is hit, each judged by its own game. */
function slamAt(e: Enemy, x: number, z: number, radius: number, color = e.def.accent ?? DAMAGE_COLORS[e.def.damageType]): void {
  fx('slam', x, z, radius, color, e.boss ? 1 : 0, e.damage, DAMAGE_TYPES.indexOf(e.def.damageType), e.id);
}

function fireBolt(e: Enemy, angleOffset = 0, lead = true): void {
  if (!e.def.projectile) return;
  const p = e.target!;
  const origin = new Vec3();
  if (e.hasRig && e.model.tip) {
    syncCrowdUnder(e.model.root);
    e.model.tip.getWorldPosition(origin);
  } else origin.set(e.pos.x, e.height * 0.6, e.pos.z);
  const tx = p.pos.x + (lead ? p.vel.x * 0.35 : 0), tz = p.pos.z + (lead ? p.vel.z * 0.35 : 0);
  fx('bolt', e.id, origin.x, origin.z, Math.atan2(tx - origin.x, tz - origin.z) + angleOffset, e.damage, origin.y);
}

/** Something thrown at the target, too far off to slam (`EnemyDef.throws`, entities/throws.ts): lava at where he
 *  stands as it leaves the hand, a vine along the floor to him and on past him. */
function throwAt(e: Enemy): void {
  const def = e.def.throws!, p = e.target!, kind = ENEMY_IDS.indexOf(e.type);
  const from = releaseFrom(e, _dir);
  if (def.what === 'lava') {
    const flight = lavaFlight(def, Math.hypot(p.pos.x - from.x, p.pos.z - from.z));
    fx('lava', e.id, kind, from.x, from.y, from.z, p.pos.x, p.pos.z, flight, e.damage);
    return;
  }
  const angle = Math.atan2(p.pos.x - e.pos.x, p.pos.z - e.pos.z);
  const start = e.radius * 0.8, dist = Math.hypot(p.pos.x - e.pos.x, p.pos.z - e.pos.z);
  const ox = e.pos.x + Math.sin(angle) * start, oz = e.pos.z + Math.cos(angle) * start;
  fx('vine', kind, ox, oz, angle, Math.min(def.reach, dist + 3) - start);
}

/** A volley of `v.bolts` bolts fanned `v.apart` rad apart about the aim, turned `turn` more, led ahead of the hero or not. */
function volley(e: Enemy, v: { bolts: number; apart: number }, turn: number, lead: boolean): void {
  const mid = (v.bolts - 1) / 2;
  for (let i = 0; i < v.bolts; i++) fireBolt(e, (i - mid) * v.apart + turn, lead);
}

/** A slam's telegraph, taken down with the action if the enemy dies first. */
function slamRing(e: Enemy, x: number, z: number, radius: number, dur: number, color: number): void {
  fx('tele', e.id, x, z, radius, dur, color);
}

const CORE_AI: Record<string, (e: Enemy, dt: number) => void> = {
  idle() {},
  melee(e) {
    const { dx, dz, dist } = e.toPlayer();
    const p = e.target!.pos;
    e.faceTo(p.x, p.z);
    if (e.action) { strikeMoving(e, dx, dz, dist); return; }
    const d = e.def;
    const inSwingRange = dist < d.range + e.target!.radius;
    if (inSwingRange) {
      if (e.cd <= 0) {
        const reaches = lineClear(e.pos.x, e.pos.z, p.x, p.z, 0.05, -Infinity, e.radius >= TRAMPLES_FROM);
        if (reaches) {
          if (takeSwarmMeleeToken()) {
            e.cd = d.cooldown;
            e.startAction('attack', d.windup + d.recover, [[d.windup / (d.windup + d.recover), () => meleeStrike(e)]]);
          } else {
            e.cd = 0.15;
          }
          return;
        }
        chase(e);
        return;
      }
    } else if (dist < d.range + e.target!.radius + 1) {
      if (!lineClear(e.pos.x, e.pos.z, p.x, p.z, 0.05, -Infinity, e.radius >= TRAMPLES_FROM)) { chase(e); return; }
    }
    // slight flanking so packs surround the player instead of forming a line (on open ground)
    const b = e.brain;
    b.flank ??= rand(-0.6, 0.6);
    if (G.enemies.length >= 120) {
      chase(e);
      return;
    }
    if (!lineClear(e.pos.x, e.pos.z, p.x, p.z, e.radius + MARGIN, -Infinity, e.radius >= TRAMPLES_FROM)) { chase(e); return; }
    const ang = Math.atan2(dx, dz) + (dist > 3 ? b.flank : 0);
    seek(e, Math.sin(ang), Math.cos(ang), 1);
  },

  ranged(e, dt) {
    const keepAway = e.def.keepAway ?? 8;
    const { dx, dz, dist } = e.toPlayer();
    const d = e.def;
    e.faceTo(e.target!.pos.x, e.target!.pos.z);
    if (e.action) return;
    const b = e.brain;
    b.strafe ??= Math.random() < 0.5 ? 1 : -1;
    b.switchT = (b.switchT ?? rand(1.5, 3)) - dt;
    if (b.switchT <= 0) { b.strafe *= -1; b.switchT = rand(1.5, 3); }
    // no shot past an obstacle: walk round it until the player is in the open, and keep at it a
    // moment after, so backing off doesn't hide the player again at once
    const shot = canShoot(e);
    b.roundT = shot ? (b.roundT ?? 0) - dt : 0.6;
    // (nor past another foe, which the shot would strike: it steps aside, one way and then the other, `FRIENDLY_FIRE`)
    const blocked = shot && dist < d.range && foeInLine(e);
    b.asideT = blocked ? (b.asideT ?? 0) + dt : 0;
    if (b.asideT > FRIENDLY_FIRE.reposition) { b.strafe *= -1; b.asideT = 0; }
    if (dist > d.range || b.roundT > 0) chase(e);
    else if (blocked) seek(e, -dz * b.strafe, dx * b.strafe, dist, 1);
    else if (dist < keepAway) seek(e, -dx, -dz, dist, 0.9);
    else seek(e, -dz * b.strafe, dx * b.strafe, dist, 0.5);
    if (dist < d.range && shot && !blocked && e.cd <= 0) {
      if (takeSwarmBoltToken()) {
        e.cd = d.cooldown * rand(0.8, 1.2);
        fx('cast');
        e.startAction('attack', d.windup + d.recover, [[d.windup / (d.windup + d.recover), () => fireBolt(e)]]);
      } else {
        e.cd = rand(0.25, 0.7);
      }
    }
  },

  slam(e) {
    const slamRadius = e.def.slamRadius ?? 3;
    const { dx, dz, dist } = e.toPlayer();
    const d = e.def;
    if (e.action) return;
    e.faceTo(e.target!.pos.x, e.target!.pos.z);
    if (dist < d.range + e.target!.radius && e.cd <= 0) {
      if (takeSwarmSlamToken()) {
        e.cd = d.cooldown;
        // slam lands slightly in front of the brute
        const tx = e.pos.x + (dx / dist) * Math.min(dist, d.range * 0.6), tz = e.pos.z + (dz / dist) * Math.min(dist, d.range * 0.6);
        slamRing(e, tx, tz, slamRadius, d.windup, 0xff3020);
        e.startAction('slam', d.windup + d.recover, [[d.windup / (d.windup + d.recover), () => slamAt(e, tx, tz, slamRadius)]]);
        return;
      }
      e.cd = rand(0.4, 1.0);
    }
    // too far off to slam: throw at him, where nothing stands between (a vine creeps through props, a chunk flies over)
    const th = d.throws;
    if (th && e.cd <= 0 && dist > th.from && dist < th.reach) {
      if (takeSwarmThrowToken(th.what)) {
        e.cd = th.cooldown * rand(0.85, 1.15);
        e.startAction('throw', th.windup + th.recover, [[th.windup / (th.windup + th.recover), () => throwAt(e)]]);
        return;
      }
      e.cd = rand(0.6, 1.4);
    }
    chase(e);
  },

  boss(e, dt) {
    const slamRadius = e.def.slamRadius ?? 5;
    const { dist } = e.toPlayer();
    const d = e.def;
    const b = e.brain;
    b.summonT = (b.summonT ?? BOSS_AI.summonFirst) - dt;
    if (e.action) return;
    e.faceTo(e.target!.pos.x, e.target!.pos.z);
    if (e.cd <= 0) {
      if (b.summonT <= 0 && G.enemies.filter((x) => x.alive && !x.ally).length < BOSS_AI.crowd) {
        b.summonT = BOSS_AI.summonEvery;
        e.cd = 2;
        e.startAction('roar', 1.4, [[0.5, () => bossSummon(e)]]);
        return;
      }
      if (dist < d.range + BOSS_AI.slamReach) {
        e.cd = d.cooldown;
        const accent = d.accent ?? 0xb070ff;
        const x = e.pos.x, z = e.pos.z;
        slamRing(e, x, z, slamRadius, d.windup, accent);
        e.startAction('slam', d.windup + d.recover, [[d.windup / (d.windup + d.recover), () => slamAt(e, x, z, slamRadius, accent)]]);
        return;
      }
      // the volley would only hit the pillar the player hides behind: go round it instead
      if (dist < BOSS_AI.volleyReach && canShoot(e)) {
        e.cd = d.cooldown * BOSS_AI.volleyCooldown;
        e.startAction('cast', 1.3, [
          [0.45, () => { volley(e, BOSS_AI.volleys[0], 0, false); fx('cast'); }],
          [0.75, () => { volley(e, BOSS_AI.volleys[1], 0.07, true); }],
        ]);
        return;
      }
    }
    chase(e);
  },
};
/** every way of fighting by its `ai` kind: these and each foe's own (its file in entities/foes/, `foeKit.ts`) */
export const AI = Object.assign(AI_TABLE, CORE_AI) as Record<EnemyAIKind, (e: Enemy, dt: number) => void>;

/**
 * A lured enemy (combat/lures.ts): it goes for the lure and strikes at it with its own attack, a brute's slam with its
 * ring (players standing in it are hit as ever), anything else up close, a caster too: walking up to it is what gathers
 * them round it.
 */
export function lured(e: Enemy, l: Lure): void {
  const dx = l.pos.x - e.pos.x, dz = l.pos.z - e.pos.z, dist = Math.hypot(dx, dz), d = e.def;
  e.faceTo(l.pos.x, l.pos.z);
  if (e.action) return;
  const slams = d.ai === 'slam', reach = l.radius + e.radius + (slams ? d.range * 0.5 : Math.min(d.range, 1.2));
  if (dist < reach + 0.25) {
    if (e.cd > 0) return;
    e.cd = d.cooldown;
    const hit = d.windup / (d.windup + d.recover), x = l.pos.x, z = l.pos.z;
    const strike = () => { if (lures.includes(l)) fx('lureHit', x, z); };
    if (slams) {
      const r = d.slamRadius ?? 3;
      slamRing(e, x, z, r, d.windup, 0xff3020);
      e.startAction('slam', d.windup + d.recover, [[hit, () => { slamAt(e, x, z, r); strike(); }]]);
    } else e.startAction('attack', d.windup + d.recover, [[hit, strike]]);
    return;
  }
  navTarget(e.pos.x, e.pos.z, e.radius, l.pos.x, l.pos.z, l.slot, _way);
  const wx = _way.x - e.pos.x, wz = _way.z - e.pos.z, wd = Math.hypot(wx, wz);
  seek(e, wx, wz, wd, 1, Math.min(wd, e.speed));
}

function bossSummon(e: Enemy): void {
  for (let i = 0; i < BOSS_AI.summonCount; i++) {
    const a = Math.random() * Math.PI * 2;
    const pos = new Vec3(e.pos.x + Math.cos(a) * BOSS_AI.summonRing, 0, e.pos.z + Math.sin(a) * BOSS_AI.summonRing);
    spawnEnemy((e.def.summon ?? 'imp') as EnemyId, pos, { wave: G.run?.wave ?? 1, lifeMult: partyScale(G.run?.party ?? 1).life, training: e.training });
  }
  fx('summon', e.pos.x, e.pos.z, e.def.accent ?? 0xb070ff);
}
