// Pounce: the warrior with both hands empty (#400). An instant leap onto the foe aimed at, up to `range` m off, landing
// at arm's length from it with his weight, which staggers it a moment (dazed for `POUNCE.pin`; not an elite or a
// boss), and striking it as he lands with both fists swung in from his two sides: one blow, a stack of Frenzy if it
// lands, and he's free at once for whatever he casts next. (It pinned the foe under four blows after the landing,
// taken out: from play, "lets change pounce to only jump, this allows stacking it with other attacks naturally", then
// "lets change pounce strike to attack with both hands from two opposite sides" and "no, pounce does damage".)
import { Vec3 } from '../../engine/api/index.ts';
import { G } from '../../state';
import { dazeEnemy, hitEnemy } from '../damage';
import { gainFrenzy } from '../frenzy';
import { shockwave, crackDecal, decal } from '../../fx/effects';
import { particles, col, smokePuff, debris } from '../../fx/particles';
import { rand } from '../../util';
import { addShake, kickFov, liftView, tipView } from '../../core/renderer';
import { sfx } from '../../core/audio';
import { FRENZY, POUNCE } from '../../data/balance';
import { fistMark, punchSharp } from './savageFists';
import type { InstantSkill, Needs } from './types';
import type { Enemy } from '../../entities/enemy';
import type { Player } from '../../entities/player';
import { queryFoeRadius } from '../../world/foeGrid';

const _pounceFoes: Enemy[] = [];

type Def = Needs<'damage' | 'range'>;
/** his fists reach a foe this far from him past its size as he lands (m): one that slipped further off is missed */
const REACH = 1.6;

/** where he lands: this far short of the foe's body (m, past both sizes), at arm's length, where a punch thrown next
 *  lands clean (0.4 short, his forearms went into a husk's body as they came down) */
const SHORT = 0.75;
/** a foe within this of the aim's point is the one meant, where the aim isn't on a body (m) */
const NEAR_AIM = 2.5;
/**
 * The leap through his own eyes: the view rises and falls with it (`rise` of the leap's own height: the body's lift
 * left the eyes on the ground, and the leap was a slide forward, from play: "1 skill is underwhelming in 1st person
 * ... it really needs to feel like pounce"), widens with its speed (`fov`, degrees at its middle), tips down onto
 * what he comes down on over its second half (`tip`, rad), and gives under the landing (`give`, m, and `giveFor`,
 * s), the tip let go with it.
 */
const EYES = { rise: 1, fov: 9, tip: 0.2, give: 0.28, giveFor: 0.16 };

/** His own view through the leap at `k` of it (0..1) and `landed` s after it came down (`EYES`). */
function leapView(k: number, landed: number, lift: number): void {
  if (landed <= 0) {
    liftView(EYES.rise * lift * 4 * k * (1 - k));
    kickFov(EYES.fov * Math.sin(Math.PI * k));
    const down = Math.max(0, (k - 0.45) / 0.55);
    tipView(EYES.tip * down * down * (3 - 2 * down));
    return;
  }
  const settle = Math.exp(-landed / EYES.giveFor);
  if (settle < 0.03) return;
  // (down into his knees as his weight lands, and up out of them)
  liftView(-EYES.give * settle * Math.min(1, landed / 0.03));
  tipView(EYES.tip * settle);
}

const DUST = 0x2a241c, EARTH = 0xd8b890;

/** each player's last leap: the share of a full one's length it went, and game time its speed is behind him until */
const leaps = new WeakMap<Player, { share: number; until: number }>();

/** How much of a full leap's speed is behind a blow of his now (0..1): in the air, and for `POUNCE.carry` s after
 *  he lands. Wrath cast then lands harder by it (`POUNCE.slam`). */
/** A dash of his whose speed is behind his next blow: `share` of a full leap's, until game time `until`. */
export function carrySpeed(player: Player, share: number, until: number): void { leaps.set(player, { share, until }); }

export function leapSpeed(player: Player): number {
  const leap = leaps.get(player);
  return leap && G.time <= leap.until ? leap.share : 0;
}

