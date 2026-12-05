// Load-time shader warm-up. The lobby's, before it shows: its village compiled as it's built (`compileTheBiome`),
// every effect, loot and skill visual (the lobby lets the hero try his skills on its dummies) compiled with the hero
// as he's built (`compileTheLobby`), then all drawn with the hero wearing all he can (`warmLobby`); the fight's
// foes are built meanwhile, as it waits on the GPU (`buildAhead`). The rest after it (`warmTheRest`), as two needs
// (game/warm.ts): the fight's (every foe, the biomes) and the other classes' heroes (and the hall of heroes' room they
// stand in), a part at a time behind the lobby, a step a frame, once the loading screen has left and where this build
// warmed them on this machine before (they come from the GPU's cache), else at once when something needs them (the
// heroes' as the hero nears their hall: game/village.ts). Each briefly creates one of
// everything that brings its own materials, compiles their shaders and clears it all again: with core/shaders.ts
// pinning programs, nothing compiles mid-fight. Compiling a program took ANGLE a third of a second on a first visit,
// and a third of the boot's are the fight's alone (`lab programs`).
import { painted } from '../world/arena';
import { AHEAD, handOverPaced } from '../engine/pipelinesAside';
import { isLazyFoe, loadFoe } from '../entities/bosses';
import { lampsLetGo } from './village';
import { Mesh, Node, Vec3 } from '../engine/api/index.ts';
import { G } from '../state';
import { behindTheLobby, warmUp, type Swap, type WarmedUp } from '../core/shaders';
import { sceneTarget } from '../core/renderer';
import { mapsArrived } from '../core/textures';
import { ENEMIES, type EnemyId } from '../data/enemies';
import { BIOME_IDS, type BiomeId } from '../data/biomes';
import { SKILL_IMPLS } from '../combat/skills/index';
import { CLASSES } from '../data/classes/index';
import { modelSteps } from '../entities/models/index';
import { built, builtInSlices } from '../entities/models/steps';
import { BEHIND, buildLater, finishInSlices, finishNow } from './behind';
import { perfClock } from '../core/perfClock';
import { makeHeadAhead, preloadHeads } from '../entities/models/head';
import { heroDetail } from '../entities/models/armor';
import { Enemy } from '../entities/enemy';
import { heroLights } from '../entities/player';
import { crowdSlots, joinCrowd, leaveCrowd } from '../entities/models/crowd';
import { swarmWarmMeshes } from '../entities/models/swarmBank';
import { clearEffects, shockwave, groundFlash, decal, telegraph, lightning, iceSpikes, glyphMarker, lightPillar, crackDecal, crystalBurst } from '../fx/effects';
import { rubble } from '../fx/rubble';
import { clearLights } from '../fx/lights';
import { particles } from '../fx/particles';
import { coreSamples } from '../combat/projectiles';
import { sporeOrbSample } from '../fx/sporeOrb';
import { riftBoltSamples } from '../fx/riftBolts';
import { vineSamples } from '../fx/vine';
import { swingTrailSamples } from '../fx/swingTrail';
import { groundSamples } from './groundItems';
import { compileOutline, warmOutline, type OutlineTarget } from '../ui/overlay/outline';
import { pingSamples } from '../ui/ping';
import { buildHallAhead, hallOpen, prepareSpareHero } from './hall';
import {
  approached, heroWarming, isReadying, isWarm, markWarm, want, wanted, warming, warmingRuns, type Need,
} from './warm';
import type { Model } from '../types';

/** far outside the arena, past what the lobby's camera sees: where the fight's warm-up stands what it builds */
const AWAY = new Vec3(4000, 0, 4000);
/** of the fight's warm-up at once (its progress), the share done once its foes and heroes are built */
const BUILT = 0.3;
/**
 * Not from a cache: a program of a part of the fight's not linked this long after its commands were done (ms; a
 * return's within a frame or two, a cold one's hundreds). Compiled cold behind the live lobby, ANGLE's work on the
 * GPU's process held its frames up for seconds (a return whose fight was never compiled drew 0 to 6 frames a second
 * for 3 s): what's cold waits for what needs it, under the fight's loading bar.
 */
const COLD_LINK_MS = 150;
/**
 * The builds that warmed the fight's programs on this machine (the latest few, in local storage): the fight is
 * warmed behind the lobby only on a visit of one of them, whose programs are in the GPU's cache. A build is its code's
 * chunk, whose name carries a hash of the game's code, so a deploy that changed a shader is one of its own (kept
 * maps said nothing of it: a return after a visit that never fought compiled the fight cold behind the lobby).
 */
const WARMED_KEY = 'last-stand.fight-warmed', WARMED_KEPT = 4;
const BUILD = import.meta.url;
/** the most a step behind the lobby waits for its frame (ms): a hidden page draws none */
const FRAME_MOST_MS = 100;

const nextTask = (): Promise<void> => new Promise((r) => setTimeout(r));
/** Resolved just after the page's next frame (`FRAME_MOST_MS` at most): a step behind the lobby has a frame's time
 *  to itself, its GL work queued after that frame's. */
const nextFrame = (): Promise<void> => new Promise((resolve) => {
  let gone = false;
  const go = (): void => { if (!gone) { gone = true; resolve(); } };
  requestAnimationFrame(() => setTimeout(go));
  setTimeout(go, FRAME_MOST_MS);
});

/** The builds that warmed the fight here (`WARMED_KEY`), the latest first (none where storage is blocked). */
function warmedBuilds(): string[] {
  try {
    const builds: unknown = JSON.parse(localStorage.getItem(WARMED_KEY) ?? '[]');
    return Array.isArray(builds) ? builds.filter((b): b is string => typeof b === 'string') : [];
  } catch {
    return [];
  }
}

/** This build kept as one that warmed the fight here. */
function rememberWarmed(): void {
  try {
    const builds = [BUILD, ...warmedBuilds().filter((b) => b !== BUILD)].slice(0, WARMED_KEPT);
    localStorage.setItem(WARMED_KEY, JSON.stringify(builds));
  } catch {
    // (storage blocked: the next visit warms the fight when something needs it)
  }
}

