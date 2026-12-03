// The fight in co-op: the host's game simulates it and reports it; the guests show it.
// Every frame the host sends what happened (spawns, deaths, attack effects, loot, the run's turns)
// and, at the send rate, a snapshot of where everything stands (enemies, the downed, the run), each
// stamped with the host's clock. A guest plays them out on the host's timeline (net/timeline): its
// enemies are copies read between the snapshots, and each event is applied when its time comes, so
// a blow lands as its swing shows and is judged against where the guest stands on its own screen.
// Its own character stays its own to move and cast, and what its skills hit, it deals there and
// then on its copies and reports to the host, which deals it on its foes (the guest's kill).
import { Vec3 } from '../engine/api/index.ts';
import { readyNextBoss } from '../game/bossReady';
import { biomeReady, readyBiome } from '../game/biomeReady';
import { foeWarm } from '../game/warmup';
import { G } from '../state';
import { setSpawnSink, spawnEnemy } from '../entities/spawner';
import { setFxSink, fx, FX, type FxName } from '../entities/enemyAI';
import { EVADE_HOW } from '../entities/evade';
import { inObstacle } from '../world/collision';
import { setDealtSink, DAMAGE_TYPES, type DealtHit } from '../combat/damage';
import { flingFrom, flingRow } from '../combat/fling';
import { setPropSink, setPropLife } from '../world/destructible';
import { runHooks, vote, refreshDecision, playerOut, showCleared, startNextWave, gainLoot, localOut, endRun, bankedAway, type RunPhase } from '../game/run';
import { on, emit } from '../events';
import { sfx } from '../core/audio';

import { newItemId } from '../loot/items';
import { legalFrom } from '../loot/legal';
import { hitMost } from '../combat/hitMost';
import { LEGAL } from '../data/legal';
import { creditRaise } from '../game/stats';
import { netLog } from './netlog';
import { fightRole } from './role';
import { Playout, Smoother, Track, type Pose } from './timeline';
import { clearEnemies, type Enemy } from '../entities/enemy';
import { clearProjectiles } from '../combat/projectiles';
import { clearEffects } from '../fx/effects';
import type { BiomeId } from '../data/biomes';
import type { Player } from '../entities/player';
import type { EnemyId } from '../data/enemies';
import type { Item } from '../types';
import { stepNow } from '../core/steadySteps';

/** A foe's coming, as the host reports it: what a guest's copy of it is made from. */
export type SpawnEvent = { k: 'spawn'; id: number; ty: EnemyId; h: 0 | 1; tr: 0 | 1; gd?: 1; n: string; x: number; z: number; f: number; ml: number; w: number };

type WorldEvent =
  | SpawnEvent
  | { k: 'biome'; b: BiomeId }
  | { k: 'die'; id: number; f?: number[] }
  | { k: 'fx'; n: FxName; a: number[] }
  | { k: 'prop'; i: number; l: number }
  | { k: 'clear' }
  | { k: 'next'; w: number }
  | { k: 'loot'; s: number; item: Item }
  | { k: 'out'; s: number; o: 'banked' | 'dead' }
  | { k: 'down'; s: number }
  | { k: 'raise'; s: number }
  | { k: 'over' };

/** run: [wave, phase, timer, waveTime, score, multiplier, kills, remaining]; votes: slots that chose
 *  Continue; players: [slot, bleed, revive]; enemies: [id, x, z, facing, life, action, t, dur, flags];
 *  acks: [slot, the number of its last hit dealt here] */
interface Snapshot { r: number[]; v: number[]; p: number[][]; e: (number | string)[][]; a: number[][] }

/** A report of the fight: the host's clock as it was sent (ms), what happened, where everything stands. */
export interface WorldMessage { t: number; x?: WorldEvent[]; s?: Snapshot }

/** A guest's hit on a foe, for the host: [its number, foe, amount, crit, type, knock, from x, from z, chill, freeze,
 *  daze, carry, carry's way x, z, evade, evade's x, z, burn, root] (a burn alone, `igniteEnemy`, a daze alone,
 *  `dazeEnemy`, a root alone, `rootEnemy`, a charge's carry, `carryEnemy`, and
 *  the foe getting out of the hero's attack, `evades`, deal nothing), and a kill's throw after them (`flingRow`) */
export type HitReport = number[];

