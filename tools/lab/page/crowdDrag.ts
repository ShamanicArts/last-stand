// `lab drag`: a hero moving through foes, and the foes keeping their own room (src/entities/crowdDrag.ts,
// `CROWD_DRAG`, `STRIKE_MOVING` and `FOE_SPACE` in src/data/balance.ts). Each scenario sets the run up afresh:
// - open: the hero walking, and spinning (Steel Tempest held), on open ground: his speed as it always was;
// - walk, spin: the same through a block of husks: how far he got, how slow the crowd made him, the blows he took;
// - bulk: pressed into one husk, then one brute: the brute slows him more;
// - energy: Steel Tempest held from a deep bar: how long it spins (the owner's 15 s at the most);
// - knock: the spin's knockback on a husk and on a brute beside him (the warrior's knock the small foes alone);
// - follow: a slowed hero walking off from a thornling: its swing walks after him and lands;
// - blob: a ring of husks closing on a hero who stands, and husks round a boss: how far any two bodies overlap;
// - around: a voidling behind a brute in the hero's line: how soon it comes round to him;
// - bodies: every foe's drawn body against the room it keeps (its radius);
// - stray: a foe's bolt and slam meeting other foes, at the room's whole share of foes' fire and off (strayFire.ts);
// - cost: what the foes' moving and pushing apart cost a frame with 60 of them about.
// `--canary` plants a fault for each check (the drag off, two bodies on top of each other, a radius off its body,
// foes' fire left on where the room says off, the slammers' sparing of their kind taken).
import { Mesh, Vec3 } from './sceneApi.ts';
import type { Lab, Report } from './lab';
import type { Enemy } from '../../../src/entities/enemy';
import type { EnemyId } from '../../../src/data/enemies';
import type { HeldStyle } from '../../../src/types';
import { G } from '../../../src/state';
import { ENEMIES } from '../../../src/data/enemies';
import * as balance from '../../../src/data/balance';
import { separateEnemies } from '../../../src/world/collision';
import { Enemy as EnemyClass } from '../../../src/entities/enemy';
import { placeVertices } from './geometry';
import { timeCalls } from './timing';
import { coveredArea, roundOf, type FlatTriangles } from './silhouette';
import { strayFire } from './strayFire';

const [loadSwarm] = Object.values(import.meta.glob<typeof import('../../../src/entities/swarmWasm')>(
  '/src/entities/swarmWasm.ts',
));

/** The scenarios, in the order they run. */
export const DRAG_SCENARIOS = ['open', 'walk', 'spin', 'bulk', 'energy', 'knock', 'follow', 'blob', 'around',
  'bodies', 'stray', 'cost', 'wasm'] as const;
export type DragScenario = (typeof DRAG_SCENARIOS)[number];

export interface DragOptions {
  scenarios: DragScenario[];
  /** plant a fault for each check, which it must catch */
  canary: boolean;
}

/** what one scenario found: its lines, and its problems */
interface Found { lines: string[]; problems: string[] }

/** where every run starts, and which way `d` takes him (+x, the camera's yaw 0) */
const START: [number, number] = [-14, 12];
const FRAMES_A_SECOND = 60;
/** frames held through the crowd */
const THROUGH = 150;
/** the block of husks in his way: its columns along his way, its rows across it, from how far ahead, how far apart */
const BLOCK = { columns: 6, rows: 4, ahead: 2.6, apart: 1.15 } as const;
/** the wave the crowd's foes are as strong as (a long run's, where the owner saw it) */
const CROWD_WAVE = 20;
/** a body may overlap another by this share of the room the two keep at the most */
const OVERLAP_MOST = 0.08;
/** a foe's room against its drawn body: no smaller than `least`, no larger than `most` times it */
const ROOM = { least: 0.85, most: 1.2 } as const;
/** the foes' pushing apart, a frame with 60 about (ms, the browser's clock) at the most (their moving, which holds
 *  their poses too, is read against main's with `--ab`) */
const PUSH_MOST = 0.5;

type Drag = { least: number; per: number };

