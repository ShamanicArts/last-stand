// Run controller: waves, scoring, loot rolls and the per-wave
// "bank your loot or push on" decision. Dying forfeits the unbanked bag.
// Co-op: the host's game runs all of this for the party and the guests follow its reports
// (net/sync). Each player keeps a bag of their own. After a wave everyone decides: Bank leaves
// the run at once, and the next wave starts once all who stay chose Continue. A player at 0
// health goes down until a teammate raises them (or they bleed out); with nobody left standing
// the run is lost for everyone still in it.
import { Vec3 } from '../engine/api/index.ts';
import { readyNextBoss } from './bossReady';
import { foeWarm } from './warmup';
import { G } from '../state';
import { RUN, COOP, partyScale } from '../data/balance';
import { WAVES, LOOT } from '../data/waves';
import { ENEMIES, HERO, SCALING } from '../data/enemies';
import { BIOMES, bossOfWave, isBossWave } from '../data/biomes';
import { spawnEnemy } from '../entities/spawner';
import { inObstacle, resolveWorld } from '../world/collision';
import { clearEnemies, forgetFrustum, RISE_TIME } from '../entities/enemy';
import { forgetFields } from '../world/navigation';
import { clearProjectiles } from '../combat/projectiles';
import { clearBurns } from '../combat/burn';
import { clearEffects } from '../fx/effects';
import { clearLights } from '../fx/lights';
import { particles, col } from '../fx/particles';

import { rollDrop, rarityOf, rarityIndex } from '../loot/items';
import { pr499WaveReward } from '../loot/pr499Gear'; // PR 499's test gear: to remove, unbind these lines only
import { bankItems, saveProfile } from '../loot/profile';
import { recordRunEnd } from './chronicle';
import { clearFloaters, floatText } from '../ui/floaters';
import { sfx } from '../core/audio';
import { schedule, clearTimers } from '../core/timers';
import { on, emit } from '../events';
import { isCoop, fightGuest, fightHost, nearestPlayer, readying } from '../net/role';
import { raises } from './revive';
import { creditRaise, resetMine } from './stats';
import { duelFall, enterDuel, leaveDuel, newDuel, updateDuel, type DuelSetup, type DuelState } from './duel';
import { standAllies } from './friendlyFire';
import { rand, randInt, shuffle, weighted } from '../util';
import type { EnemyId } from '../data/enemies';
import type { Enemy } from '../entities/enemy';
import { aleBoost, aleRunBegins, aleRunEnds } from './aleBoost';
import { ALE_BOOST } from '../data/tavern';
import type { Player } from '../entities/player';
import type { EnemyDef, Item } from '../types';
import type { Portal } from '../world/props';

interface SpawnUnit { type: EnemyId; hero: boolean; guard?: boolean; at?: [number, number] }
const pendingUnits = new Set<SpawnUnit>();

/** Retarget enemies still queued or waiting between a gate pulse and their rise. */
export function remapWaveSpawns(map: (type: EnemyId) => EnemyId): void {
  const r = G.run;
  if (!r) return;
  for (const group of r.queue) for (const unit of group) unit.type = map(unit.type);
  for (const unit of r.boss ?? []) unit.type = map(unit.type);
  for (const unit of pendingUnits) unit.type = map(unit.type);
}

/** The party's run: counting down to a wave, fighting it, deciding after it, or over for everyone. */
export type RunPhase = 'countdown' | 'fighting' | 'cleared' | 'over';

export interface RunState {
  /** Rehearsal only: harmless foes, no rewards or saved records. */
  training: boolean;
  /** a duel, hero against hero (game/duel.ts): no waves, no foes, nothing won or saved; its turns are its own */
  duel: DuelState | null;
  wave: number;
  phase: RunPhase;
  /** countdown seconds left (phase 'countdown') */
  timer: number;
  /** the countdown held for guests still readying the run (the host's; a guest's from its reports) */
  held: boolean;
  waveTime: number;
  /** the local player's unbanked spoils */
  bag: Item[];
  score: number;
  multiplier: number;
  multKills: number;
  multTimer: number;
  kills: number;
  queue: SpawnUnit[][];
  nextGroupT: number;
  /** the packs of foes each gate has sent this wave (by the arena's portals), and how many foes have come */
  packs: number[];
  dealt: number;
  /** the wave's boss while it is still to come (an encounter's main boss and its guards), and the seconds it comes in
   *  once the wave's first group has come */
  boss: SpawnUnit[] | null;
  bossT: number;
  pending: number;
  remaining: number;
  /** players in the run as the wave started (it sizes the wave), and who chose Continue after it */
  party: number;
  votes: Set<number>;
  /** the local player's Continue on its way: a guest's to the host until its snapshots count it (net/sync.ts), or
   *  held while the next wave's boss readies (main.ts); its button shows a spinner meanwhile (null: none) */
  sending: 'host' | 'boss' | null;
  /** the local player's summary has been shown (the lobby waits for it to be closed) */
  summarized: boolean;
  /** the local player's summary was shown with the run going on for others: it goes with the run's end
   *  (main.ts `checkRunOver`) */
  watched: boolean;
  /** the wave it started at (the house of records' most waves in a run) */
  first: number;
  /** game time at the start, and whether the run's time and kills went into the records yet */
  started: number;
  tallied: boolean;
}