const PHASES: RunPhase[] = ['countdown', 'fighting', 'cleared', 'over'];
const r2 = (v: number): number => Math.round(v * 100) / 100;
const bySlot = (s: number): Player | undefined => G.players.find((p) => p.slot === s);

let events: WorldEvent[] = [];
/** only the host reports, and only the fight */
const push = (ev: WorldEvent): void => { if (fightRole() === 'host' && G.mode === 'run') events.push(ev); };
/** host: each guest's hits dealt here so far, by slot (the number of the last), told back in the snapshots */
const dealtUpTo = new Map<number, number>();

/** guest: the host's reports waiting for their time */
const world = new Playout<WorldMessage>();
/** guest: each foe's reported positions on the host's clock, by id (a foe's may come before its spawn plays), and
 *  its copy's shown place eased onto its track's */
const tracks = new Map<number, Track>();
const smoothers = new Map<number, Smoother>();
/** guest: its hits sent to the host and not yet in a snapshot played here (each foe's life shows them meanwhile) */
let pending: { seq: number; id: number; amount: number }[] = [];
let hitSeq = 0;
let outgoing: HitReport[] = [];
const _pose: Pose = { x: 0, z: 0, vx: 0, vz: 0, f: 0 };
/** guest: the host's clock as this game last showed it (ms) */
let shownAt = NaN;
/** guest: every foe it has had a copy of (or asked the host about, and when: ms), by id */
const copied = new Set<number>();
const asked = new Map<number, number>();
/** how long a guest waits for the host to answer about a foe before asking again (ms) */
const ASK_AGAIN_MS = 1000;
/** guest: how many of the host's snapshots in a row each copy has been missing from (a snapshot names every foe
 *  standing on the host), and how many make it a ghost: a foe the host no longer has, gone here too (`dropGhosts`) */
const unseen = new Map<number, number>();
const GHOST_SNAPSHOTS = 20;
/** guest: its way to the host's game (set by the session): the foes it never had word of, its leaving said again */
let toHost: ((m: Record<string, unknown>) => void) | null = null;
export function setToHost(fn: typeof toHost): void { toHost = fn; }
/**
 * Guest: its own leaving of the run (Bank, or Leave the run) that the host hasn't said back yet, and when it was last
 * sent (ms). It's sent again every `LEAVE_AGAIN_MS` until the host's word of it comes: its game has already banked its
 * spoils and is watching, and a word lost on the way left the host counting it in the run, the others' Bank never
 * ending it (from play, a party of three at wave 38: "everyone pressed bank, it instead went into spectate mode").
 */
let leaving: { t: 'bank' | 'abandon'; at: number } | null = null;
const LEAVE_AGAIN_MS = 1000;
/**
 * Guest: its Continue at the choice on its way to the host: when it was first and last sent (ms), while the host's
 * snapshots don't count it yet. It's sent again every `LEAVE_AGAIN_MS`, its button spinning (`RunState.sending`), and
 * given up after `CONTINUE_WAIT_MS`, the button back for the player to press again (from the owner: "show a spinner on
 * the button, while its being sent to host... and if it failed, just show the button again without spinner, so player
 * can retry"). One lost on the way left the party waiting on it with nothing said (from play: "when trying to continue
 * the wave... the continuing button did not work").
 */
let continuing: { first: number; at: number } | null = null;
const CONTINUE_WAIT_MS = 4000;

/** Guest: its Continue counted by the host, given up, or no longer wanted: the spinner gone, the choice drawn again. */
function continueSettled(counted: boolean): void {
  continuing = null;
  const r = G.run;
  if (!r) return;
  if (!counted) r.votes.delete(G.player.slot);
  r.sending = null;
  refreshDecision();
}

/** A foe's spawn report, made from the foe as it stands (the host's: as it spawns, and for a guest that asks). */
const spawnOf = (e: Enemy): SpawnEvent => ({
  k: 'spawn', id: e.id, ty: e.type, h: e.hero ? 1 : 0, n: e.name, x: r2(e.pos.x), z: r2(e.pos.z), f: r2(e.facing),
  ml: Math.round(e.maxLife), w: G.run?.wave ?? 1, tr: e.training ? 1 : 0, ...(e.guard ? { gd: 1 as const } : {}),
});