/** The spring off the ground, seen from outside: the floor kicked out behind him. */
function springOff(at: Vec3, dir: Vec3): void {
  shockwave(at, { color: EARTH, intensity: 1, from: 0.15, to: 1.5, life: 0.25 });
  smokePuff({ x: at.x - dir.x * 0.3, y: 0, z: at.z - dir.z * 0.3 }, { count: 7, color: DUST, alpha: 0.5, size: 0.6, sizeEnd: 1.9, speed: 2.2, life: 0.9 });
  debris({ x: at.x, y: 0, z: at.z }, { count: 8, speed: 4.5 });
  decal(at, { type: 'scorch', size: 0.7, life: 2.5, opacity: 0.35 });
}

/** His way through the air at `high` m over the floor: streaks of air torn off him and dust carried up after him, so
 *  the leap reads as an arc from above and over the shoulder (through the eyes the view itself rises and falls). */
function airTrail(p: Vec3, dir: Vec3, high: number, speed: number): void {
  for (let i = 0; i < 3; i++) {
    const side = rand(-0.35, 0.35), up = high + rand(0.5, 1.5);
    particles.glow.spawn({
      x: p.x - dir.z * side - dir.x * 0.3, y: up, z: p.z + dir.x * side - dir.z * 0.3,
      vx: -dir.x * speed * 0.25, vy: rand(-0.3, 0.3), vz: -dir.z * speed * 0.25,
      life: rand(0.18, 0.3), size: rand(0.05, 0.09), sizeEnd: 0, color: col(EARTH, 0.45), colorEnd: col(0x5a4a3a, 0.1),
      gravity: 0, drag: 2,
    });
  }
  smokePuff({ x: p.x - dir.x * 0.4, y: high + 0.6, z: p.z - dir.z * 0.4 }, { count: 1, color: DUST, alpha: 0.3, size: 0.5, sizeEnd: 1.4, life: 0.5, speed: 0.4, rise: 0.1 });
}

/** The landing, his weight coming down from `high` m: the floor cracked under him and thrown out in a ring. */
function comeDown(at: Vec3, high: number): void {
  const hard = Math.min(1, 0.4 + high / POUNCE.top * 0.6);
  shockwave(at, { color: EARTH, intensity: 1.6 * hard, from: 0.2, to: 1.6 + 1.4 * hard, life: 0.35 });
  shockwave(at, { color: 0xffffff, intensity: 0.6 * hard, from: 0.15, to: 1 + 0.8 * hard, life: 0.22 });
  crackDecal(at, { size: 1.4 + 1.2 * hard, color: EARTH, intensity: 1.2, life: 2.5 });
  smokePuff(at, { count: 12, color: DUST, alpha: 0.55, size: 0.8, sizeEnd: 2.4, speed: 3.2, life: 1 });
  debris({ x: at.x, y: 0, z: at.z }, { count: Math.round(8 + 10 * hard), speed: 4 + 3 * hard });
  decal(at, { type: 'scorch', size: 1 + 0.6 * hard, life: 3, opacity: 0.45 });
}

/** The foe it would leap onto for the aim at `target`: the one the aim is on, else the nearest the aim's point, within
 *  `range` of him. */
function quarry(player: Player, def: Def, target: Vec3): Enemy | null {
  const within = (e: Enemy) => e.alive && !e.spawning && Math.hypot(e.pos.x - player.pos.x, e.pos.z - player.pos.z) <= def.range + e.radius;
  const on = player.local ? player.aimFoe : null;
  if (on && within(on)) return on;
  let best: Enemy | null = null, bd = NEAR_AIM;
  queryFoeRadius(target.x, target.z, NEAR_AIM, _pounceFoes);
  for (let i = 0; i < _pounceFoes.length; i++) {
    const e = _pounceFoes[i];
    if (!within(e)) continue;
    const d = Math.hypot(e.pos.x - target.x, e.pos.z - target.z) - e.radius;
    if (d < bd) { bd = d; best = e; }
  }
  _pounceFoes.length = 0;
  return best;
}

/** The rest of the leap aimed `SHORT` from the foe's body where it is now, along the leap's way, never back: aimed at
 *  where it stood as he sprang, he landed inside a foe that walked at him (an adversarial review). */