/** the game's drag tuning, where the tree has it (main has none) */
const dragTuning = (): Drag | undefined => (balance as unknown as { CROWD_DRAG?: Drag }).CROWD_DRAG;

/** the hero's drag as his game has it (1 where the tree has none) */
const dragOf = (lab: Lab): number => (lab.player as unknown as { drag?: number }).drag ?? 1;

/** What the hero holds: the warrior's sword and board (Steel Tempest is his), any other class as booted. */
const gearOf = (lab: Lab): HeldStyle | undefined => (lab.player.cls.id === 'warrior' ? 'shield' : undefined);

/** The run set up afresh for a scenario, the hero at `START` facing +x, his energy full and paid for. */
async function setUp(lab: Lab): Promise<void> {
  await lab.setup({ at: START, facing: Math.PI / 2, yaw: 0, gear: gearOf(lab), fresh: false });
  const hero = lab.player;
  hero.sandbox = false;
  hero.energy = hero.stats.maxEnergy;
}

/** Every blow that reaches the hero counted, until `stop`. */
function countBlows(lab: Lab): { count: () => number; stop: () => void } {
  const hero = lab.player;
  const taken = hero.takeDamage;
  let blows = 0;
  hero.takeDamage = (...args) => {
    blows++;
    return taken.apply(hero, args);
  };
  return {
    count: () => blows,
    stop: () => {
      delete (hero as { takeDamage?: unknown }).takeDamage;
    },
  };
}

/** Frames until every foe of `foes` has risen. */
async function untilRisen(lab: Lab, foes: Enemy[]): Promise<void> {
  await lab.until(() => foes.every((foe) => !foe.spawning), 240, 'the foes never rose');
}

/** A foe of `kind` at (`x`, `z`), as strong as wave `wave`; `lasting`: it can't be killed. */
function foeAt(lab: Lab, kind: EnemyId, x: number, z: number, wave = 1, lasting = false): Enemy {
  const foe = lab.spawnFoe(kind, new Vec3(x, 0, z), { wave });
  if (lasting) {
    (foe as { maxLife: number }).maxLife = 1e9;
    foe.life = 1e9;
  }
  return foe;
}

/** The block of husks ahead of the hero (`BLOCK`), risen. */
async function blockAhead(lab: Lab): Promise<Enemy[]> {
  const foes: Enemy[] = [];
  const across = (BLOCK.rows - 1) * BLOCK.apart / 2;
  for (let column = 0; column < BLOCK.columns; column++) {
    for (let row = 0; row < BLOCK.rows; row++) {
      const x = START[0] + BLOCK.ahead + column * BLOCK.apart;
      const z = START[1] - across + row * BLOCK.apart;
      foes.push(foeAt(lab, 'husk', x, z, CROWD_WAVE));
    }
  }
  await untilRisen(lab, foes);
  return foes;
}

/** What a run of `frames` with `keys` held made of him: how far he went, his least drag, the blows he took. */
interface Went { metres: number; leastDrag: number; blows: number; seconds: number }

async function hold(lab: Lab, keys: string[], frames: number): Promise<Went> {
  const hero = lab.player;
  const from = hero.pos.clone();
  const blows = countBlows(lab);
  let leastDrag = 1;
  try {
    await lab.step(frames, () => ({ keys }), () => {
      leastDrag = Math.min(leastDrag, dragOf(lab));
    });
  } finally {
    blows.stop();
  }
  const metres = Math.hypot(hero.pos.x - from.x, hero.pos.z - from.z);
  return { metres, leastDrag, blows: blows.count(), seconds: frames / FRAMES_A_SECOND };
}

const f2 = (n: number): string => n.toFixed(2);
const wentLine = (name: string, went: Went): string => {
  const way = `${f2(went.metres)} m in ${f2(went.seconds)} s`;
  return `${name}: ${way}, drag at least ${f2(went.leastDrag)}, ${went.blows} blows taken`;
};

/** The open ground's walk and spin, which the crowd's are measured against. */
const OPEN: { walk?: Went; spin?: Went } = {};