/** `model`'s hero with all it can wear shown at once (a model hides what isn't worn, and a hidden mesh draws
 *  nothing), at `at`. */
function heroAllWorn(model: string, at?: Vec3): Model {
  return built(heroAllWornSteps(model, at));
}

/** `heroAllWorn` a piece at a time (models/steps.ts). */
function* heroAllWornSteps(model: string, at?: Vec3): Generator<void, Model, undefined> {
  const m = yield* modelSteps(model);
  m.root.traverse((o) => { o.visible = true; });
  m.root.name = `warm-up: ${model}, all worn`;   // names show up in the perf report
  if (at) m.root.position.copy(at);
  return m;
}

/** the biomes built, none of which the lobby shows (none at boot: each is built and warmed as a run first needs it,
 *  `warmBiome`) */
const otherBiomes = (): BiomeId[] => BIOME_IDS.filter((id) => G.arena.biomeBuilt(id));

/** What the lobby shows at this moment, read as a warm-up draws (`Swap.hide`'s getter): a house's room or the hall of
 *  heroes may stand in the village's place by then (a part built, then compiled and drawn frames later behind the
 *  lobby), and hidden in the village's stead, the room stayed lit beside what was drawn: as many lights again. The
 *  arena's own (`shownGroup`), never worked out again here. */
const shownNow = (): Node => G.arena.shownGroup();

/**
 * The lobby's village compiled as soon as it's built, the hero's lights in (built next, he takes them on: a program is
 * made for the scene's lights, `heroLights`), so the GPU's threads link its programs while the hero is built; the
 * lobby's warm-up waited for them after (a first visit's: 3.5 s of the 14 s of compiles it waited 2.3 s on). The
 * post chain's and the overlay's too, which the lobby's first full frame linked one after another.
 */
export async function compileTheBiome(villageFirst = true): Promise<void> {
  sceneAheadOn = villageFirst;
  const { staff, hand } = heroLights();
  G.scene.add(staff, hand);
  // (nothing of the scene is three's to compile ahead; the page let go)
  await nextTask();
  await sceneAhead();
}

/** Whether the boot hands the scene over as it's built (`sceneAhead`): not a first visit's, which opens on the
 *  hall of heroes with the village hidden behind it. Handed over there, the village was 6 s more of the GPU's
 *  process's work under the loading screen (31.4 s to 37.8 s on a CPU, `npm run stalls -- --scenario boot`), for a
 *  place the first frames don't draw; the engine's own walk hands it over behind the hall, as before. */
let sceneAheadOn = true;

/** the meshes `sceneAhead` has handed over: the boot calls it as the scene grows, and each call walks it all */
const handedAhead = new WeakSet<Node>();

/** how long `sceneAhead` hands the scene over before it lets the page go (ms) */
const AHEAD_SLICE_MS = 12;

/**
 * All the scene shows handed to the engine now, with the pipelines it will draw with, and none of them waited
 * for: they compile on the GPU's threads while the boot's next steps build. A warm-up hands over its own samples
 * alone, and the engine met the village only as the lobby's first frame was drawn, in the boot's last step: 16 of
 * that frame's pipelines were first asked for there, and a laptop's boot waited 2.6 s for them with nothing else
 * left to do (trace 1FJ3-5Z5H; `npm run lab -- pipelines`). What it has met already costs a lookup. What's hidden
 * (the houses' rooms, the hall) is left to the engine's own walk behind the lobby, as it was: the first frame
 * never handed it over, and handed over here it's boot time the lobby doesn't need. The fight's follow the
 * hero's (`fightAhead`).
 */
export async function sceneAhead(): Promise<void> {
  if (!AHEAD.prepare || !sceneAheadOn) return;
  const handed = handedAhead;
  const stack: Node[] = [G.scene];
  let from = performance.now();
  while (stack.length) {
    const object = stack.pop()!;
    if (!object.visible) continue;
    // (a mesh with all under it at once, as `prepare` walks it; one handed over by a call before is passed by)
    if (!(object as Mesh).isMesh) stack.push(...object.children);
    else if (!handed.has(object)) {
      handed.add(object);
      AHEAD.prepare([object]);
      await handOverPaced();
    }
    if (performance.now() - from < AHEAD_SLICE_MS) continue;
    await nextTask();
    from = performance.now();
  }
}

/** `objects` named `name` where they have none of their own: what uses a program, as `lab programs` lists them. */
function named<T extends Node>(name: string, objects: T[]): T[] {
  for (const o of objects) o.name ||= name;
  return objects;
}

/** What `spawn` adds to the scene, named `name` where it has no name of its own. */
function spawned(name: string, spawn: () => unknown): void {
  const before = new Set(G.scene.children);
  spawn();
  named(name, G.scene.children.filter((o) => !before.has(o)));
}

/** The samples of the skills `model`'s classes cast (each skill once), named for what uses them. */
function skillSamples(model: string): Node[] {
  const classes = Object.values(CLASSES).filter((c) => c.model === model);
  const impls = new Set(classes.flatMap((c) => c.skills.map((s) => s.impl)));
  return [...impls].flatMap((impl) => named(`skill: ${impl}`, SKILL_IMPLS[impl]?.warm?.() ?? []));
}

/** what the lobby's warm-up draws besides its hero with all he can wear: made and compiled with the hero
 *  (`compileTheLobby`) */
let lobbyExtras: Node[] = [];

/**
 * What the lobby can do made (every effect, loot and its hero's skills: another class's are warmed with its hero, as
 * a class switch or a partner's needs them, `heroParts`; the lobby's warm-up compiled every class's, 14 programs,
 * before it showed) and compiled with the hero as soon as he's built, before the lobby's page is laid out: its first
 * paint builds Skia's programs on the GPU process's main thread one after another (a first visit's 88, 1.1 s), and
 * the lobby's warm-up, compiled after it, had its links begin 0.6 s after it asked.
 */