function steer(dash: { vx: number; vz: number; t: number; dur: number }, player: Player, foe: Enemy, dir: Vec3): void {
  const left = dash.dur - dash.t;
  if (left <= 1e-3) return;
  const gap = Math.hypot(foe.pos.x - player.pos.x, foe.pos.z - player.pos.z) - foe.radius - player.radius - SHORT;
  const speed = Math.max(0, gap) / left;
  dash.vx = dir.x * speed;
  dash.vz = dir.z * speed;
}

const skill: InstantSkill = {
  anim: 'pounce',
  dashes: true,
  hits: (def) => [{ per: 'foe', base: (def as Def).damage, type: 'physical', note: 'both fists as he lands' }],
  canCast: (player, def, target) => quarry(player, def as Def, target) !== null,
  cast(player, rawDef, target) {
    const def = rawDef as Def;
    const foe = quarry(player, def, target);
    if (!foe) return;
    const p = player.pos;
    const dx = foe.pos.x - p.x, dz = foe.pos.z - p.z, d = Math.hypot(dx, dz);
    const dir = d > 1e-3 ? new Vec3(dx / d, 0, dz / d) : new Vec3(Math.sin(player.facing), 0, Math.cos(player.facing));
    const go = Math.max(0, d - foe.radius - player.radius - SHORT);
    // (a short leap takes less time than a long one, `least` s at no way at all up to `leap` at its whole reach: every
    // leap took the long one's time, and a hop onto a foe a step off hung in the air, from play: "pounce time should
    // be shorter if distance is shorter". The landing's hold with it, so the pose's shares of the two stay the same)
    const far = Math.min(1, go / def.range);
    const dur = POUNCE.least + (POUNCE.leap - POUNCE.least) * far, hold = POUNCE.after * dur / POUNCE.leap;
    let down = false;
    sfx.bullLaunch(); sfx.grunt(player.frenzy / FRENZY.cap);
    const lift = Math.min(POUNCE.top, go * POUNCE.rise);
    springOff(p.clone(), dir);
    // (he faces the way he leaps: cast over a punch held charged, the cast kept his body on the way it faced, and he
    // landed with the foe off to his side, his punch let go past it)
    player.facing = Math.atan2(dir.x, dir.z);
    carrySpeed(player, Math.min(1, go / def.range), G.time + dur + POUNCE.carry);
    // (open: his other skills are cast in the air, Wrath above all)
    player.startDash(dir, go / dur, dur, {
      anim: 'pounce', hold, lift, open: true, rips: rawDef.ripsThrough,
      step: () => {
        const dash = player.dash;
        if (player.local && dash) leapView(Math.min(1, dash.t / dash.dur), dash.t - dash.dur, dash.lift);
        if (dash && dash.t < dash.dur) {
          const k = dash.t / dash.dur;
          airTrail(player.pos, dir, lift * 4 * k * (1 - k), go / dur);
        }
        if (!down && dash && dash.t < dash.dur && foe.alive) steer(dash, player, foe, dir);
        if (down || !dash || dash.t < dash.dur) return;
        // the landing: his weight on it, the dust thrown out round them, and the foe staggered by it
        down = true;
        comeDown(player.pos.clone(), lift);
        if (player.local) addShake(0.34);
        sfx.bullLand();
        if (foe.alive && !foe.hero && !foe.boss) dazeEnemy(foe, POUNCE.pin, player);
        // (his two fists meeting on it from both sides, the model's: a blow into its body, what it kills thrown
        // back off it)
        const dx = foe.pos.x - player.pos.x, dz = foe.pos.z - player.pos.z, far = Math.hypot(dx, dz) || 1;
        if (!foe.alive || far > REACH + foe.radius) return;
        const blow = { dir: { x: dx / far, z: dz / far }, lift: 0.15, at: 0.8 };
        const sharp = punchSharp({ step: 0, swipe: 0 })(far - foe.radius);
        const dealt = hitEnemy(foe, def.damage, { by: player, skill: def, sharp, tags: def.tags, type: 'physical', from: player.pos, blow });
        fistMark(foe, player.frenzy, 12);
        sfx.punchLand(0, player.frenzy / FRENZY.cap);
        if (dealt > 0) gainFrenzy(player, def.frenzy ?? 0);
      },
    });
  },
};

export default skill;