async function open(lab: Lab): Promise<Found> {
  await setUp(lab);
  OPEN.walk = await hold(lab, ['d'], THROUGH);
  await setUp(lab);
  OPEN.spin = await hold(lab, ['d', '1'], THROUGH);
  const problems: string[] = [];
  for (const [name, went] of Object.entries(OPEN)) {
    if (went && went.leastDrag < 1) problems.push(`open ${name}: dragged to ${f2(went.leastDrag)} with no foe about`);
  }
  if (!lab.player.channel && OPEN.spin.metres <= 0) problems.push('open spin: the hero never moved');
  return { lines: [wentLine('open walk', OPEN.walk), wentLine('open spin', OPEN.spin)], problems };
}

/** Through the block of husks, walking (`spin` false) or spinning, against the open ground's. */
async function throughCrowd(lab: Lab, spin: boolean, canary: boolean): Promise<Found> {
  const name = spin ? 'spin' : 'walk';
  if (!OPEN[name]) await open(lab);
  await setUp(lab);
  await blockAhead(lab);
  const tuning = dragTuning();
  const per = tuning?.per;
  if (canary && tuning) tuning.per = 0;
  let went: Went;
  try {
    went = await hold(lab, spin ? ['d', '1'] : ['d'], THROUGH);
  } finally {
    if (tuning && per !== undefined) tuning.per = per;
  }
  const share = went.metres / Math.max(1e-3, OPEN[name]!.metres);
  const lines = [`${wentLine(`${name} through ${BLOCK.columns * BLOCK.rows} husks`, went)}, ${f2(share)} of the open`];
  const problems: string[] = [];
  const least = tuning?.least ?? 0;
  // (the crowd must slow him, and never below the floor, which keeps him moving)
  if (share > 0.85) problems.push(`${name}: the crowd left him ${f2(share)} of his open ground's way`);
  if (went.leastDrag < least - 1e-6) problems.push(`${name}: dragged to ${f2(went.leastDrag)}, under the floor`);
  if (went.metres < 1) problems.push(`${name}: the crowd held him still (${f2(went.metres)} m)`);
  return { lines, problems };
}

/** Pressed into one foe of `kind`, standing still before him: his least drag. */
async function pressInto(lab: Lab, kind: EnemyId): Promise<number> {
  await setUp(lab);
  const foe = foeAt(lab, kind, START[0] + lab.player.radius + ENEMIES[kind].radius + 0.05, START[1], 1, true);
  await untilRisen(lab, [foe]);
  return (await hold(lab, ['d'], 40)).leastDrag;
}

async function bulk(lab: Lab): Promise<Found> {
  const husk = await pressInto(lab, 'husk');
  const brute = await pressInto(lab, 'brute');
  const problems: string[] = [];
  if (husk >= 1) problems.push('bulk: a husk in his way never slowed him');
  if (brute >= husk) problems.push(`bulk: a brute slowed him no more than a husk (${f2(brute)}, ${f2(husk)})`);
  return { lines: [`bulk: a husk ahead leaves ${f2(husk)} of his speed, a brute ${f2(brute)}`], problems };
}

/** the deep bar the energy scenario spins from, and the longest it holds it (s) */
const DEEP_BAR = 3000;
const SPIN_HELD_MOST = 25;

async function energy(lab: Lab): Promise<Found> {
  await setUp(lab);
  const hero = lab.player;
  hero.stats.maxEnergy = DEEP_BAR;
  hero.energy = DEEP_BAR;
  await lab.step(2, () => ({ keys: ['1'] }));
  const began = G.time;
  const limit = SPIN_HELD_MOST * FRAMES_A_SECOND;
  let frames = 0;
  while (hero.channel && frames < limit) {
    await lab.step(1, () => ({ keys: ['1'] }));
    frames++;
  }
  const spun = G.time - began;
  const still = hero.channel ? ', still spinning' : '';
  const problems = spun > 15.2 ? [`energy: a bar of ${DEEP_BAR} spun ${f2(spun)} s, past 15`] : [];
  if (!frames) problems.push('energy: Steel Tempest never started');
  return { lines: [`energy: a bar of ${DEEP_BAR} spins ${f2(spun)} s${still}`], problems };
}

