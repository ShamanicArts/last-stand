// Snarebloom Arrow (#1056): a drawn arrow with a seed for a head that bursts where it ends (a foe, a prop, the ground)
// into vines tearing up out of the earth, rooting every foe within `radius` (`Enemy.root`: it can't walk or be
// shoved, but it turns and strikes what it reaches, and takes `ROOTED.taken` more from every hit). Held `snare.least`
// s drawn short, up to `snare.most` at full draw; an elite or a big foe `snare.heavy` of that, a boss `snare.boss` s.
// From the owner's brainstorm of the ranger's key 3 (players found Hedgeward's wall boring: "lets brainstorm how we
// can replace ranger's vines skill.. players report its boring"): an aimed shot that sets up Lancewood Shot down a
// still line and Hailfletch on a held clump.
// Every game blooms it where its own copy of the arrow ends, for the look; the root is judged by the archer's own
// game (`rootEnemy`, as a hit is), a guest's told to the host in its hit report and the host's snapshot flagging every
// rooted foe (16) for the others. A partner it catches in a co-op run is told by the archer's game (`snareAlly`): his
// own game roots him for the room's friendly fire share of the time, and he takes that share of `ROOTED.taken` more
// from the foes while it holds (from the owner: "dont forget to root other players in coop too, length proportional
// to friendly fire %... and increase damage taken from foes as a fraction of 25%").
import { Vec3 } from '../../engine/api/index.ts';
import { G } from '../../state';
import { rootEnemy } from '../damage';
import { addEffect } from '../../fx/effects';
import { burst, debris, smokePuff } from '../../fx/particles';
import { flash } from '../../fx/lights';
import { coils, groundVine, vineSamples, type Vine } from '../../fx/vine';
import { snarebloomSounds } from '../../core/sounds/snarebloom';
import { sfx } from '../../core/audio';
import { groundHeight } from '../../world/arena';
import { FULL_DRAW } from '../../data/balance';
import { snareAlly, snareShare } from '../../game/friendlyFire';
import { coilRound } from '../../entities/throws';
import { bowShot, chargingShot, looseArrow, loosing, reloadSound, SHORT_DRAW, type BowDef } from './ranger';
import type { Enemy } from '../../entities/enemy';
import type { Player } from '../../entities/player';
import type { InstantSkill, Needs } from './types';
import { queryFoeRadius } from '../../world/foeGrid';
import type { SkillDef } from '../../types';

type Def = BowDef & Needs<'radius' | 'snare'>;

/** the vines' bark and the sap glowing in their grooves: a younger, greener growth than the Hulk's */
const BARK = 0x34501c, SAP = 0xb8ff5a;
/** the seed head's trail behind the arrow */
const SEED_TRAIL = { color: 0xc9f07a, colorEnd: 0x2a4a10, intensity: 0.9, size: 0.09, rate: 60, life: 0.3 };
/** the vines torn up round the bloom: how many, how far out each reaches (a share of the radius), how fast they grow
 *  and wither (s) */
const SPOKES = { count: 5, reach: 0.8, grow: 0.3, wither: 0.5 };
/** the coils round a rooted foe: how fast they wind up and fall away (s), how high on it they reach (a share of its
 *  height, at most `most` m), and how long a game that didn't judge the root shows them before its word comes (s) */
const COILS = { wind: 0.3, fall: 0.35, high: 0.45, most: 1.3, grace: 0.6 };
/** its flash as it bursts: no pulse, one 0.3 s light */
const FLASH = { intensity: 14, distance: 7, life: 0.3 };

/** How far the draw went between its least and full (0..1). */
function drawShare(def: SkillDef, power: number): number {
  const least = def.minDraw ?? 0;
  return Math.max(0, Math.min(1, (power - least) / Math.max(1e-3, FULL_DRAW - least)));
}

/** How long a bloom drawn to `power` roots what it catches before its kind is weighed (s). */
export function snareTime(def: Def, power: number): number {
  return def.snare.least + (def.snare.most - def.snare.least) * drawShare(def, power);
}

/** How long a bloom drawn to `power` roots `foe` (s): a boss for `boss` alone, an elite or a big foe `heavy` of it. */
export function rootFor(foe: Enemy, def: Def, power: number): number {
  if (foe.def.boss) return def.snare.boss;
  const drawn = snareTime(def, power);
  return foe.hero || (foe.def.heft ?? 1) > 1 ? drawn * def.snare.heavy : drawn;
}

/** The coils round a rooted foe: winding up its legs, held while it's rooted (or, on a game that didn't judge the
 *  root, until its word should have come), falling away as it's let go or dies. */