export interface RunSummary {
  training?: boolean;
  outcome: 'dead' | 'banked'; wave: number; score: number; kills: number; bag: Item[];
  /** banked: the items the inventory had no room for, in the stash, and those neither had room for, on the floor */
  toStash?: Item[]; over?: number; note?: string;
  /** shown with the run still going on for others (co-op): its button watches them */
  watch?: boolean;
}

/** UI callbacks the run controller drives. */
export interface RunUI {
  banner(title: string, sub?: string): void;
  showDecision(): void;
  hideDecision(): void;
  resetDecision(): void;
  showSummary(s: RunSummary): void;
}

/** What the host reports to co-op guests as the run goes (set by net/sync; no-ops solo). */
export const runHooks = {
  banner(_title: string, _sub: string): void {},
  cleared(): void {},
  nextWave(): void {},
  /** `reward`: a wave's reward, won as the wave before was cleared, never the spoils of the wave under way */
  loot(_p: Player, _item: Item, _reward = false): void {},
  out(_p: Player, _kind: 'banked' | 'dead'): void {},
  voted(_p: Player): void {},
  down(_p: Player): void {},
  /** `waveEnd`: up by himself as the wave was won, what that wave gave him left behind */
  raised(_p: Player, _waveEnd = false): void {},
  over(): void {},
};

let ui: RunUI;

export function initRun(uiHooks: RunUI): void {
  ui = uiHooks;
  on('enemyKilled', onEnemyKilled);
  on('playerDied', onPlayerDied);
  // (a boss's phase begun, on every game: its banner, by its name, where its phase has a line: entities/bossKit.ts)
  on('bossPhase', (boss, phase) => {
    const line = boss.def.bossKit?.phases[phase]?.banner;
    if (line) ui.banner(boss.name, line);
  });
  on('bossCall', (boss, line) => ui.banner(boss.name, line));
}

function cleanupWorld(): void {
  pendingUnits.clear();
  ui.resetDecision();
  clearEnemies();
  clearProjectiles();
  clearBurns();
  clearEffects();
  clearLights();
  clearFloaters();
  particles.clear();
  clearTimers();
  forgetFields();
  forgetFrustum();
  // (the canopy a boss closed over the battleground open again: the Rootmother's second phase)
  G.arena.setShade(0, true);
}

/** Start at `wave`: banked waves in the arena, reached waves in Training grounds.
 *  A co-op guest starts its side of the host's run the same way, and then follows it. */
/** `watching`: a run joined under way, watched from its start (net/watchJoin.ts): no records, no ale, its hero out. */
export function startRun(wave = 1, training = false, duel: DuelSetup | null = null, watching = false): void {
  cleanupWorld();
  resetMine();
  if (duel) {
    G.run = { ...blankRun(1, false), duel: newDuel(duel), phase: 'fighting' };
    // (its heroes as the duel has them, with or without their gear's worth, made whole where its first round has them)
    enterDuel(G.run.duel!);
    G.arena.setCalm(0);
    return;
  }
  // (the tavern's ale drunk before it fortifies the local hero for this run, not a training round's, and he's told so)
  if (!training && !watching) aleRunBegins();
  if (aleBoost.waves > 0 && G.player && !watching) schedule(1.2, () => floatText(G.player.pos.x, 2.6, G.player.pos.z, `Ale: +${Math.round(ALE_BOOST.life * 100)}% health for ${aleBoost.waves} waves`, 'info', '#ffd890'));
  for (const p of G.players) {
    if (p.local) p.recomputeStats(G.profile.equipped);
    p.reset();
  }
  G.run = blankRun(wave, training);
  bagAtWave = 0;
  // (a run begun on a boss wave: its boss readied over the countdown, its spawn held till then)
  void readyNextBoss(wave);
  if (watching) {
    watchFromStart(G.run);
    return;
  }
  if (!training) {
    G.profile.records.runs++;
    rememberReached();
  }
  G.arena.setCalm(0);
  const biome = BIOMES[G.arena.biome];
  ui.banner(`${training ? 'Training · ' : ''}Wave ${wave}`, training
    ? 'Holographic enemies · No damage, loot or score'
    : bossOfWave(G.arena.biome, wave)?.banner ?? `${biome.title} · Survive the onslaught`);
}