async function knock(lab: Lab): Promise<Found> {
  await setUp(lab);
  const x = START[0], z = START[1];
  const husk = foeAt(lab, 'husk', x - 1.6, z, 1, true);
  const brute = foeAt(lab, 'brute', x + 2.2, z, 1, true);
  await untilRisen(lab, [husk, brute]);
  let huskMost = 0, bruteMost = 0;
  await lab.step(40, () => ({ keys: ['1'] }), () => {
    huskMost = Math.max(huskMost, husk.knock.length());
    bruteMost = Math.max(bruteMost, brute.knock.length());
  });
  const problems: string[] = [];
  if (huskMost <= 0) problems.push('knock: the spin never knocked a husk back');
  if (bruteMost > 0) problems.push(`knock: the spin knocked a brute back (${f2(bruteMost)} m/s)`);
  return { lines: [`knock: a husk knocked back at ${f2(huskMost)} m/s at most, a brute ${f2(bruteMost)}`], problems };
}

/** the slowed hero's speed walking off from the thornling (m/s: under its own, over what it walked striking) */
const FOLLOWED_AT = 4;

async function follow(lab: Lab): Promise<Found> {
  await setUp(lab);
  const hero = lab.player;
  const foe = foeAt(lab, 'thornling', START[0] - 3, START[1], 1, true);
  await untilRisen(lab, [foe]);
  const blows = countBlows(lab);
  let swinging = 0, striding = 0;
  const last = foe.pos.clone();
  try {
    await lab.step(240, () => {
      hero.stats.moveSpeed = FOLLOWED_AT;
      return { keys: ['d'] };
    }, () => {
      if (foe.action?.name === 'attack') {
        swinging++;
        striding += Math.hypot(foe.pos.x - last.x, foe.pos.z - last.z);
      }
      last.copy(foe.pos);
    });
  } finally {
    blows.stop();
  }
  const problems: string[] = [];
  if (!swinging) problems.push('follow: the thornling never swung');
  if (blows.count() === 0) problems.push(`follow: a hero at ${FOLLOWED_AT} m/s outran every swing`);
  const line = `follow: walking off at ${FOLLOWED_AT} m/s, the thornling walked ${f2(striding)} m in its swings, `
    + `${blows.count()} landed`;
  return { lines: [line], problems };
}

/** The most any two of `foes` overlap, as a share of the room the two keep, and how many pairs pass `OVERLAP_MOST`. */
function overlaps(foes: Enemy[]): { most: number; over: number } {
  let most = 0, over = 0;
  for (let i = 0; i < foes.length; i++) {
    for (let j = i + 1; j < foes.length; j++) {
      const a = foes[i], b = foes[j];
      const room = a.radius + b.radius;
      const share = (room - Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z)) / room;
      most = Math.max(most, share);
      if (share > OVERLAP_MOST) over++;
    }
  }
  return { most, over };
}

/** A ring of `count` foes of `kind`, `out` m round (`x`, `z`), risen. */
async function ringOf(lab: Lab, kind: EnemyId, count: number, out: number, x: number, z: number): Promise<Enemy[]> {
  const foes: Enemy[] = [];
  for (let i = 0; i < count; i++) {
    const turn = i / count * Math.PI * 2;
    foes.push(foeAt(lab, kind, x + Math.sin(turn) * out, z + Math.cos(turn) * out, 1, true));
  }
  await untilRisen(lab, foes);
  return foes;
}

/** How the foes closing on a standing hero (and round a boss) stand after `frames`: their worst overlap. */
async function closedOn(lab: Lab, foes: Enemy[], canary: boolean): Promise<{ most: number; over: number }> {
  await lab.step(300);
  const alive = foes.filter((foe) => foe.alive);
  if (canary && alive.length > 1) alive[1].pos.copy(alive[0].pos).add(new Vec3(0.05, 0, 0));
  return overlaps(alive);
}