export async function compileTheLobby(): Promise<void> {
  const at = new Vec3(), p = { x: 0, z: 0 };
  const effects: [string, () => unknown][] = [
    ['shockwave', () => shockwave(p)], ['ground flash', () => groundFlash(p)], ['scorch', () => decal(p)],
    ['frost', () => decal(p, { type: 'frost' })], ['telegraph', () => telegraph(p, 2, 1)],
    ['lightning', () => lightning(at, new Vec3(1, 1, 1))], ['ice spikes', () => iceSpikes(p, 2)],
    ['glyph', () => glyphMarker(p)], ['light pillar', () => lightPillar(p)], ['crack', () => crackDecal(p)],
    ['crystals', () => crystalBurst(p)],
  ];
  for (const [name, spawn] of effects) spawned(`effect: ${name}`, spawn);
  for (const kind of ['stone', 'wood', 'shroom', 'ember'] as const) rubble(0, 0, { count: 24, color: 0x808080, kind, radius: 0.1, height: 0.1, size: 0.2, speed: 1 });
  // (the other heroes' skills are theirs to warm, the foes' shots the fight's)
  const extra: Node[] = [
    ...named('cores', coreSamples()), ...named('drops', groundSamples()), ...named('swing trail', swingTrailSamples()),
    ...skillSamples(G.player.cls.model), ...named('ping', pingSamples()),
  ];
  lobbyExtras = extra;
  await nextTask();
  // (the outline's edge: the dummies' masks are the lobby's warm-up's, as they spawn when the lobby is entered)
  compileOutline([]);
  // (the hero, the effects and the samples handed to the engine now, none waited for: the lobby's warm-up, after
  // the page is laid out and the dummies stand, finds most of their pipelines made)
  if (sceneAheadOn) await AHEAD.handOver?.(extra);
  await sceneAhead();
  // (and the fight's begun, a return's: `fightAhead`)
  // (the other heroes' skills and the foes' shots first: quick to make, and most of the fight's pipelines)
  const shotsFirst = (): Part[] => [...theFight()].sort((a, b) => Number(b.name === 'shots') - Number(a.name === 'shots'));
  if (sceneAheadOn) fightAhead = otherHeroesSkillsAhead().then(() => buildAhead(shotsFirst(), true));
}

/**
 * A return's fight built and handed to the engine from the moment its hero is, beside the boot's steps after it
 * (the lobby's page laid out, its dummies stood, its warm-up), none of its pipelines waited for there: the fight's
 * warm-up finds them asked for, and the other heroes' skills' with them. Built as the lobby's warm-up waited and
 * handed over only by their own warm-up after it, their pipelines were first asked for once the lobby's were all
 * made, a wait after a wait: 3.3 s and then 3.2 s on a laptop (trace 1FJ3-5Z5H, #843). Null on a first visit,
 * whose loading screen has the hall of heroes to ready first (`warmLobby` builds its fight as before).
 */
let fightAhead: Promise<void> | null = null;

/** the lobby's dummies' bodies, which its warm-up outlines, and every place's seats, outlined as E would sit on
 *  them */
const dummies = (): Node[] => G.enemies.map((e) => e.obj);
const outlined = (): (Node | OutlineTarget)[] => [...dummies(), ...G.arena.allSeats().flatMap((s) => s.outline)];

/** A step of a warm-up told before it's taken: its name, and how far along the loading screen's bar it stands. */
export type WarmStep = (label: string, progress: number) => Promise<void>;

/** What the lobby shows and can do, warmed before it shows (the lobby's dummies already stand in it, its effects,
 *  loot and skills made with its hero: `compileTheLobby`); the fight's foes built meanwhile (`buildAhead`). With
 *  `hall` (a first visit, which opens on the hero selection screen), the hall of heroes' room too, drawn in the
 *  village's place; its other heroes are warmed after the reveal, a hero at a time (`warmTheRest`). Each of its
 *  long stretches is told to `step` first (the loading screen's: a name and how far along the bar). */
export async function warmLobby(hall = false, step: WarmStep = async () => undefined): Promise<void> {
  // (the hero's class with all it can wear: equipping anything in the lobby compiles nothing)
  await painted();
  const hero = heroAllWorn(G.player.cls.model);
  const extra = [...lobbyExtras, hero.root];
  lobbyExtras = [];
  const leaveOut = otherBiomes().map((id) => G.arena.groupOf(id));
  const start = performance.now();
  // (the dummies' crowd, shown from the first frame: hidden till then, its programs were made at the lobby's draws)
  for (const dummy of G.enemies) for (const slot of crowdSlots(dummy.model)) slot.visible = true;
  // (the hero, the dummies and what else the scene has gained since the village was handed over)
  await sceneAhead();
  const warming = warmUp(G.renderer, G.scene, G.camera, sceneTarget(), {
    // (the hero's masks too: the hero selection screen outlines the hero under the mouse)
    objects: extra, leaveOut, before: mapsArrived, also: () => compileOutline([...outlined(), hero.root]),
  });
  // (its compile is made as it's called, the scene walked before the foes are built, then the hall's heroes)
  const ahead = (fightAhead ?? buildAhead(theFight())).then(() => (hall ? buildHeroesAhead() : undefined));
  const took = await warming;
  performance.measure('warm the lobby', { start, duration: performance.now() - start, detail: took });
  hero.dispose();
  // (a first visit opens on the hall of heroes: its room warmed with the lobby, its other heroes after the reveal, a
  // hero at a time, each shown as he's warm: warmed with the lobby, the two held a low-end laptop's loading screen)
  if (hall) {
    await step('Raising the hall of heroes', 0.64);
    await warmBuilt([hallPart().build()]);
    hallWarm = true;
  }
  // (the outline a held skill draws round a foe: the dummies' meshes drawn into its mask)
  warmOutline(outlined());
  clearEffects(); clearLights(); particles.clear();
  await step('Mustering the foes', 0.67);
  await ahead;
}

/** A part of the fight, built for its warm-up (one task: before the lobby shows, `buildAhead`), kept built till
 *  it's warmed (`warmPart`). */