/** Hook the fight's reporting in (it only sends anything on a co-op host in a run, or a guest's hits). */
export function initSync(): void {
  setSpawnSink((e) => push(spawnOf(e)));
  setFxSink((n, a) => push({ k: 'fx', n, a: a.map(r2) }));
  setPropSink((i, l) => push({ k: 'prop', i, l }));
  setDealtSink(onDealt);
  on('enemyKilled', (e) => push({ k: 'die', id: e.id, f: e.fling ? flingRow(e.fling) : undefined }));
  runHooks.cleared = () => push({ k: 'clear' });
  runHooks.nextWave = () => push({ k: 'next', w: G.run!.wave });
  runHooks.loot = (p, item) => push({ k: 'loot', s: p.slot, item });
  runHooks.out = (p, o) => {
    push({ k: 'out', s: p.slot, o });
    // (a guest's own leaving, sent by main.ts as it chose: said again until the host's word of it comes)
    if (p.local && fightRole() === 'guest' && !G.run?.duel) {
      leaving = { t: o === 'banked' ? 'bank' : 'abandon', at: performance.now() };
    }
  };
  // (a guest's own Continue, sent by main.ts as it chose: said again until the host's snapshots count it)
  runHooks.voted = (p) => {
    if (!p.local || fightRole() !== 'guest' || !G.run) return;
    const now = performance.now();
    continuing = { first: now, at: now };
    G.run.sending = 'host';
  };
  runHooks.down = (p) => push({ k: 'down', s: p.slot });
  runHooks.raised = (p) => push({ k: 'raise', s: p.slot });
  runHooks.over = () => push({ k: 'over' });
}

export function hostSync(): void { forget(); }
export function stopSync(): void { forget(); }

function forget(): void {
  events = [];
  dealtUpTo.clear();
  world.clear();
  tracks.clear();
  smoothers.clear();
  pending = [];
  outgoing = [];
  copied.clear();
  asked.clear();
  unseen.clear();
  leaving = null;
  continuing = null;
}

/** Guest, each frame: its leaving of the run, or its Continue, said to the host again while the host hasn't taken
 *  it (no word of the leaving back, the Continue not in its snapshots). */
function sayAgain(): void {
  const now = performance.now();
  if (continuing && (G.run?.phase !== 'cleared' || !G.player.active)) continueSettled(true);
  else if (continuing && now - continuing.first >= CONTINUE_WAIT_MS) {
    netLog('our Continue was never counted by the host: given up, to be pressed again');
    continueSettled(false);
  } else if (continuing && now - continuing.at >= LEAVE_AGAIN_MS) {
    continuing.at = now;
    toHost?.({ t: 'vote' });
  }
  if (!leaving || G.run?.phase === 'over') return;
  if (now - leaving.at < LEAVE_AGAIN_MS) return;
  leaving.at = now;
  toHost?.({ t: leaving.t });
}

/** Host: the spawn reports of the foes a guest asked about, those still standing (`foesAsked`). */
export function foesAsked(ids: number[]): SpawnEvent[] {
  if (fightRole() !== 'host' || G.mode !== 'run') return [];
  return G.enemies.filter((e) => e.alive && !e.standIn && ids.includes(e.id)).map(spawnOf);
}

/**
 * Guest: the host's answer about foes it asked of: each copy made where the host has it now (its reports carry it on
 * from there). A guest whose run started after the host's (its fight warmed meanwhile, as a slow device's does)
 * missed their spawns, and showed them nowhere while their attacks played.
 */
export function foesTold(list: SpawnEvent[]): void {
  if (fightRole() !== 'guest' || G.mode !== 'run' || !G.run) return;
  for (const ev of list) {
    // (where its reports have it at the moment shown here, which runs behind the host's: made where the host has it
    // now, a copy jumped back 1.3 m in its first frame)
    const shown = tracks.get(ev.id)?.at(shownAt, _pose) ? { ...ev, x: _pose.x, z: _pose.z, f: _pose.f } : ev;
    apply(shown);
    // (risen long ago on the host's: made rising, the copy stood still in the floor for its rise as the host's foe
    // walked on, and jumped 1.5 m as it ended)
    const copy = G.enemies.find((e) => e.id === ev.id);
    if (copy?.spawning) {
      copy.spawning = 0;
      copy.invulnerable = false;
      copy.setWorldY(0);
    }
  }
}