/** The local hero out of a run joined under way, unseen, watching the others (`game/spectate.ts`); as if his summary
 *  had been read, so the run's end takes him back to the village with them (`checkRunOver` in main.ts). */
function watchFromStart(r: RunState): void {
  G.player.out = 'watching';
  G.player.show(false);
  r.summarized = true;
  r.watched = true;
  G.arena.setCalm(0);
  ui.banner(`Spectating · Wave ${r.wave}`, `${BIOMES[G.arena.biome].title} · Your party fights on`);
}

/** A run at its start. */
const blankRun = (wave: number, training: boolean): RunState => ({
  training, duel: null, wave, phase: 'countdown', timer: RUN.countdown, held: false, waveTime: 0,
  bag: [], score: 0, multiplier: 1, multKills: 0, multTimer: 0, kills: 0,
  queue: [], nextGroupT: 0, packs: [], dealt: 0, boss: null, bossT: 0,
  pending: 0, remaining: 0, party: 1, votes: new Set(), sending: null, summarized: false, watched: false,
  started: G.time, tallied: false, first: wave,
});

export function abandonRun(): void {
  const r = G.run;
  if (!r) return;
  // abandoned from the pause menu: its time and kills still count (a duel's never: nothing of it is saved)
  if (!r.training && !r.duel && !r.tallied) { tally(r); saveProfile(G.profile); }
  if (r.duel) leaveDuel();
  G.run = null;
  for (const p of G.players) p.stopChannel();
  cleanupWorld();
}

/** The run's time and kills go into the records, once, however it ends for the local player. */
function tally(r: RunState): void {
  r.tallied = true;
  if (r.training) return;
  const rec = G.profile.records;
  rec.kills = (rec.kills ?? 0) + r.kills;
  rec.time = Math.round((rec.time ?? 0) + G.time - r.started);
}

/** Save a wave as soon as it is attempted, including a wave the player dies on. Never in training. */
function rememberReached(): void {
  const r = G.run!;
  if (r.training || !G.player.active) return;
  const reached = G.profile.records.bestReached;
  reached[G.arena.biome] = Math.max(reached[G.arena.biome] ?? 0, r.wave);
  saveProfile(G.profile);
}

/** The players still in the run (standing or downed). */
const inRun = (): Player[] => G.players.filter((p) => p.inRun);

/** The wave's foes but its boss (`bossOf`), in groups. */
function buildWave(w: number): SpawnUnit[][] {
  const r = G.run!;
  const pool = BIOMES[G.arena.biome].pool(w);
  // a party meets more foes (and more life on each: `spawnGroup`)
  let budget = WAVES.budget(w) * partyScale(r.party).foes;
  const units: SpawnUnit[] = [];
  if (isBossWave(w)) budget *= 0.55;
  while (budget > 0) {
    const type = weighted(pool);
    budget -= ENEMIES[type].cost;
    // heavies (slammers) become heroes more often
    units.push({ type, hero: Math.random() < WAVES.heroChance(w) * (ENEMIES[type].ai === 'slam' ? 0.5 : 0.25) });
  }
  // split into groups
  const groups = WAVES.groups(w);
  const out: SpawnUnit[][] = Array.from({ length: groups }, () => []);
  units.forEach((u, i) => out[i % groups].push(u));
  return out.filter((g) => g.length);
}

/** The wave's boss, on a boss wave (data/biomes.ts `bossOfWave`): its twin where one rises with it, and its guards where
 *  it comes as an encounter. */
function bossOf(w: number): SpawnUnit[] | null {
  const boss = bossOfWave(G.arena.biome, w);
  if (!boss) return null;
  const twin = boss.twin ? [{ type: boss.twin, hero: false }] : [];
  const guards = Array.from({ length: boss.guards?.count ?? 0 }, (_, i) => ({ type: boss.guards!.id, hero: false, guard: true, at: boss.guards!.at?.[i] }));
  return [{ type: boss.id, hero: false }, ...twin, ...guards];
}

function startWave(): void {
  const r = G.run!;
  r.phase = 'fighting';
  r.waveTime = 0;
  r.party = Math.max(1, inRun().length);
  r.queue = buildWave(r.wave);
  r.nextGroupT = 0;
  r.boss = bossOf(r.wave);
  r.bossT = 0;
  r.packs = G.arena.portals.map(() => 0);
  r.dealt = 0;
  sfx.waveStart();
  emit('waveStarted', r.wave);
}