interface Part {
  name: string;
  build(): Built;
  built?: Built;
  /** what of its build is made in a task of its own before it (a hero's head: `makeHeadAhead`) */
  ahead?: () => void;
  /** What its build would otherwise do whole, done first behind the lobby in slices (`behindSlice`, `warmPart`): a
   *  hero, his head among his pieces, so his `ahead` is left out there (made whole, a head was one task of up to
   *  150 ms behind a return's lobby, `npm run lab -- lobbystart`). */
  before?: (step: () => Promise<void>) => Promise<void>;
  /** Work that must finish before a hero's progress bar permits selecting him. */
  ready?: (step: () => Promise<void>) => Promise<void>;
}
/** A part built: what's compiled, what's added to the scene for the draw, what's drawn alone, what's shown in place
 *  of the lobby's biome for the draw, what's outlined, what's brought in just before the draw (`show`) and taken
 *  out again (`hide`), and its pieces let go (`done`). */
interface Built {
  compile: Node[];
  objects: Node[];
  drawn: Node[];
  swap?: Swap;
  outlined: Node[];
  show?(): void;
  hide?(): void;
  done(): void;
}

/**
 * The fight's parts: each foe (a plain one and a hero one of its kind, built away from the arena, where the lobby's
 * camera never looks, never let act, and kept out of the scene and their crowd till drawn: a crowd draws its kind
 * whatever the camera sees, and the lobby's frames linked its programs as they drew it, each waiting for its link),
 * the foes' shots, each other biome. The training dummy is the lobby's own.
 */
function fightParts(): Part[] {
  // (a boss's are warmed at its wave, its code loaded then: game/bossReady.ts)
  const ids = (Object.keys(ENEMIES) as EnemyId[]).filter((id) => !ENEMIES[id].dummy && !isLazyFoe(id));
  const foes = ids.map(foePart);
  const shots: Part = {
    name: 'shots',
    build() {
      const samples = [...named('spore orb', [sporeOrbSample()]), ...named('rift bolts', riftBoltSamples()),
        ...named('vine', vineSamples())];
      return { compile: samples, objects: samples, drawn: [], outlined: [], done: () => undefined };
    },
  };
  return [...foes, shots, ...otherBiomes().map(biomePart)];
}

/** A biome's part: its place shown in the lobby's stead for the draw. */
function biomePart(id: BiomeId): Part {
  return {
    name: id,
    build() {
      const swap: Swap = { show: G.arena.groupOf(id), get hide() { return shownNow(); }, alone: lampsLetGo };
      return { compile: [swap.show], objects: [], drawn: [], swap, outlined: [], done: () => undefined };
    },
  };
}

/** the biomes built and warmed as a run first needed them (`warmBiome`) */
const biomesWarmed = new Set<BiomeId>();
/** Whether biome `id`'s programs are warm: once `warmBiome` has warmed them. */
export const biomeWarm = (id: BiomeId): boolean => biomesWarmed.has(id);

/**
 * Biome `id`, built as a run first needs it (world/arena.ts `buildBiome`), warmed in its turn after the warm-ups
 * before it, as the fight's are under its bar, `progress` told how far along (0 to 1), its seats' outlines with it.
 */
export async function warmBiome(id: BiomeId, progress: (share: number) => void): Promise<void> {
  if (biomesWarmed.has(id)) return;
  await inTurn(() => warmInTasks('fight', [biomePart(id)], progress, PARTS_AT_ONCE));
  compileOutline(G.arena.seatsOf(id).flatMap((seat) => seat.outline));
  biomesWarmed.add(id);
}

/** A foe kind's part: a plain one and a hero one of its kind, built away from the arena and kept out of the scene. */
function foePart(id: EnemyId): Part {
  return {
    name: id,
    build() {
      const pair = [new Enemy(id, { pos: AWAY }), new Enemy(id, { pos: AWAY, hero: true })];
      const members = pair.map((e) => {
        if (e.pooled) e.ensureRig('unbounded');
        G.scene.remove(e.obj);
        const m = e.crowdMember;
        leaveCrowd(m);
        return m;
      });
      const roots = pair.map((e) => e.obj);
      const slots = crowdSlots(pair[0].model);
      const swarm = swarmWarmMeshes(id);
      const show = (): void => { for (const m of members) joinCrowd(m); };
      const hide = (): void => { for (const m of members) leaveCrowd(m); };
      const done = (): void => {
        for (const e of pair) e.dispose();
        // Pooled rigs stay warm in RigPool for live waves; restore their crowd membership after warmup.
        for (let i = 0; i < pair.length; i++) if (pair[i].pooled) joinCrowd(members[i]);
      };
      return {
        compile: [...roots, ...slots, ...swarm],
        objects: roots,
        drawn: [...slots, ...swarm],
        outlined: roots,
        show,
        hide,
        done,
      };
    },
  };
}

/** the foes warmed at their wave (`warmFoes`) */
const foesWarmed = new Set<EnemyId>();
/** Whether `id`'s programs are warm: a plain foe's with the fight's need, a boss's once `warmFoes` has warmed it. */
export const foeWarm = (id: EnemyId): boolean => (isLazyFoe(id) ? foesWarmed.has(id) : isWarm('fight'));

/**
 * The foes of `ids` not warm yet loaded (a boss's code, entities/bosses.ts) and warmed, in their turn after the
 * warm-ups before them, a lot at a time as the fight's are under its bar, `progress` told how far along (0 to 1).
 */
export async function warmFoes(ids: EnemyId[], progress: (share: number) => void): Promise<void> {
  // (a foe already being warmed is waited for, not warmed again)
  const under = ids.filter((id) => foesWarming.has(id)).map((id) => foesWarming.get(id)!);
  const cold = ids.filter((id) => !foeWarm(id) && !foesWarming.has(id));
  const warm = cold.length ? warmCold(cold, progress) : Promise.resolve();
  for (const id of cold) foesWarming.set(id, warm);
  await Promise.all([warm, ...under]);
}

/** the foes being warmed at their wave, each its warm-up's promise */
const foesWarming = new Map<EnemyId, Promise<void>>();

async function warmCold(cold: EnemyId[], progress: (share: number) => void): Promise<void> {
  try {
    await Promise.all(cold.map(loadFoe));
    progress(0.1);
    await inTurn(() => warmInTasks('fight', cold.map(foePart), (s) => progress(0.1 + 0.9 * s), PARTS_AT_ONCE));
    for (const id of cold) foesWarmed.add(id);
  } finally {
    for (const id of cold) foesWarming.delete(id);
  }
}