/** Guest: the host's snapshot names foes it has no copy of and never had: ask the host who they are. */
function askAboutUnknown(rows: (number | string)[][]): void {
  const now = performance.now();
  const unknown = rows.map((row) => row[0] as number).filter((id) => !copied.has(id)
    && now - (asked.get(id) ?? -Infinity) > ASK_AGAIN_MS);
  if (!unknown.length) return;
  for (const id of unknown) asked.set(id, now);
  toHost?.({ t: 'foes?', ids: unknown });
}

/** Host, every frame: the events since the last frame, and the snapshot when one is due. */
export function sendWorld(send: (m: WorldMessage) => void, snapshot: boolean): void {
  if (!events.length && !snapshot) return;
  const m: WorldMessage = { t: Math.round(stepNow() * 10) / 10 };
  if (events.length) { m.x = events; events = []; }
  if (snapshot && G.run) m.s = snap();
  send(m);
}

function snap(): Snapshot {
  const r = G.run!;
  return {
    r: [r.wave, PHASES.indexOf(r.phase), r2(r.timer), r2(r.waveTime), Math.round(r.score), r.multiplier, r.kills, r.remaining,
      r.held ? 1 : 0],
    v: [...r.votes],
    p: G.players.filter((p) => !p.away).map((p) => [p.slot, r2(p.bleed), r2(p.revive)]),
    e: G.enemies.filter((e) => e.deadT < 0 && !e.standIn).map((e) => [
      e.id, r2(e.pos.x), r2(e.pos.z), r2(e.facing), Math.round(e.life),
      e.action?.name ?? '', r2(e.action?.t ?? 0), r2(e.action?.dur ?? 0),
      (e.frozen > 0 ? 1 : 0) | (e.chill > 0 ? 2 : 0) | (e.dazed > 0 ? 4 : 0) | (e.burning > 0 ? 8 : 0)
        | (e.rooted > 0 ? 16 : 0),
    ]),
    a: [...dealtUpTo],
  };
}

/** Host: a guest's hits on the foes, as its own game dealt them on its copies: dealt here too, its kill and loot. */
export function onGuestHits(p: Player, hits: HitReport[]): void {
  if (fightRole() !== 'host' || G.mode !== 'run') return;
  for (const [seq, id, amount, crit, type, knock, ox, oz, chill, freeze, daze, carry, wayX, wayZ, evade, ex, ez, burn, root,
    ...thrown] of hits) {
    dealtUpTo.set(p.slot, Math.max(dealtUpTo.get(p.slot) ?? 0, seq));
    const e = G.enemies.find((q) => q.id === id);
    if (!e || !e.alive) continue;
    if (daze) { e.daze(daze); continue; }
    if (burn) { e.burning = Math.max(e.burning, burn); continue; }
    if (root) { e.root(root); continue; }
    if (carry) { e.carry(p, { x: wayX, z: wayZ }, carry); continue; }
    // (where it blinks to kept clear of the props here too: the guest's copies stand a little off the foes)
    if (evade) { if (evade === EVADE_HOW.duck || !inObstacle({ x: ex, z: ez }, e.radius)) fx('evade', e.id, evade, ex, ez); continue; }
    if (e.invulnerable) continue;
    // (no more than his class's skills and his legal gear can deal: a patched game's numbers are cut down, #1058)
    e.takeDamage(Math.min(amount, hitMost(p, e)), {
      type: DAMAGE_TYPES[type], crit: crit === 1, by: p, chill: chill || undefined, freeze: freeze || undefined,
      ...(knock ? { knock, from: { x: ox, z: oz } } : {}), fling: flingFrom(thrown),
    });
  }
}

/** Guest: an item of the host's loot, a fresh id ours, cut down to what the wave it dropped at rolls. */
function lootFrom(item: Item): Item {
  const it = { ...item, id: newItemId() };
  legalFrom(it, (G.run?.wave ?? 0) + LEGAL.ilvlAhead);
  return it;
}