/** how many spots a foe's rise is drawn from before it takes the last, pushed out of what it's in */
const RISE_TRIES = 8;

/**
 * Where a foe of `radius` rises by `portal`: 0.5 to 3.5 m into the arena and up to 3 m to either side of the gate's
 * middle, a boss 2 m further in and in the middle (it's nearly as wide as the gate), drawn again while the spot is in
 * a prop: risen inside one, it was shoved out in a frame as it first moved (by the Thornwood's west gate, out of a
 * log, and pushed out of one of the log's circles a foe can land in the next).
 */
function riseSpot(portal: Portal, radius: number, boss: boolean): Vec3 {
  const side = new Vec3(-portal.dir.z, 0, portal.dir.x);
  const pos = new Vec3();
  for (let i = 0; i < RISE_TRIES; i++) {
    pos.copy(portal.pos)
      .addScaledVector(portal.dir, rand(0.5, 3.5) + (boss ? 2 : 0))
      .addScaledVector(side, boss ? 0 : rand(-3, 3));
    if (!inObstacle(pos, radius)) break;
  }
  resolveWorld(pos, radius);
  return pos;
}

/** the seconds between two foes of a group coming */
const SPAWN_GAP = 0.09;

/**
 * How long a foe of `def` rising at `pos` in wave `w` takes to come within its reach of the nearest player (s): its
 * rise, then a straight walk at its wave's pace (each foe's own is a few percent either way, and a prop in the way
 * makes a walk longer).
 */
function reachIn(def: EnemyDef, pos: Vec3, w: number): number {
  const p = nearestPlayer(pos.x, pos.z);
  if (!p) return RISE_TIME;
  const walk = Math.max(0, Math.hypot(p.pos.x - pos.x, p.pos.z - pos.z) - def.range - p.radius);
  return RISE_TIME + walk / (def.speed * SCALING.speed(w));
}

/**
 * When the boss comes after the wave's first group came (s): as that group's foes would reach the players on
 * average (`reaches`, each from the group's coming), give or take `bossJitter`, never before the last of them is up
 * (`risen`).
 */
function bossAt(reaches: number[], risen: number): number {
  const mean = reaches.reduce((sum, t) => sum + t, 0) / reaches.length;
  return Math.max(risen, mean + rand(-WAVES.bossJitter, WAVES.bossJitter));
}

/** `count` foes cut at random into `packs` packs of one foe at least: each pack's size. */
function packSizes(count: number, packs: number): number[] {
  const cuts = shuffle(Array.from({ length: count - 1 }, (_, i) => i + 1)).slice(0, packs - 1).sort((a, b) => a - b);
  return [...cuts, count].map((cut, i, all) => cut - (i ? all[i - 1] : 0));
}

/** `count` gates for a group: those the wave has sent fewest packs by first, at random among equals. */
function gatesFor(r: RunState, count: number): number[] {
  const order = shuffle(G.arena.portals.map((_, i) => i));
  return order.sort((a, b) => r.packs[a] - r.packs[b]).slice(0, count);
}

/**
 * A group comes by a gate whole, or split over two, three or four, at random, in packs of random sizes, each pack
 * rising at its gate as the others do; the gates the wave has used least first, so none stands idle for a wave
 * (picked at random, two a group, often one twice, two or three were; dealt round all four one foe a gate, every group
 * came alike). The boss comes by any gate: a twin beside it (3.5 m either side of the gate's middle: their chain
 * holds them within reach of each other), an encounter's bosses each by a gate of its own, a guard with a spot of its
 * own (`BossRung.guards.at`) rising there.
 */