/** the fight's parts, made once: built ahead before the lobby shows, warmed after */
let fight: Part[] | undefined;
const theFight = (): Part[] => (fight ??= fightParts());

/**
 * `parts` built, a task each, while the lobby's warm-up waits for its maps and its programs' links (before the lobby
 * shows): a foe kind's first build is one task of 30 to 90 ms (its geometry sculpted, its crowd's merged:
 * models/shapes.ts, crowd.ts), and built behind the live lobby each held its frames up as long.
 */
async function buildAhead(parts: Part[], handOver = false): Promise<void> {
  for (const part of parts) {
    await nextTask();
    const built = part.built ??= part.build();
    if (!handOver) continue;
    // (handed to the engine in a task of its own, as its warm-up would hand it: `warmUp` in core/shaders.ts)
    await nextTask();
    await AHEAD.handOver?.([...built.drawn, ...built.objects, ...(built.swap ? [built.swap.show] : [])]);
  }
}

/** the models of the classes other than the lobby's hero's */
/** the other classes' heroes with all they can wear, built before the lobby shows (`buildHeroesAhead`), each taken
 *  by his part's build */
const heroesAhead = new Map<string, Model>();

/**
 * The other heroes built as the lobby's warm-up waits on the GPU, a task each, for their warm-up behind the lobby
 * (or under a loading bar): built there, each hero's build was a task of 75 to 135 ms that held the village's frame
 * up, on a first visit and a return alike (`npm run stalls -- --scenario boot --js`, the lobby's frames held up:
 * `warmInTasks`, `heroAllWorn`). Their skills' samples are made with the part, as the lobby's warm-up clears the
 * effects it ends with.
 */
async function buildHeroesAhead(): Promise<void> {
  for (const model of otherHeroModels()) {
    await nextTask();
    if (!heroesAhead.has(model)) heroesAhead.set(model, heroAllWorn(model, AWAY));
  }
}

/**
 * The other heroes queued to be built behind the lobby a piece a frame (game/behind.ts), for their warm-up behind it
 * where they come from the GPU's cache (a return's), once: built by their part there, each was a task of 80 to 130 ms
 * that held the lobby's frame up. A first visit's are built before the lobby shows (`buildHeroesAhead`).
 */
export function queueHeroesBehind(): void {
  if (heroesQueued || isWarm('heroes')) return;
  heroesQueued = true;
  for (const model of otherHeroModels()) {
    if (heroesAhead.has(model)) continue;
    buildLater(`worn ${model}`, heroAllWornSteps(model, AWAY), (hero) => heroesAhead.set(model, hero));
  }
}
let heroesQueued = false;

const otherHeroModels = (): string[] =>
  [...new Set(Object.values(CLASSES).map((c) => c.model))].filter((m) => m !== G.player.cls.model);

/** The heroes' parts: the hall of heroes' room they're chosen in (`hallPart`), and each other class's hero
 *  (`heroModelParts`). */
const heroParts = (): Part[] => [...(hallWarm ? [] : [hallPart()]), ...heroModelParts()];
/** whether the hall of heroes' room was warmed with the lobby (a first visit's) */
let hallWarm = false;

/** The hall of heroes' room, shown in the village's place (world/heroHall.ts). */
function hallPart(): Part {
  return {
    name: 'hall',
    build() {
      const swap: Swap = { show: G.arena.hallGroup, get hide() { return shownNow(); }, alone: lampsLetGo };
      return { compile: [swap.show], objects: [], drawn: [], swap, outlined: [], done: () => undefined };
    },
  };
}

/** The village's houses' rooms, each drawn in the village's place with every part of it shown (world/rooms.ts). */
function roomParts(): Part[] {
  return Object.values(G.arena.rooms).map((room): Part => ({
    name: `room ${room.id}`,
    build() {
      room.showAll();
      const swap: Swap = { show: room.group, get hide() { return shownNow(); }, alone: lampsLetGo };
      return { compile: [swap.show], objects: [], drawn: [], swap, outlined: [], done: () => undefined };
    },
  }));
}

/** A warm-up that draws a place in the shown one's stead, named, its swap as its part builds it. */
export interface PlaceSwap {
  name: string;
  swap(): Swap | undefined;
}
/** Every warm-up part that draws a place in the shown one's stead, as the warm-ups build them: each biome built, the
 *  hall of heroes' room, each house's room (the lab's `roomwarm` draws each with the hero in a room). */
export function placeSwaps(): PlaceSwap[] {
  const parts = [...BIOME_IDS.filter((id) => G.arena.biomeBuilt(id)).map(biomePart), hallPart(), ...roomParts()];
  return parts.map((part) => ({ name: part.name, swap: () => part.build().swap }));
}

/**
 * `model`'s hero with all he can wear built ahead of his part, `behindSlice` of it before each `step`: his queued
 * build finished so (`queueHeroesBehind`), or, where none was queued (a return's lobby queues nothing while its
 * warm-ups run behind it, `isWarming` in main.ts), built afresh so. Built by his part's `build`, each hero was one
 * task of 100 to 350 ms behind a return's lobby (`npm run lab -- lobbystart`).
 */
async function heroBuiltInSlices(model: string, step: () => Promise<void>): Promise<void> {
  if (heroesAhead.has(model)) return;
  if (await finishInSlices(`worn ${model}`, step, behindSlice)) return;
  await preloadHeads(heroDetail());
  heroesAhead.set(model, await builtInSlices(heroAllWornSteps(model, AWAY), step, behindSlice));
}

/** whether `otherHeroesSkillsAhead` has run: once a boot */
let skillsAhead = false;

/**
 * The other heroes' skills' own shaders handed to the Rust engine under the loading screen (nothing where it isn't
 * drawing): each is a shader module of the whole lit shader, made on the GPU process's main thread, and the five of
 * them (a slash's arc, a bellow's face, the aim's line and dot, the glint's motes) came together behind the lobby a
 * few seconds after it showed, the frames at 77 to 80 a second for one as the hero set off (`npm run stalls --
 * --scenario walks`: a task of 309 ms there, 1.4 s of compiles; from play, "when I start moving on desktop, it drops
 * to 70, then recovers back to 144"). The heroes themselves still warm behind the lobby.
 */