// --- guest ------------------------------------------------------------------------------------
/** Guest: the local player's hit on a foe, shown on its copy already (combat/damage), goes to the host. */
function onDealt(e: Enemy, hit: DealtHit): void {
  if (fightRole() !== 'guest' || G.mode !== 'run') return;
  hitSeq++;
  pending.push({ seq: hitSeq, id: e.id, amount: hit.amount });
  const from = hit.from ?? { x: 0, z: 0 };
  outgoing.push([
    hitSeq, e.id, r2(hit.amount), hit.crit ? 1 : 0, DAMAGE_TYPES.indexOf(hit.type),
    r2(hit.knock ?? 0), r2(from.x), r2(from.z), r2(hit.chill ?? 0), r2(hit.freeze ?? 0), r2(hit.daze ?? 0),
    r2(hit.carry?.seconds ?? 0), r2(hit.carry?.way.x ?? 0), r2(hit.carry?.way.z ?? 0),
    hit.evade?.how ?? 0, r2(hit.evade?.x ?? 0), r2(hit.evade?.z ?? 0), r2(hit.burn ?? 0), r2(hit.root ?? 0),
    ...(hit.fling ? flingRow(hit.fling) : []),
  ]);
}

/** Guest: its hits since it last sent them, for the host (null: none). */
export function takeHits(): HitReport[] | null {
  if (!outgoing.length) return null;
  const hits = outgoing;
  outgoing = [];
  return hits;
}

function trackOf(id: number): Track {
  let track = tracks.get(id);
  if (!track) tracks.set(id, (track = new Track()));
  return track;
}

/**
 * Guest: the host's report of the fight arrived (its time heard by the session). Where the foes are goes into their
 * tracks at once (the reports after the moment shown are what's read between); the rest waits for its time.
 */
export function onWorld(m: WorldMessage): void {
  if (fightRole() !== 'guest' || G.mode !== 'run' || !G.run) return;
  for (const ev of m.x ?? []) {
    if (ev.k === 'spawn') trackOf(ev.id).add(m.t, { x: ev.x, z: ev.z, vx: 0, vz: 0, f: ev.f }, undefined, false);
  }
  for (const row of m.s?.e ?? []) {
    const [id, x, z, f] = row as number[];
    trackOf(id).add(m.t, { x, z, vx: 0, vz: 0, f }, undefined, false);
  }
  world.push(m.t, m);
}

/** Guest, each frame (`dt` s) before anything moves: the host's reports played up to `at` (its clock, ms), each copy
 *  put where its track has it then. */
export function playWorld(at: number, dt: number): void {
  if (fightRole() !== 'guest' || G.mode !== 'run' || !G.run || Number.isNaN(at)) return;
  shownAt = at;
  sayAgain();
  for (const m of world.due(at)) {
    if (m.x) for (const ev of m.x) apply(ev);
    if (m.s && G.run) applySnapshot(m.s);
    if (!G.run) return;
  }
  for (const e of G.enemies) {
    const track = tracks.get(e.id);
    if (!e.net || !e.alive || !track?.at(at, _pose)) continue;
    let smoother = smoothers.get(e.id);
    if (!smoother) smoothers.set(e.id, (smoother = new Smoother()));
    // (a copy its own hero's charge carried, let go where its own game had it: eased from there onto its track)
    if (e.handOff) smoother.easeFrom(e.pos.x, e.pos.z);
    e.handOff = false;
    smoother.follow(_pose, track, dt, e.net);
  }
}