function spawnGroup(group: SpawnUnit[]): void {
  const portals = G.arena.portals;
  const r = G.run!;
  // (the wave's first group sets the boss's time)
  const first = r.dealt === 0 && r.boss !== null;
  const bosses = group.every((u) => !!ENEMIES[u.type].boss);
  // (a pair sharing a life rises abreast by one gate; an encounter's bosses each by a gate of their own)
  const pair = bosses && group.some((u) => ENEMIES[u.type].shares);
  const sizes = bosses ? (pair ? [group.length] : group.map(() => 1)) : packSizes(group.length, randInt(1, Math.min(portals.length, group.length)));
  const gates = bosses
    ? (pair ? [randInt(0, portals.length - 1)] : shuffle(portals.map((_, i) => i)).slice(0, group.length))
    : gatesFor(r, sizes.length);
  const reaches: number[] = [];
  const party = partyScale(r.party);
  r.pending += group.length;
  let next = 0;
  sizes.forEach((size, pack) => {
    const portal = portals[gates[pack]];
    r.packs[gates[pack]]++;
    for (let j = 0; j < size; j++) {
      const u = group[next++];
      const def = ENEMIES[u.type];
      portal.pulse();
      // (an encounter's guard rises at its rung's spot for it, where it has one: rising at a gate, it came anywhere; a
      // boss that comes on in the arena's middle grows up out of it: the Rootmother)
      const pos = u.at ? new Vec3(u.at[0], 0, u.at[1])
        : def.bossKit?.comes === 'middle' ? new Vec3(0, 0, 0)
        : riseSpot(portal, def.radius * (u.hero ? HERO.scale : 1), !!def.boss);
      if (pair) {
        // (the twins abreast, rising together)
        pos.addScaledVector(new Vec3(-portal.dir.z, 0, portal.dir.x), (j ? 1 : -1) * 3.5);
        resolveWorld(pos, def.radius);
      }
      if (first) reaches.push(j * SPAWN_GAP + reachIn(def, pos, r.wave));
      pendingUnits.add(u);
      schedule(bosses ? 0 : j * SPAWN_GAP, () => {
        pendingUnits.delete(u);
        r.pending--;
        if (G.run === r && r.phase === 'fighting') spawnEnemy(u.type, pos, { wave: r.wave, hero: u.hero, guard: u.guard, lifeMult: def.boss ? party.boss : party.life });
      });
    }
  });
  r.dealt += group.length;
  if (first) r.bossT = bossAt(reaches, (Math.max(...sizes) - 1) * SPAWN_GAP + RISE_TIME);
}

/** The host's (or solo) run: a guest's follows the host's reports instead. */
export function updateRun(dt: number): void {
  const r = G.run;
  // (a duel has turns of its own, on every game: game/duel.ts)
  if (r?.duel) { updateDuel(dt); return; }
  // (each game's own hero's hits on his partners, every game alike: game/friendlyFire.ts)
  standAllies();
  if (!r || fightGuest()) return;
  // multiplier decays without kills
  if (r.multiplier > 1) {
    r.multTimer += dt;
    if (r.multTimer > RUN.multiplierDecay) { r.multiplier--; r.multTimer = 0; r.multKills = 0; }
  }
  if (r.phase !== 'over') updateDowned(dt);

  if (r.phase === 'countdown') {
    // (held while a guest readies the run: its device may take long over the fight's programs, and the wave came
    // without it; never longer than `COOP.waitForGuests`)
    r.held = fightHost() && readying.guests.length > 0 && G.time - r.started < COOP.waitForGuests;
    if (!r.held) r.timer -= dt;
    if (r.timer <= 0) startWave();
  } else if (r.phase === 'fighting') {
    r.waveTime += dt;
    const alive = G.enemies.filter((e) => e.alive && !e.ally).length;
    r.nextGroupT -= dt;
    if (r.queue.length && (r.nextGroupT <= 0 || alive === 0) && alive < WAVES.maxAlive(r.wave, partyScale(r.party).alive)) {
      spawnGroup(r.queue.shift()!);
      r.nextGroupT = WAVES.groupInterval;
    }
    // the boss once the wave's first group has come, at its time (`bossAt`), or at once when the rest of the wave has
    // all come and none of it stands
    if (r.boss && r.dealt > 0 && r.boss.every((unit) => foeWarm(unit.type))) {
      r.bossT -= dt;
      if (r.bossT <= 0 || (!r.queue.length && alive + r.pending === 0)) { spawnGroup(r.boss); r.boss = null; }
    }
    r.remaining = alive + r.pending + r.queue.reduce((n, g) => n + g.length, 0) + (r.boss?.length ?? 0);
    if (r.remaining === 0) waveCleared();
  } else if (r.phase === 'cleared') {
    // on to the next wave once everyone still in the run chose to (a partner leaving counts too); a partner down
    // between waves holds it until he's raised and chooses, or bleeds out (counted only standing, he was passed
    // over, from play: "when player is res'ed between waves... next wave automatically starts, it should not")
    const staying = G.players.filter((q) => q.inRun);
    if (staying.length && staying.every((q) => r.votes.has(q.slot))) nextWave();
  }
}

/** Downed players bleed out, unless a teammate stands by them raising them (holding the revive key, pointed at them
 *  as it went down: game/revive.ts): while one does, their clock stops, and each helper speeds the raise (two
 *  raise twice as fast). (The guests are told each one's clock and
 *  revive in the snapshots.) */