async function blob(lab: Lab, canary: boolean): Promise<Found> {
  await setUp(lab);
  const husks = await ringOf(lab, 'husk', 30, 9, START[0], START[1]);
  const pack = await closedOn(lab, husks, canary);
  await setUp(lab);
  const boss = foeAt(lab, 'colossus', START[0] + 6, START[1], 1, true);
  const round = await ringOf(lab, 'husk', 14, 9, START[0], START[1]);
  await untilRisen(lab, [boss]);
  const withBoss = await closedOn(lab, [boss, ...round], false);
  const lines = [
    `blob: 30 husks on him, worst overlap ${f2(pack.most)} of their room, ${pack.over} pairs past ${OVERLAP_MOST}`,
    `blob: 14 husks and a boss, worst overlap ${f2(withBoss.most)}, ${withBoss.over} pairs past ${OVERLAP_MOST}`,
  ];
  const problems: string[] = [];
  if (pack.over) problems.push(`blob: ${pack.over} pairs of husks overlap past ${OVERLAP_MOST} of their room`);
  if (withBoss.over) problems.push(`blob: ${withBoss.over} pairs by the boss overlap past ${OVERLAP_MOST}`);
  return { lines, problems };
}

/** the longest a voidling behind a brute may take to come up to the hero (s) */
const AROUND_MOST = 2.5;

async function around(lab: Lab): Promise<Found> {
  await setUp(lab);
  const x = START[0], z = START[1];
  const brute = foeAt(lab, 'brute', x - 2.3, z, 1, true);
  const imp = foeAt(lab, 'imp', x - 5.5, z, 1, true);
  await untilRisen(lab, [brute, imp]);
  const hero = lab.player;
  const reach = ENEMIES.imp.range + hero.radius;
  let frames = 0;
  const near = (): boolean => Math.hypot(imp.pos.x - hero.pos.x, imp.pos.z - hero.pos.z) < reach;
  while (!near() && frames < 300) {
    await lab.step(1);
    frames++;
  }
  const seconds = frames / FRAMES_A_SECOND;
  const problems = seconds > AROUND_MOST ? [`around: the voidling took ${f2(seconds)} s to come round the brute`] : [];
  return { lines: [`around: a voidling behind a brute reached him in ${f2(seconds)} s`], problems };
}

/**
 * How far out a foe's drawn body is round its middle (m): the area its triangles cover seen from straight above, over
 * its height but its feet and what's over its head, as a circle of that area (`silhouette.ts`).
 */
function bodyOut(foe: Enemy): number {
  const flat: FlatTriangles = [];
  foe.model.root.updateWorldMatrix(true, true);
  foe.model.root.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh || !mesh.visible || !mesh.geometry?.attributes.position) return;
    const placed = new Float32Array(mesh.geometry.attributes.position.count * 3);
    placeVertices(mesh, placed);
    const index = mesh.geometry.index;
    const corners = index ? index.count : placed.length / 3;
    for (let k = 0; k + 2 < corners; k += 3) {
      const ids = [0, 1, 2].map((c) => (index ? index.getX(k + c) : k + c));
      const ups = ids.map((id) => placed[id * 3 + 1] / Math.max(0.1, foe.height));
      if (ups.every((up) => up < 0.1) || ups.every((up) => up > 0.95)) continue;
      for (const id of ids) flat.push(placed[id * 3] - foe.pos.x, placed[id * 3 + 2] - foe.pos.z);
    }
  });
  return roundOf(coveredArea(flat, foe.radius * 4 + 1));
}

async function bodies(lab: Lab, canary: boolean): Promise<Found> {
  const lines: string[] = [];
  const problems: string[] = [];
  const kinds = (Object.keys(ENEMIES) as EnemyId[]).filter((kind) => !ENEMIES[kind].dummy);
  for (const kind of kinds) {
    await setUp(lab);
    const foe = foeAt(lab, kind, START[0] + 7, START[1], 1, true);
    await untilRisen(lab, [foe]);
    await lab.step(2);
    const out = bodyOut(foe);
    const radius = canary && kind === 'husk' ? foe.radius * 2 : foe.radius;
    const share = radius / Math.max(1e-3, out);
    lines.push(`bodies: ${kind} keeps ${f2(radius)} m round a body ${f2(out)} m out, ${f2(share)} of it`);
    if (share < ROOM.least || share > ROOM.most) problems.push(`bodies: ${kind} keeps ${f2(share)} of its body`);
  }
  return { lines, problems };
}