function apply(ev: WorldEvent): void {
  switch (ev.k) {
    case 'biome':
      // (one not built here yet: built and warmed first, game/biomeReady.ts)
      if (!biomeReady(ev.b)) { void readyBiome(ev.b).then(() => apply(ev)); return; }
      for (const player of G.players) player.stopChannel();
      clearProjectiles(); clearEffects(); clearEnemies();
      G.arena.setBiome(ev.b);
      return;
    case 'spawn': {
      // (a boss not readied here yet: readied now, its copy made when the host is asked of it again, `foes?`)
      if (!foeWarm(ev.ty)) { void readyNextBoss(ev.w); return; }
      copied.add(ev.id);
      asked.delete(ev.id);
      if (G.enemies.some((e) => e.id === ev.id)) return;
      const e = spawnEnemy(ev.ty, new Vec3(ev.x, 0, ev.z), { id: ev.id, name: ev.n, maxLife: ev.ml, hero: !!ev.h, wave: ev.w, training: !!ev.tr, guard: !!ev.gd });
      e.facing = ev.f;
      e.net = { x: ev.x, z: ev.z, vx: 0, vz: 0, f: ev.f };
      return;
    }
    case 'die': {
      const e = G.enemies.find((x) => x.id === ev.id);
      if (e?.alive) e.die(flingFrom(ev.f));
      forgetCopy(ev.id);
      return;
    }
    case 'fx': (FX[ev.n] as (...a: number[]) => void)(...ev.a); return;
    case 'prop': { const p = G.arena.props[ev.i]; if (p) setPropLife(p, ev.l); return; }
    case 'clear':
      // (the host's wave ends with none of its foes standing: a copy still up here is a ghost)
      for (const e of G.enemies) if (e.net && e.alive) dropGhost(e);
      G.run!.phase = 'cleared'; G.run!.votes.clear(); G.arena.setCalm(1); showCleared(); emit('waveCleared', G.run!.wave);
      return;
    case 'next': G.run!.wave = ev.w; G.run!.phase = 'countdown'; startNextWave(); return;
    // (the host's loot, cut down to what the wave it dropped at rolls: loot/legal.ts, #1058)
    case 'loot': if (ev.s === G.player.slot) gainLoot(lootFrom(ev.item)); return;
    case 'out': {
      const p = bySlot(ev.s);
      if (!p) return;
      if (p.local) { leaving = null; if (ev.o === 'dead' && p.alive) p.die(); localOut(ev.o); return; }
      if (p.out) return;
      if (ev.o === 'dead') { if (p.alive) p.die(); p.bleedOut(); }
      p.out = ev.o;
      if (ev.o === 'banked') bankedAway(p);
      return;
    }
    // (a player who left the run already, the host's word of its fall coming after it, is out, not down: a guest that
    // left saw "You are down" through the rest of the run)
    case 'down': { const p = bySlot(ev.s); if (p && !p.out) { if (p.alive) p.die(); p.goDown(); } return; }
    case 'raise': {
      const p = bySlot(ev.s);
      if (!p) return;
      p.raise();
      creditRaise(p);
      // (raised between waves: the choice is his own to make now, as the host's game waits for it)
      if (p.local) refreshDecision();
      return;
    }
    case 'over': leaving = null; endRun(); return;
  }
}

/** Guest: what it kept on a copy of foe `id`, let go as the copy goes. */
function forgetCopy(id: number): void {
  tracks.delete(id);
  smoothers.delete(id);
  unseen.delete(id);
}

/**
 * Guest: a copy of a foe the host no longer has, gone here too, as a foe dies (the host's foes only ever leave by
 * dying, and its kill or loot is the host's alone: a guest's `onEnemyKilled` counts nothing). Its death's report never
 * came to this game, or came before the copy was made, and the copy stood where its last report left it for the rest
 * of the run, its bar still up, through the choice after the wave and on into the next (from play, #579: "frozen
 * enemies remain frozen after completing a wave").
 */
function dropGhost(e: Enemy): void {
  e.die();
  forgetCopy(e.id);
}

/** Guest: the copies missing from `GHOST_SNAPSHOTS` of the host's snapshots in a row (a second of them), dropped. */
function dropGhosts(rows: (number | string)[][]): void {
  const standing = new Set(rows.map((row) => row[0] as number));
  for (const e of G.enemies) {
    if (!e.net || !e.alive) continue;
    if (standing.has(e.id)) { unseen.delete(e.id); continue; }
    const missing = (unseen.get(e.id) ?? 0) + 1;
    if (missing >= GHOST_SNAPSHOTS) dropGhost(e);
    else unseen.set(e.id, missing);
  }
}

/** Report an explicit battlefield swap before the replacement foes are reported. */
export function sendBiomeSwap(biome: BiomeId): void { push({ k: 'biome', b: biome }); }

/** Our hits on foe `id` the host hadn't dealt yet as of the snapshot just played. */
const pendingOn = (id: number): number => pending.reduce((sum, h) => (h.id === id ? sum + h.amount : sum), 0);