function coilFoe(foe: Enemy): void {
  const c: Vine = coils(Math.min(COILS.most, foe.height * COILS.high), BARK, SAP);
  const wide = Math.max(1, foe.radius / 0.35);
  c.mesh.scale.set(wide, 1, wide);
  G.scene.add(c.mesh);
  let t = 0, off = -1;
  addEffect({
    update(dt) {
      t += dt;
      c.mesh.position.set(foe.pos.x, groundHeight(foe.pos.x, foe.pos.z), foe.pos.z);
      c.grow = c.length * Math.min(1, t / COILS.wind);
      const holding = foe.alive && (foe.rooted > 0 || t < COILS.grace);
      if (!holding && off < 0) off = t;
      c.wither = off < 0 ? 0 : Math.min(1, (t - off) / COILS.fall);
      c.update(G.time);
      return c.wither < 1;
    },
    dispose() { c.dispose(); },
  });
}

/** Vines torn up round (x, z), lying `hold` s, then withering. */
function spokes(x: number, z: number, radius: number, hold: number): void {
  const turn = Math.random() * Math.PI * 2, vines: Vine[] = [];
  for (let i = 0; i < SPOKES.count; i++) {
    const a = turn + (i / SPOKES.count) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
    const reach = radius * SPOKES.reach * (0.8 + 0.2 * Math.random());
    const vine = groundVine(x, z, Math.cos(a), Math.sin(a), reach, BARK, SAP);
    G.scene.add(vine.mesh);
    vines.push(vine);
  }
  let t = 0, heard = false;
  addEffect({
    update(dt) {
      t += dt;
      const wither = Math.max(0, Math.min(1, (t - hold) / SPOKES.wither));
      if (wither > 0 && !heard) { heard = true; snarebloomSounds.wither(); }
      for (const vine of vines) {
        vine.grow = vine.length * Math.min(1, t / SPOKES.grow);
        vine.wither = wither;
        vine.update(G.time);
      }
      return wither < 1;
    },
    dispose() { for (const vine of vines) vine.dispose(); },
  });
}

/** The bloom where a hero's arrow drawn to `power` ended, at (x, z): the look on every game, the roots judged by its
 *  own (the foes', and a partner caught in it told to his game). */
export function bloom(player: Player, def: Def, x: number, z: number, power: number): void {
  const y = groundHeight(x, z), at = new Vec3(x, y, z);
  spokes(x, z, def.radius, snareTime(def, power));
  burst(new Vec3(x, y + 0.3, z), { count: 16, color: SAP, speed: 4, life: 0.45, size: 0.14 });
  debris(at, { count: 14, speed: 3.2 });
  smokePuff(at, { count: 5, color: 0x2a2418, size: 0.6, sizeEnd: 1.8, speed: 1, life: 0.7 });
  flash({ color: SAP, ...FLASH, pos: { x, y: y + 1.2, z } });
  snarebloomSounds.bloom();
  const foes: Enemy[] = [];
  queryFoeRadius(x, z, def.radius, foes);
  for (let i = 0; i < foes.length; i++) {
    const foe = foes[i];
    if (!foe.alive || foe.spawning > 0 || foe.buried) continue;
    if (Math.hypot(foe.pos.x - x, foe.pos.z - z) > def.radius + foe.radius) continue;
    // (a partner's stand-in: his own game roots him, told by the archer's alone)
    if (foe.ally) { if (player.local) snareAlly(foe, snareTime(def, power)); continue; }
    if (foe.standIn) continue;
    rootEnemy(foe, rootFor(foe, def, power), player);
    coilFoe(foe);
  }
  // (a partner's copy caught in it shown in coils for as long as his own game holds him; the local hero's coils are
  // his own game's, as its word comes: game/friendlyFire.ts)
  const share = snareShare();
  if (share <= 0) return;
  for (const partner of G.players) {
    if (partner === player || partner.local || !partner.active) continue;
    if (Math.hypot(partner.pos.x - x, partner.pos.z - z) > def.radius + partner.radius) continue;
    coilRound(partner, snareTime(def, power) * share, () => false);
  }
}

const snarebloom: InstantSkill = {
  anim: 'bow', pitch: bowShot.pitch, cutsVines: true,
  warm: () => [...(bowShot.warm?.() ?? []), ...vineSamples()],
  hits(rawDef) {
    const def = rawDef as Def;
    const note = `at full draw, ${SHORT_DRAW}; blooms into vines that root foes within ${def.radius} m for `
      + `${def.snare.least} to ${def.snare.most} s by the draw`;
    return [{ per: 'arrow', base: def.damage, least: 0, type: 'physical', note }];
  },
  charging(player, def, k) { chargingShot(player, def as Def, k); },
  cast(player, rawDef, target, power) {
    const def = rawDef as Def, from = loosing(player, def, target, power), pull = from.pull;
    const damage = def.damage * pull ** (def.drawCurve ?? 2), knock = (def.knock ?? 0) * pull;
    const arrow = looseArrow(player, def, from, damage, knock, pull, new Set<Enemy>(), { trail: SEED_TRAIL });
    // (it blooms where its flight ends, whatever ended it: a foe, a prop, the ground, the wall)
    addEffect({
      update() {
        if (arrow.alive) return true;
        bloom(player, def, arrow.pos.x, arrow.pos.z, power);
        return false;
      },
    });
    sfx.bow(pull);
    reloadSound(player, def.castTime);
  },
};

export default snarebloom;