function updateDowned(dt: number): void {
  // (down between waves with no partner left standing to raise him, the wave won: he gets up, as at its end)
  const between = G.run!.phase === 'cleared' && !G.players.some((q) => q.active);
  for (const p of G.players) {
    if (!p.downed || !p.inRun) continue;
    if (p.bleed <= 0) { playerOut(p, 'dead'); continue; }
    if (between) { upAtWaveEnd(p, false); continue; }
    const helpers = G.players.filter((q) => raises(q, p)).length;
    if (helpers === 0) p.bleed = Math.max(0, p.bleed - dt);
    p.revive = helpers > 0 ? p.revive + (helpers * dt) / COOP.reviveTime : Math.max(0, p.revive - dt / COOP.reviveTime);
    if (p.revive >= 1) {
      p.raise();
      creditRaise(p);
      floatText(p.pos.x, 2.6, p.pos.z, 'Revived', 'info', '#ffe6a0');
      runHooks.raised(p);
      // (raised between waves: his choice is his to make now)
      if (p.local) refreshDecision();
    }
  }
}

/**
 * A hero still down with time on his clock as the wave is won gets up by himself, with what a partner's raise gives
 * him, and his choice his own. One whose clock ran out stays fallen (from play: "when wave completed, it should auto
 * revive you if no one revived... if timer is left"; before, every hero down as the wave ended fell for good and lost
 * his bag). `forfeit`: he lay down through the wave's end, so that wave gives him nothing, neither its reward nor what
 * he found in it before he fell (from review: "Should not be awarded gear for this last wave where they fell"); his
 * spoils of the waves before are kept. Down between waves with every partner gone, his spoils were won standing.
 */
function upAtWaveEnd(p: Player, forfeit: boolean): void {
  p.raise();
  floatText(p.pos.x, 2.6, p.pos.z, 'Revived', 'info', '#ffe6a0');
  runHooks.raised(p, forfeit);
  if (p.local && forfeit) forfeitWave();
  if (p.local) refreshDecision();
}

/** the local hero's bag as this wave began (`startNextWave`, `startRun`): what he gained after it is the wave's */
let bagAtWave = 0;

/** The local hero's finds of this wave left behind, his bag as it was when the wave began (each game its own hero's). */
export function forfeitWave(): void {
  const r = G.run;
  if (!r || r.bag.length <= bagAtWave) return;
  r.bag.length = bagAtWave;
  emit('lootGained');
}

function waveCleared(): void {
  const r = G.run!;
  r.phase = 'cleared';
  r.votes.clear();
  // the wave's reward goes to those standing as it's won, never to one who gets up after it
  const standing = G.players.filter((p) => p.active);
  // down as the wave ends: up again with time left on his clock, the wave's spoils left behind; fallen for good without
  for (const p of G.players) if (p.downed && p.inRun) {
    if (p.bleed > 0) upAtWaveEnd(p, true);
    else playerOut(p, 'dead');
  }
  // the wave's reward, counted in one by one, for everyone still standing
  const n = r.training ? 0 : LOOT.waveRewards(r.wave);
  for (const p of standing) {
    for (let i = 0; i < n; i++) schedule(0.25 + i * 0.16, () => {
      if (!(G.run === r && p.active)) return;
      const pr499 = pr499WaveReward(i, p.cls, r.wave); // PR 499's test gear
      giveLoot(p, pr499 ?? rollDrop(p.cls, r.wave, LOOT.waveRewardBonus(r.wave)), true);
    });
  }
  G.arena.setCalm(1);
  runHooks.cleared();
  showCleared();
  emit('waveCleared', r.wave);
}

/** The wave's end here: the records, and the choice for a player still in. */
export function showCleared(): void {
  const r = G.run!;
  const rec = G.profile.records;
  if (!r.training) {
    if (G.player.active) rec.bestWave = Math.max(rec.bestWave, r.wave);
    saveProfile(G.profile);
  }
  sfx.waveClear();
  // a player still in gets the choice, which grows out of the wave badge and says it all
  if (G.player.active) ui.showDecision();
  else ui.banner(`Wave ${r.wave} Cleared`);
}

/** The local player chose Continue: the next wave starts once everyone still in has. */
export function continueRun(): void {
  const r = G.run;
  if (!r || r.phase !== 'cleared' || !G.player.active || r.votes.has(G.player.slot)) return;
  vote(G.player);
}

/** The choice after a wave drawn again for the local player, where it shows (a Continue sent, counted or given up). */
export function refreshDecision(): void {
  if (G.run?.phase === 'cleared' && G.player.active) ui.showDecision();
}

/** A player's Continue (the host counts them all). */
export function vote(p: Player): void {
  G.run!.votes.add(p.slot);
  runHooks.voted(p);
  if (G.player.active) ui.showDecision();   // shows who is still deciding
}