export async function otherHeroesSkillsAhead(): Promise<void> {
  if (!AHEAD.prepare || skillsAhead) return;
  skillsAhead = true;
  for (const model of otherHeroModels()) {
    await painted();
    AHEAD.prepare(skillSamples(model));
  }
}

/** Each other class's hero, with all he can wear, away from the arena, and his skills' samples. */
function heroModelParts(): Part[] {
  return otherHeroModels().map((model): Part => ({
    name: model,
    before: (step) => heroBuiltInSlices(model, step),
    ready: async (step) => {
      for (const cls of Object.values(CLASSES)) if (cls.model === model) await prepareSpareHero(cls.id, step, behindSlice);
    },
    build() {
      // (one building behind the lobby finished now: he's wanted)
      finishNow(`worn ${model}`);
      const hero = heroesAhead.get(model) ?? heroAllWorn(model, AWAY);
      heroesAhead.delete(model);
      const parts = [hero.root, ...skillSamples(model)];
      // (outlined too: the hero selection screen outlines the hero under the mouse)
      return { compile: parts, objects: parts, drawn: [], outlined: [hero.root], done: () => hero.dispose() };
    },
    ahead: heroesAhead.has(model) ? undefined : () => makeHeadAhead(model),
  }));
}

/** the warm-ups after the lobby shows, one after another: each sets the render target, and the needs' run apart */
let turn: Promise<unknown> = Promise.resolve();
/** `fn` in its turn, the ledger's programs made in it the boot's (`behindTheLobby`), the frames of its time left out
 *  of Auto quality's (`warmingRuns`). */
function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  const run = turn.then(async () => {
    behindTheLobby(true);
    warmingRuns(true);
    try {
      return await fn();
    } finally {
      warmingRuns(false);
      behindTheLobby(false);
    }
  });
  turn = run.catch(() => undefined);
  return run;
}

/** How `warmBuilt` goes: behind the lobby a step a frame (`step`), else at once, told how far along (`progress`);
 *  `patient`, stepped but never given up on as cold (a first visit's hall, whose programs no cache holds). */
interface Warming { step?: () => Promise<void>; progress?: (share: number) => void; patient?: boolean; linkingMost?: number;
  poll?: () => Promise<void> }

/**
 * `built` warmed: compiled as the scene lights it, its programs' links waited for, drawn alone, outlined, let go.
 * Behind the lobby (`step`), a step a frame, and given up on, nothing drawn or let go, where a program is cold
 * (`COLD_LINK_MS`).
 */
async function warmBuilt(built: Built[], { step, progress, patient, linkingMost, poll }: Warming = {}): Promise<WarmedUp> {
  const swaps = built.filter((b) => b.swap);
  const took = await warmUp(G.renderer, G.scene, G.camera, sceneTarget(), {
    compile: built.flatMap((b) => b.compile),
    objects: built.flatMap((b) => b.objects),
    drawn: built.flatMap((b) => b.drawn),
    swap: swaps[0]?.swap,
    show: () => { for (const b of built) b.show?.(); },
    hide: () => { for (const b of built) b.hide?.(); },
    before: mapsArrived,
    also: () => compileOutline(built.flatMap((b) => b.outlined), { edge: !step }),
    progress,
    step,
    giveUpMs: step && !patient ? COLD_LINK_MS : undefined,
    linkingMost,
    poll,
  });
  if (took.cold) return took;
  // (the other biomes each drawn in place of the lobby's, for their shadows' programs: compiled with the first)
  // (its links waited for a frame apart too: given none, the wait asked every step, and under the fight's bar spun
  // through each slice; under the lab's still clock it spun for good, `lab compiles --cold`, #716)
  for (const b of swaps.slice(1)) {
    await warmUp(G.renderer, G.scene, G.camera, sceneTarget(), { compile: [], drawn: [], swap: b.swap, step, poll });
  }
  await step?.();
  // (the outline a held skill draws round a foe: every foe's meshes drawn into its mask; its edge's program is the
  // lobby's, and behind it, a pass over the whole canvas. Waited for: its pipelines are made beside the frames, of
  // the parts let go below)
  await warmOutline(built.flatMap((b) => b.outlined), { edge: !step, pause: step });
  for (const b of built) b.done();
  return took;
}

/** What of `part`'s build is made ahead (`Part.ahead`), after `next`, where it isn't built yet: a task (or frame) of
 *  its own, its build left the rest. */
async function aheadOf(part: Part, next: () => Promise<void>): Promise<void> {
  if (part.built || !part.ahead) return;
  await preloadHeads(heroDetail());
  await next();
  part.ahead();
  part.ahead = undefined;
}

/** `parts` built (where they weren't ahead) and warmed at once, `progress` told how far along: timed as `warm the
 *  <need> at once`. A part built a frame while nothing waits for them (WebGPU's fight, warmed as the loading screen
 *  leaves): built in tasks one after another, a foe's 50 to 110 ms each, they held the lobby's frames up. */
async function warmAtOnce(need: Need, parts: Part[], progress: (share: number) => void): Promise<void> {
  const start = performance.now();
  const built: Built[] = [];
  for (const [i, part] of parts.entries()) {
    const next = (): Promise<void> => (isReadying() ? nextTask() : nextFrame());
    await aheadOf(part, next);
    if (!part.built) await next();
    built.push(part.built ?? part.build());
    part.built = undefined;
    progress(BUILT * (i + 1) / parts.length);
  }
  const took = await warmBuilt(built, { progress: (s) => progress(BUILT + (1 - BUILT) * s) });
  for (const part of parts) await part.ready?.(nextFrame);
  performance.measure(`warm the ${need} at once`, { start, duration: performance.now() - start, detail: took });
}