function applySnapshot(s: Snapshot): void {
  const r = G.run!;
  const [wave, phase, timer, waveTime, score, mult, kills, remaining, held] = s.r;
  Object.assign(r, { wave, timer, waveTime, score, multiplier: mult, kills, remaining, held: held === 1 });
  // the wave starts when the host's countdown runs out (the other turns of the run come as events)
  if (PHASES[phase] === 'fighting' && r.phase === 'countdown') { r.phase = 'fighting'; sfx.waveStart(); emit('waveStarted', r.wave); }
  // (a run joined under way: its turn as the host has it, whatever it was, as no event of its turns came before)
  if (G.player.out === 'watching' && PHASES[phase] !== 'over') r.phase = PHASES[phase];
  r.votes = new Set(s.v);
  // (our Continue counted by the host at last, or still on its way: counted here meanwhile, the choice still waiting)
  if (continuing && r.votes.has(G.player.slot)) continueSettled(true);
  else if (continuing) r.votes.add(G.player.slot);
  for (const [slot, bleed, revive] of s.p) {
    const p = bySlot(slot);
    if (!p) continue;
    p.bleed = bleed; p.revive = revive;
  }
  // (each player's life is its own game's: it comes with that player's own reports)
  const acked = s.a?.find(([slot]) => slot === G.player.slot)?.[1] ?? 0;
  pending = pending.filter((h) => h.seq > acked);
  askAboutUnknown(s.e);
  dropGhosts(s.e);
  for (const [id, , , , life, act, t, dur, flags] of s.e as [number, number, number, number, number, string, number, number, number][]) {
    const e = G.enemies.find((q) => q.id === id);
    if (!e || !e.alive) continue;
    // the host's count, less our hits on their way to it (shown on the copy as they landed)
    const shown = life - pendingOn(id);
    if (shown < e.life - 0.5) e.hitT = 1;
    e.life = shown;
    // (raised, never cleared: a freeze, chill or daze our own hit put on shows at once and the copy's own clock ends it)
    if (flags & 1) e.frozen = Math.max(e.frozen, 0.3);
    if (flags & 2) e.chill = Math.max(e.chill, 0.3);
    if (flags & 4) e.dazed = Math.max(e.dazed, 0.3);
    if (flags & 8) e.burning = Math.max(e.burning, 0.3);
    // (its vines drawn on the copy: the bloom's own game drew them whole, combat/skills/snarebloom.ts)
    if (flags & 16) e.rooted = Math.max(e.rooted, 0.3);
    if (!act) e.action = null;
    else if (!e.action || e.action.name !== act || Math.abs(e.action.t - t) > 0.2) e.action = { name: act, dur, t, events: [], cleanup: null };
  }
}

// --- host ---------------------------------------------------------------------------------------
/**
 * Host: a guest's choice in the run. Its leaving (Bank, Leave the run) is its own game's: that game has banked its
 * spoils (or let them go) and watches, so it's taken whenever the guest is still in the run here, whatever this game
 * held of him meanwhile (a Bank refused here for a guest it showed down or away left the party waiting on him for
 * good). One that comes again (the guest never heard our word of it) is said back again.
 */
export function onGuestControl(p: Player, m: Record<string, unknown>): void {
  if (!G.run || G.mode !== 'run') return;
  if (m.t === 'vote') guestContinues(p);
  else if (m.t === 'bank' || m.t === 'abandon') guestLeaves(p, m.t === 'bank' ? 'banked' : 'dead');
}

/**
 * Host: a guest's Continue at the choice, taken from any guest still in the run here: one this game showed down or
 * away (its own game had him standing at the choice) was dropped with nothing said, and the party waited on him. One
 * that comes again (our snapshots hadn't counted it yet as it was sent) is counted once.
 */
function guestContinues(p: Player): void {
  const r = G.run!;
  if (r.phase !== 'cleared' || p.out) {
    netLog(`slot ${p.slot}'s Continue passed over: ${p.out ? `out (${p.out})` : `the run ${r.phase}`}`);
    return;
  }
  if (r.votes.has(p.slot)) return;
  if (!p.active) netLog(`slot ${p.slot}'s Continue taken, shown ${p.away ? 'away' : 'down'} here`);
  vote(p);
}

/** Host: a guest has left the run on its own game: out here too, or, out already, its word said back again. */
function guestLeaves(p: Player, kind: 'banked' | 'dead'): void {
  const r = G.run!;
  // (a duel's watchers are out as a banked player is, and a Bank has no place in it)
  if (r.phase === 'over' || (r.duel && kind === 'banked')) return;
  // (a watcher of a run it joined under way was never in it: nothing to say back, net/watchJoin.ts)
  if (p.out) { if (!r.duel && p.out !== 'watching') push({ k: 'out', s: p.slot, o: p.out }); return; }
  if (kind === 'banked' && (r.phase !== 'cleared' || !p.active)) {
    netLog(`slot ${p.slot}'s Bank taken in ${r.phase}${p.active ? '' : ` (shown ${p.away ? 'away' : 'down'} here)`}`);
  }
  playerOut(p, kind);
}