async function cost(lab: Lab): Promise<Found> {
  await setUp(lab);
  const foes = await ringOf(lab, 'husk', 60, 11, START[0], START[1]);
  const now = window.__labClock.realNow;
  const updates = timeCalls(EnemyClass.prototype, 'update');
  let pushed = 0;
  await lab.step(120, () => ({ keys: ['d'] }), () => {
    const start = now();
    separateEnemies(false);
    pushed += now() - start;
  });
  const moved = updates.stop();
  const push = pushed / 120;
  const line = `cost: ${foes.length} foes, ${f2(moved.total / 120)} ms a frame moving, ${f2(push)} pushing apart`;
  const problems = push > PUSH_MOST ? [`cost: ${f2(push)} ms a frame pushing apart, past ${PUSH_MOST}`] : [];
  return { lines: [line], problems };
}

/** Exercises real fight ticks through the unified Bulwark WASM simulation and checks that foes move. */
async function wasmCrowd(lab: Lab, canary: boolean): Promise<Found> {
  const swarm = await loadSwarm?.();
  if (!swarm) return { lines: ['wasm: engine path unavailable'], problems: ['wasm: no Bulwark swarm simulation'] };
  await setUp(lab);
  const foes = await ringOf(lab, 'husk', 64, 7, START[0], START[1]);
  const before = foes.map((foe) => foe.pos.clone());
  let ticks = 0;
  await lab.step(24, undefined, () => { if (!canary && swarm.wasmSeparatedThisTick()) ticks++; });
  const advanced = foes.filter((foe, index) => foe.pos.distanceTo(before[index]) > 0.1).length;
  const finite = foes.every((foe) => Number.isFinite(foe.pos.x) && Number.isFinite(foe.pos.z));
  const problems: string[] = [];
  if (ticks !== 24) problems.push('wasm: expected 24 Bulwark separation ticks, got ' + ticks);
  if (!finite || advanced < 32) problems.push('wasm: fewer than 32 foes advanced or a position was not finite');
  return { lines: ['wasm: ' + ticks + ' Bulwark ticks, ' + advanced + ' of 64 foes moved'], problems };
}

const RUNS: Record<DragScenario, (lab: Lab, canary: boolean) => Promise<Found>> = {
  open: (lab) => open(lab),
  walk: (lab, canary) => throughCrowd(lab, false, canary),
  spin: (lab, canary) => throughCrowd(lab, true, canary),
  bulk: (lab) => bulk(lab),
  energy: (lab) => energy(lab),
  knock: (lab) => knock(lab),
  follow: (lab) => follow(lab),
  blob: (lab, canary) => blob(lab, canary),
  around: (lab) => around(lab),
  bodies: (lab, canary) => bodies(lab, canary),
  stray: (lab, canary) => strayFire(lab, () => setUp(lab), canary),
  cost: (lab) => cost(lab),
  wasm: wasmCrowd,
};

/** the scenarios whose problem a canary must raise */
const CANARIED: DragScenario[] = ['walk', 'spin', 'blob', 'bodies', 'stray', 'wasm'];

/** Runs the scenarios asked for, each set up afresh. */
export async function crowdDrag(lab: Lab, options: DragOptions): Promise<Report> {
  const lines: string[] = [];
  const problems: string[] = [];
  for (const scenario of options.scenarios) {
    const found = await RUNS[scenario](lab, options.canary);
    lines.push(...found.lines);
    if (!options.canary) problems.push(...found.problems);
    else if (CANARIED.includes(scenario) && !found.problems.length) problems.push(`canary: ${scenario} missed`);
    else if (CANARIED.includes(scenario)) lines.push(`canary caught: ${found.problems[0]}`);
  }
  return { text: lines.join('\n'), problems };
}