/**
 * How long a hero's build goes on in a frame before it lets the page go (ms, `builtInSlices`): under a loading bar or
 * with the hall of heroes open (a first visit's, its heroes' tabs each with a bar of its own, the choice waiting for
 * them) `BAR_SLICE_MS`, behind the live lobby the lobby's own budget (`BEHIND.ms`). At 12 ms behind the lobby, a return's
 * heroes' warm-up (their spares, the hall's heroes) held the village at 37 to 70 frames a second for its first 10 s on
 * a 143 Hz screen, where the queue behind it keeps to 2 ms a frame (from play, "should start above 100 FPS"; trace
 * Z7FP-MNKT, `npm run stalls -- --scenario boot --warm-behind --js`).
 */
const behindSlice = (): number => (isReadying() || hallOpen() ? BAR_SLICE_MS : BEHIND.ms);

/** when `inSlices` last let the page go */
let sliceFrom = 0;
/** how long a task under a loading bar goes on before the page is let go to its next frame (ms) */
const BAR_SLICE_MS = 12;

/**
 * Under a loading bar: the page let go to its next frame once `BAR_SLICE_MS` have passed since it last was. Let go at
 * every step, its uniforms read a program a task and its uploads 2 ms a task, a return's fight held its bar up 1.4 to
 * 1.6 s where in one task it took 0.3 to 0.6 (`npm run stalls -- --scenario boot`, when the loading bar came down);
 * let go to the next task (a timeout), Chrome ran the slices back to back ahead of the bar's frames, 257 ms of them in
 * a 357 ms frame (trace GRBF-8PBJ). A slice is a step, never a wait: a wait for links asks a frame apart (`nextFrame`
 * as `WarmUp.poll`), as asked every step it spun through each slice, `isReady` and the clock, 89 of a 139 ms frame.
 */
async function inSlices(): Promise<void> {
  if (performance.now() - sliceFrom < BAR_SLICE_MS) return;
  await nextFrame();
  sliceFrom = performance.now();
}

/** How many of a warm-up's programs may be compiled and not linked yet under a loading bar or behind the hall
 *  (`WarmUp.linkingMost`); `?linking=N` for a visit, 0 for every one at once. A first visit's bar on the owner's PC:
 *  7.7 s and 3 frames held 50 ms or more at 12, 8.0 s and 7 with them all at once (`npm run stalls -- --scenario boot
 *  --url "this,this?linking=0"`). */
const LINKING_MOST = Number(new URLSearchParams(location.search).get('linking') ?? 12) || undefined;

/** The next frame, or under a loading bar a slice's end (nothing of it is seen: `inSlices`). */
const stepBehind = (): Promise<void> => (isReadying() ? inSlices() : nextFrame());

/** how many parts `warmInTasks` gives the GPU at a time */
const PARTS_AT_ONCE = 4;

/**
 * `parts` warmed as something waits for them, `PARTS_AT_ONCE` at a time, each lot's programs linked before the next
 * lot's are compiled (the link wait letting the page go between programs, `core/shaders.ts` `linked`), `progress` told
 * how far along: timed as `warm the <need> at once`. All compiled in one go, a GPU with little to spare (a laptop's
 * integrated one) had them all to link at once, the page's own frames waiting behind them, and where the browser
 * links a program only as it's first read (no KHR_parallel_shader_compile) every one was linked in one task: from
 * play, a low-end laptop joining a room froze its tab, "Chrome offers to kill the tab, I wait, and it offers second
 * time" (`npm run stalls -- --scenario boot --variants base,noParallelCompile`). A part at a time, each a step a
 * task, the cold Start's bar took 17.4 s where at once it took 4.4.
 */
async function warmInTasks(
  need: Need,
  parts: Part[],
  progress: (share: number) => void,
  size: number,
  stopIf?: () => boolean,
): Promise<number> {
  const start = performance.now();
  // (with `stopIf`, given up at the step it says so: a lot's builds kept for the warm-up after, its parts not warm)
  const step = async (): Promise<void> => {
    await stepBehind();
    if (stopIf?.()) throw GIVEN_UP;
  };
  for (let from = 0; from < parts.length; from += size) {
    const lot = parts.slice(from, from + size);
    const built: Built[] = [];
    try {
      for (const part of lot) {
        // (a frame between each build, a task of up to 200 ms: back to back, a return's Change hero held its bar 618 ms)
        await aheadOf(part, nextFrame);
        if (!part.built) await nextFrame();
        built.push(part.built ?? part.build());
        part.built = undefined;
      }
      const share = (s: number): void => {
        progress((from + s * lot.length) / parts.length);
        if (need === 'heroes') for (const part of lot) heroWarming(part.name, s * 0.99);
      };
      // (a step a frame where no loading bar covers the page, a first visit's hall of heroes, and a step a task under
      // one: a lot's compile in one task was 30 to 64 ms, a hero chosen in it held the hall's frame up 104 ms, and
      // under the fight's bar each held its frame up as long, a frozen bar)
      await warmBuilt(built, { progress: share, step, patient: true, linkingMost: LINKING_MOST, poll: nextFrame });
      for (const part of lot) await part.ready?.(step);
    } catch (error) {
      if (error !== GIVEN_UP) throw error;
      built.forEach((made, i) => { lot[i].built = made; });
      return from;
    }
    if (need === 'heroes') for (const part of lot) heroWarming(part.name, 1);
  }
  performance.measure(`warm the ${need} at once`, { start, duration: performance.now() - start });
  return parts.length;
}

/**
 * Warming behind the lobby: the longest a frame of the lobby may be held while it runs (`heldMost`, ms), and the needs
 * given up there (`givenUp`). Held longer, the part under way stops at its next step and every warm-up not yet warm
 * waits for what needs it, under its loading bar, as a first visit's does: a device whose lobby one warm-up holds is
 * held by the next. A phone's return held its lobby 170 to 970 ms a part, its programs from the cache all the same
 * (each linked in time: the part's own JS and the GPU's process took it), from play on an S25 Edge "still lagging
 * hard" (15 s at 21 frames a second, its worst 5). Given up a need at a time, and only between parts, an S25 Edge's
 * village held frames of 333, 567 and 350 ms over its first 5 s (trace 5NBG-PJD9, "stutters at the start in
 * village"): the fight's part went on to its end, and the heroes' warm-up began afresh after it. `npm run lab --
 * lobbystart --held` sets `heldMost` to 0.
 */