function nextWave(): void {
  const r = G.run!;
  if (!r.training) r.wave++; // training repeats the selected wave; it cannot unlock later ones
  r.phase = 'countdown';
  r.timer = RUN.countdown;
  runHooks.nextWave();
  startNextWave();
}

/** The next wave's countdown here (a guest's on the host's word). */
export function startNextWave(): void {
  const r = G.run!;
  bagAtWave = r.bag.length;
  rememberReached();
  // Continue makes the local hero whole, on every game for its own (a player's Health and cooldowns are his own
  // game's: healed on the host alone, a guest's hero got nothing)
  const p = G.player;
  if (p.active) {
    p.heal(p.stats.maxLife * RUN.healOnContinue);
    p.energy = Math.min(p.stats.maxEnergy, p.energy + p.stats.maxEnergy * RUN.energyOnContinue);
    p.cooldowns.clear();   // every skill's, a draught's and gear's too
    p.costRuns.clear();    // and Bloodrush's cost back to its own
  }
  r.votes.clear();
  G.arena.setCalm(0);
  ui.hideDecision();
  emit('waveContinued', r.wave);
  // (a game whose player didn't vote, out of the run and watching, readies the boss now: game/bossReady.ts)
  void readyNextBoss(r.wave);
  const boss = bossOfWave(G.arena.biome, r.wave);
  ui.banner(`${r.training ? 'Training · ' : ''}Wave ${r.wave}`, r.training
    ? 'Holographic enemies · No damage, loot or score'
    : boss?.banner ?? 'Hold the line');
}

/** The local player banks: out of the run with the spoils (the others may carry on). */
export function bankRun(): void {
  const r = G.run;
  if (!r || r.phase !== 'cleared' || !G.player.active) return;
  playerOut(G.player, 'banked');
}

function onPlayerDied(p: Player): void {
  const r = G.run;
  if (!r || r.phase === 'over') return;
  // (in a duel no one is raised: the fallen lie till the round is over)
  if (r.duel) { duelFall(p); return; }
  // a guest's own fall, as the host will rule it (it says so a moment later, and what else follows)
  if (fightGuest()) {
    if (p.local && G.players.some((q) => q !== p && q.active)) p.goDown();
    return;
  }
  // with a teammate still standing, a fall is a chance to be raised
  if (isCoop() && G.players.some((q) => q !== p && q.active)) {
    p.goDown();
    runHooks.down(p);
    return;
  }
  // nobody left standing: the run is lost for everyone still in it
  for (const q of G.players) if (q.inRun) playerOut(q, 'dead');
}

/**
 * A player leaves the run for good: banked with their spoils, or dead and without them. The run is
 * over once nobody is left in it; until then those out watch the rest.
 */
export function playerOut(p: Player, kind: 'banked' | 'dead'): void {
  const r = G.run;
  if (!r || p.out) return;
  if (p.downed) p.bleedOut();
  p.out = kind;
  p.standDown();
  if (kind === 'banked') bankedAway(p);
  if (p.local) finishLocal(kind);
  runHooks.out(p, kind);
  if (!fightGuest() && !inRun().length) endRun();
}


/** A banked player steps out of the arena in a shimmer. */
export function bankedAway(p: Player): void {
  for (let i = 0; i < 30; i++) {
    particles.glow.spawn({
      x: p.pos.x + rand(-0.5, 0.5), y: rand(0, 1.8), z: p.pos.z + rand(-0.5, 0.5), vy: rand(1, 3),
      life: rand(0.5, 0.9), size: rand(0.08, 0.2), sizeEnd: 0, color: col(0xffe0a0, 2.5), colorEnd: col(0xff9a40, 0.4),
    });
  }
  p.show(false);
}

/** Nobody left in the run. */
export function endRun(): void {
  const r = G.run;
  if (!r || r.phase === 'over') return;
  r.phase = 'over';
  ui.hideDecision();
  runHooks.over();
}