export const WARM_BEHIND = { heldMost: 120, givenUp: new Set<Need>() };

/** the warm-ups behind the lobby */
const BEHIND_NEEDS: Need[] = ['fight', 'heroes', 'rooms'];

/** what a step of a warm-up behind the lobby throws once a frame was held past `WARM_BEHIND.heldMost` */
const GIVEN_UP = new Error('warmed behind the lobby no longer: a frame was held');

/** The longest gap between the page's frames from now until it's stopped (ms), a hidden page's time left out. */
function framesHeld(): { worst: () => number; stop: () => void } {
  let last = 0;
  let worst = 0;
  let on = true;
  const shownAgain = (): void => { last = 0; };
  document.addEventListener('visibilitychange', shownAgain);
  const tick = (now: number): void => {
    if (!on) return;
    if (last && document.visibilityState === 'visible') worst = Math.max(worst, now - last);
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const stop = (): void => {
    on = false;
    document.removeEventListener('visibilitychange', shownAgain);
  };
  return { worst: () => worst, stop };
}

/** A slice of a warm-up's work behind the lobby: its need, the part it was on, its time (ms, by `perfClock`). */
export interface WorkSlice { need: Need; part: string; ms: number }

/**
 * The warm-ups' work behind the lobby, a slice at a time: each from one of its steps' waits ending to its next
 * (`timedSteps`), kept while a harness asks (`on`) and emptied by it (`npm run lab -- lobbystart`). A slice holds
 * whatever ran then, an await of a worker's reply too, so it names what ran more than it times it: the harness times
 * the page's work between frames itself, waiting for every step `waiting` to have `resumed` and run its slice.
 */
export const behindWork = { on: false, slices: [] as WorkSlice[], waiting: 0, resumed: 0 };

/** `need`'s steps timed into `behindWork`: `wrap` a wait, and `part` names what's being warmed. */
function timedSteps(need: Need): { part: string; wrap: (wait: () => Promise<void>) => () => Promise<void> } {
  let resumed = -1;
  const steps = {
    part: '',
    wrap: (wait: () => Promise<void>) => async (): Promise<void> => {
      if (behindWork.on && resumed >= 0) behindWork.slices.push({ need, part: steps.part, ms: perfClock.now() - resumed });
      resumed = -1;
      behindWork.waiting++;
      try {
        await wait();
      } finally {
        behindWork.waiting--;
        behindWork.resumed++;
      }
      resumed = perfClock.now();
    },
  };
  return steps;
}

/**
 * `need`'s `parts` warmed at once when something needs them (game/warm.ts `wanted`), never behind the lobby: the
 * engine's pipelines come from no cache a return could count on. `behind` is waited for first, and a frame of the
 * lobby held past `WARM_BEHIND.heldMost` meanwhile (or another need given up) gives up every warm-up not yet warm.
 * Then what waited for them goes ahead.
 */
async function warmNeed(need: Need, parts: Part[], behind: () => Promise<void>): Promise<void> {
  if (isWarm(need)) return;
  let hurried = false;
  void wanted(need).then(() => { hurried = true; });
  const timed = timedSteps(need);
  const held = framesHeld();
  const heldLong = (): boolean => held.worst() > WARM_BEHIND.heldMost || WARM_BEHIND.givenUp.size > 0;
  await behind();
  held.stop();
  // (and every warm-up not warm yet with it: each waits for what needs it)
  if (parts.length && !hurried && heldLong()) {
    for (const any of BEHIND_NEEDS) if (!isWarm(any)) WARM_BEHIND.givenUp.add(any);
  }
  if (parts.length) {
    await wanted(need);
    await inTurn(async () => { await warmAtOnce(need, parts, (s) => warming(need, s)); });
  }
  // (the hall's heroes built while the bar is still up, a task each: built as it opened, the three held its first
  // frame 290 to 400 ms, trace FD2V-NB48)
  timed.part = 'hall heroes';
  if (need === 'heroes') await buildHallAhead(timed.wrap(nextFrame), behindSlice);
  warming(need, 1);
  markWarm(need);
}

/**
 * The programs the lobby doesn't use warmed (game/warm.ts): the fight's all compiled at once, every visit (under the
 * loading screen, which waits for them up to `FIGHT_UNDER_LOADING` in main.ts: compiled as it left, the lobby held 66
 * to 108 frames a second for 8 s): three's async compile makes its pipelines on the GPU's threads and builds its
 * nodes a slice a frame, so the lobby never waits for one, and Chrome's cache never served them on a return (the bar
 * was 2.4 s on every visit). A part at a time compiled a few at once, and was slower still. The other heroes' once
 * something asks for them. Their programs are the boot's (`inTurn`): from the lobby on, one compiled but by a
 * warm-up is counted as compiled late (main.ts `markLoaded`).
 */
export function warmTheRest(left: Promise<void>): { fight: Promise<void>; all: Promise<void> } {
  const behind = async (): Promise<void> => {
    await Promise.race([left, wanted('fight')]);
  };
  const fightWarm = warmNeed('fight', theFight(), behind).then(() => {
    rememberWarmed();
    performance.mark('fight warm');
  });
  // (begun under the loading screen, in its long slices: main.ts waits for it there, as long as `FIGHT_UNDER_LOADING`)
  want('fight');
  // (the heroes' behind the fight's: they stand in the hall of heroes, which the hero walks to after)
  const heroesBehind = async (): Promise<void> => {
    await behind();
    await Promise.race([fightWarm, approached('heroes')]);
  };
  const heroes = warmNeed('heroes', heroParts(), heroesBehind);
  // (a house's room has nothing to warm: no program of three's is compiled for it, and the engine is handed it
  // ahead, src/engine `prepareAhead`. Warmed in its turn behind the fight's and the heroes' builds, a house
  // walked to straight from the hall waited 15 s under its bar, from play "this still took 15sec or so")
  const rooms = Promise.resolve(markWarm('rooms'));
  return { fight: fightWarm, all: Promise.all([fightWarm, heroes, rooms]).then(() => {}) };
}