/** The local player's run ends: the records, the bank (or the loss) and the summary. */
function finishLocal(kind: 'banked' | 'dead', note?: string): void {
  const r = G.run!;
  aleRunEnds();
  const rec = G.profile.records;
  ui.hideDecision();
  let extra: { toStash?: Item[]; over?: number } = {};
  if (!r.training && kind === 'banked') {
    // banking unlocks this wave as a start; dying does not
    const best = rec.bestBanked;
    best[G.arena.biome] = Math.max(best[G.arena.biome] ?? 0, r.wave);
    extra = bankItems(G.profile, r.bag);
  }
  if (!r.training) {
    rec.bestScore = Math.max(rec.bestScore, Math.round(r.score));
    // (the waves cleared: a bank comes after its wave is won, a death during it)
    const cleared = r.wave - r.first + (kind === 'banked' ? 1 : 0);
    recordRunEnd(kind, cleared, G.time - r.started, kind === 'banked' ? r.bag : []);
    if (!r.tallied) tally(r);
    saveProfile(G.profile);
  }
  const show = () => {
    r.summarized = true;
    r.watched = r.phase !== 'over' && G.players.some((p) => !p.local && p.inRun);
    ui.showSummary({ training: r.training, outcome: kind, wave: r.wave, score: Math.round(r.score), kills: r.kills, bag: r.bag.slice(), ...extra, note, watch: r.watched });
  };

  // the fall plays out before the summary
  if (kind === 'dead') schedule(2.6, () => { if (G.run === r) show(); });
  else show();
}

/** Co-op guest: the host left mid-run. What was found is kept, as if banked. */
export function hostLeft(): void {
  const r = G.run;
  if (!r) return;
  r.phase = 'over';
  if (!G.player.out) {
    G.player.out = 'banked';
    finishLocal('banked', r.training ? 'The host left: training ended.' : 'The host left the game: your spoils are safe.');
  }
}


/** Co-op guest: the host says the local player is out (bled out, or the party fell). */
export function localOut(kind: 'banked' | 'dead'): void {
  if (!G.run || G.player.out) return;
  if (G.player.downed) G.player.bleedOut();
  G.player.out = kind;
  G.player.standDown();
  finishLocal(kind);
}

function onEnemyKilled(e: Enemy): void {
  const r = G.run;
  if (!r || fightGuest()) return;
  if (r.training || e.training) return;
  // (what a boss brings into its fight is no foe: a seed pod popped or hatched counts for nothing)
  if (e.def.broughtBy) return;
  r.kills++;
  r.score += e.score * RUN.scorePerKill * r.multiplier;
  r.multTimer = 0;
  if (++r.multKills >= RUN.killsPerMultiplier && r.multiplier < RUN.multiplierMax) { r.multiplier++; r.multKills = 0; }
  // a boss pays everyone standing (an encounter's guard a drop, its main boss the whole); any other kill pays whoever
  // landed it
  if (e.boss) {
    // (a guard pays one; a twin felled with its brother nothing: the pair pays once)
    const drops = e.guard ? 1 : e.noSpoils ? 0 : LOOT.bossDrops;
    for (const p of G.players) {
      if (!p.active) continue;
      for (let i = 0; i < drops; i++) schedule(i * 0.25, () => { if (G.run === r && p.active) giveLoot(p, rollDrop(p.cls, r.wave + 1, 0.8)); });
    }
    return;
  }
  const p = e.killer?.active ? e.killer : G.players.find((q) => q.active);
  if (!p) return;
  if (e.hero ? Math.random() < LOOT.heroDropChance : Math.random() < LOOT.killDropChance) giveLoot(p, rollDrop(p.cls, r.wave, e.hero ? 0.4 : 0));
}

/** Loot for a player: into our bag, or sent to a partner's game for theirs. */
function giveLoot(p: Player, item: Item, reward = false): void {
  if (p.local) gainLoot(item, reward);
  else runHooks.loot(p, item, reward);
}

let lootFxAt = -1;
let lootFxCount = 0;
let lootUiQueued = false;

/**
 * Loot goes straight into the run's bag, with nothing on the floor. Only its rarity shows (a
 * "+1 Epic" over the player and the HUD's counts) until the run is banked.
 */
export function gainLoot(item: Item, reward = false): void {
  const r = G.run;
  if (!r || r.training || G.player.out) return;
  r.bag.push(item);
  // (a wave's reward still counting in as the next wave's countdown begins is the wave before's: never left behind)
  if (reward) bagAtWave++;
  if (lootFxAt !== G.time) {
    lootFxAt = G.time;
    lootFxCount = 0;
  }
  // Throttle per-frame loot floaters/SFX and coalesce DOM spoils rebuilds so mass AoE kills don't paint 200 canvas labels + 200 DOM rebuilds in one tick.
  if (lootFxCount < 4) {
    lootFxCount++;
    const info = rarityOf(item.rarity), p = G.player.pos;
    floatText(p.x, 2.7, p.z, `+1 ${info.name}`, 'info', info.color);
    if (lootFxCount === 1) sfx.loot(rarityIndex(item.rarity));
  }
  if (!lootUiQueued) {
    lootUiQueued = true;
    const run = r;
    queueMicrotask(() => {
      lootUiQueued = false;
      if (G.run === run) emit('lootGained', item);
    });
  }
}
