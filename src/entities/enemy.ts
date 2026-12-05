// Enemy entity: movement, status effects, actions, damage, death.
// Decision-making lives in enemyAI; visuals come from models/.
import { Frustum, Mat4, Material, Mesh, Node, SkinnedMesh, Sphere, UnlitMaterial, Vec3 } from '../engine/api/index.ts';
import * as shapes from '../engine/api/shapes/index.ts';
import { gaitRate, legLength, type LegIK } from './models/ik';
import { G } from '../state';
import { ENEMIES, HERO, SCALING, type EnemyId } from '../data/enemies';
import { buildModel } from './models/index';
import { reachOf, readyHulls, type Reach } from './models/hulls';
import { groundHeight } from '../world/ground';
import { resolveWorld } from '../world/collision';
import { beginFoeGridBatch, clearFoeGrid, endFoeGridBatch, trackFoeGridRemove, trackFoeGridStep } from '../world/foeGrid';
import { TRAMPLES_FROM, trampleProps } from '../world/destructible';
import { AI, fx, lured } from './enemyAI';
import { carrying, flown, HAND_OFF, placeBefore, throwOf, tipOf, tossOf, type Carry, type Toss } from './carry';
import { lures, type Lure } from '../combat/lures';
import { anchorLabel, removeLabel } from '../ui/floaters';
import { ORDER, type Label } from '../ui/overlay/layer';
import { createBarParts, FOE_BAR, FOE_NAME, GUARD_BAR, HERO_FOE_BAR, updateBarShare, type ComposedBar } from '../ui/overlay/bars';
import { DamageMeter } from '../ui/damageMeter';
import { inYard } from '../data/village';
import { burst, debris, smokePuff, col, particles } from '../fx/particles';
import { flash } from '../fx/lights';
import { dazedStars } from '../fx/dazed';
import { burnFlames } from '../combat/burn';
import { additive } from '../core/materials';
import { HALO_AT, haloMap } from '../fx/effects';
import { sfx } from '../core/audio';
import { emit } from '../events';
import { angleDamp, damp, hitFlash, pick, rand } from '../util';
import { applyShadowDetail, qualityLevel } from '../core/quality';
import { Corpse } from './corpse';
import { BLINK_FORM, copyBack, duckDepth, duckLooks, EVADE_HOW, formLooks, vanishLooks } from './evade';
import { flingOf, type Blow, type Fling } from '../combat/fling';
import { QUALITY } from '../data/quality';
import { tunable } from '../core/tuning';
import { CARRY } from '../data/balance';
import type { AnimState, DamageType, EnemyDef, Model, XZ } from '../types';
import type { Player } from './player';

const _lookFrom = new Vec3(), _lookAt = new Vec3();
/** whether a foe's body is posed each frame (1), or held as it stands (0, a boss still posed): what posing costs a
 *  crowd, read beside it (`lab perf --wave 36 --crowd 10 --tune foePoses.on=0`, Bulwark's docs/limits/foes.md) */
export const FOE_POSES = tunable('foePoses', { on: 1 });
/** Staggered 30 Hz pose cadence for non-boss foes beyond `near` m when live foe count >= `from` (halves both JS pose
 *  input/glow work and Rust `pose_crowd()` in dense crowds while keeping positions/rotations at full refresh rate). */
export const CROWD_POSE_BUDGET = tunable('crowdPoseBudget', { on: 1, from: 60, near: 10, hz: 30 });
// the view's frustum, taken once a frame: an enemy out of it skips the leg IK
const _frustum = new Frustum(), _pm = new Mat4(), _sph = new Sphere();
let _frustumAt = -1;
/** The view's frustum taken again at its next use, as a run starts (its stamp is the game's clock: `forgetFields`). */
export function forgetFrustum(): void { _frustumAt = -1; }
/** the foes made so far: each one's turn to be posed (`Enemy.poseTurn`) */
let poseTurns = 0;
let swarmBarsThisFrame = 0;
let swarmFrameNum = 0;
let liveCorpses = 0;
let deathBurstsThisFrame = 0;
const MAX_LIVE_CORPSES = 24;
/** Ballistic fallback corpse timing — matches `entities/corpse.ts` (`LIE`, `LONGEST`, `FADE`, `SHATTER_*`, `CHAR_IN`). */
const BALLISTIC_GRAVITY = 15;
const BALLISTIC_DRAG = 0.12;
const BALLISTIC_GRIP = 0.8;
const BALLISTIC_ROLL = 1.5;
const BALLISTIC_BOUNCE = 0.22;
const BALLISTIC_FLING_SCALE = 0.78;
const BALLISTIC_STILL_SPEED = 0.15;
const BALLISTIC_LIE = 1.0; // STILL_FOR (0.3) + LIE (0.7)
const BALLISTIC_LONGEST = 5.0;
const BALLISTIC_FADE = 1.1;
const BALLISTIC_SHATTER_AT = 3.5;
const BALLISTIC_SHATTER_LYING = 0.45; // STILL_FOR (0.3) + SHATTER_LYING (0.15)
const BALLISTIC_SHATTER_LATEST = 1.6;
const BALLISTIC_SHATTER_FADE = 0.3;
const BALLISTIC_CHAR_IN = 0.8;
const MAX_DISPOSE_PER_FRAME = 10;
const pendingDispose: Enemy[] = [];

interface BallisticCorpse {
  vx: number;
  vy: number;
  vz: number;
  spin: number;
  still: number;
  fadeAt: number;
  fadeDur: number;
  shattered: boolean;
  style: Fling['style'];
}
function inView(x: number, y: number, z: number, r: number): boolean {
  if (_frustumAt !== G.time) {
    _frustumAt = G.time;
    _frustum.setFromProjectionMatrix(_pm.multiplyMatrices(G.camera.projectionMatrix, G.camera.matrixWorldInverse));
  }
  return _frustum.intersectsSphere(_sph.set(_sph.center.set(x, y, z), r));
}
import { nearestPlayer } from '../net/role';
import { LookAt } from './models/ik';
import { joinCrowd as joinPoseCrowd } from './models/pose/crowd';
import { writeLookInputs, writePoseInputs } from './models/pose/inputs';
import type { CrowdBody } from '../engine/crowd';
import { crowdFar, joinCrowd, leaveCrowd } from './models/crowd';
import {
  beginRigPoolFrame, borrowRig, ensureKindTemplate, releaseAllRigs, releaseRig, type PooledRig, type RigBorrowMode,
} from './models/rigPool';
import {
  beginSwarmFrame, canSwarmKind, clearSwarm, endSwarmFrame, isFeaturedLive,
  pushSwarmAura, pushSwarmFoe, selectFeaturedLive, setFeaturedLiveIds, swarmFocusParams,
} from './models/swarmBank';
import { isSwarmWasmActive, markWasmSeparated, stepSwarmWasm, wasmFlowMatches } from './swarmWasm';
import { flowFieldForWasm } from '../world/navigation';
import {
  clearSwarmCore, isSwarmCoreActive, releaseSwarmCoreSlot, SC_OUT_HIT_PROP, SC_OUT_IN_VIEW, SC_OUT_PACKED,
  setSwarmCoreFrameActive, stepAndPackSwarmCore,
} from './swarmCoreBridge';
import { bossFrame, bossLook, checkPhase, shareHit, telegraphShare, weakLooks } from './bossKit';

/** a co-op guest's copy's own evade and the host's word of it, coming back, come within this (s) */
const OWN_EVADE_ECHO = 1.5;

const auraGeo = shapes.ring(0.7, 1, 48).rotateX(-Math.PI / 2);
/** an encounter's bosses' aura: a soft halo on a flat quad (fx/effects.ts `haloMap`), no ring's hard edges; and the
 *  middle of the ring's band, where the halo's peak is put */
const haloGeo = shapes.plane(2, 2).rotateX(-Math.PI / 2);
const AURA_BAND = 0.85;

/** how long a spawned foe takes to rise out of the floor (s), invulnerable and still */
export const RISE_TIME = 0.9;

/** A timed action (attack, slam, ...) with events fired at fractions of its duration. */
export interface EnemyAction {
  name: string;
  dur: number;
  t: number;
  events: { at: number; fn: () => void; done: boolean }[];
  cleanup: (() => void) | null;
}

export interface DamageInfo {
  type?: DamageType;
  crit?: boolean;
  knock?: number;
  from?: XZ;
  /** Horizontal projectile velocity at contact. */
  flight?: XZ;
  chill?: number;
  freeze?: number;
  /** the player whose hit it is (the kill, and the loot, go to them) */
  by?: Player;
  /** how the blow drives what it kills (combat/fling.ts) */
  blow?: Blow;
  /** the throw a kill gives, worked out already (a co-op guest's kill, as its game threw the body) */
  fling?: Fling;
}

/** A co-op guest's copy: where the host's reports have it at the moment shown (net/timeline), the way it goes and faces. */
export interface EnemyNet { x: number; z: number; vx: number; vz: number; f: number }

export interface EnemyOpts {
  wave?: number;
  hero?: boolean;
  /** harmless projection, including a developer-spawned foe outside a training run */
  training?: boolean;
  pos: Vec3;
  /** co-op: extra life for a party (host), or the host's own numbers for a guest's copy */
  lifeMult?: number;
  id?: number;
  name?: string;
  maxLife?: number;
  /** a boss come as another's guard (data/biomes.ts `BossRung.guards`): its `EnemyDef.asGuard` life and damage */
  guard?: boolean;
  /** a body that stands in for something else (a duel's rival for a hero, entities/rival.ts): its own definition and
   *  a body to be met by, drawn by nothing and in no crowd */
  standIn?: { def: EnemyDef; model: Model; reach: Reach };
  /** the way it faces as it stands (rad about y: 0 faces +z), else toward the arena's middle */
  facing?: number;
}

let nextId = 1;

/** An angle turned towards `to` by at most `most` (rad), the short way round. */
function turnAtMost(from: number, to: number, most: number): number {
  const off = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return from + Math.max(-most, Math.min(most, off));
}

export class Enemy {
  readonly type: EnemyId;
  readonly def: EnemyDef;
  readonly hero: boolean;
  readonly training: boolean;
  /** stands in for a hero in a duel (entities/rival.ts): no foe of the fight's, never reported as one */
  readonly standIn: boolean;
  readonly boss: boolean;
  /** come as an encounter's guard (`EnemyOpts.guard`) */
  readonly guard: boolean;
  readonly name: string;
  readonly maxLife: number;
  life: number;
  readonly damage: number;
  readonly speed: number;
  readonly radius: number;
  readonly mass: number;
  readonly score: number;

  readonly pos: Vec3;
  readonly vel = new Vec3();
  readonly knock = new Vec3();
  /** desired velocity, set by the AI each frame */
  readonly desired = new Vec3();
  facing: number;
  targetFacing: number;
  alive = true;
  spawning = RISE_TIME;
  invulnerable = true;
  /** wholly under the floor (the Rootmother's burrow, entities/rootBurrow.ts): no body above it for a foe or a hero to
   *  be pushed off (`separateEnemies`) */
  buried = false;
  /** attack cooldown */
  cd = rand(0.3, 1.2);
  action: EnemyAction | null = null;
  frozen = 0;
  frozenAt = 0;
  chill = 0;
  /** seconds left dazed (`daze`): standing, thinking of nothing, stars circling over its head */
  dazed = 0;
  /** seconds left alight, flames rising off it (combat/burn.ts: the burn's damage is its lighter's game's) */
  burning = 0;
  /** seconds left rooted by vines (`root`: the ranger's Snarebloom Arrow): it can't walk or be shoved, but it turns and
   *  strikes what's in its reach, and takes `ROOTED.taken` more from every hit (combat/damage.ts) */
  rooted = 0;
  hitT = 0;
  flashAt = -1;
  deadT = -1;
  phase = Math.random() * 10;
  /** scratch space for the AI */
  brain: Record<string, number> = {};
  /** the same enemy in every co-op game */
  readonly id: number;
  /** the player it goes for (the nearest in the fight, kept a while) */
  target: Player | null = null;
  /** the last player to hit it */
  killer: Player | null = null;
  /** drawn off its target by a lure (combat/lures.ts) until the lure's time is up: it goes for that instead */
  lure: Lure | null = null;
  /** the marks on it (a ranger's Quarry Mark): each the extra share of damage it takes from the players' hits, the largest counting */
  readonly marks: number[] = [];
  /** a co-op guest's copy: driven by the host's reports, not by its own AI */
  net: EnemyNet | null = null;
  /** co-op: the extra life a party's foes get (a boss's summons get it too) */
  readonly lifeMult: number;
  /** run when it's dazed (a slam's telegraph going with the slam it drops) */
  readonly onDazed: (() => void)[] = [];
  /** run when it dies (a slam's telegraph going with it) */
  readonly onDeath: (() => void)[] = [];
  /** carried before a hero's charge, or thrown through the air off it (entities/carry.ts) */
  carried: Carry | null = null;
  tossed: Toss | null = null;
  /** a co-op guest's copy its own hero's charge swept up: how long its own game has placed it since its carry ended
   *  (s; -1: it doesn't), and whether it has just let go of it, its shown place eased from there onto the host's
   *  reports (net/sync) */
  ownFor = -1;
  handOff = false;
  /** ducked into the ground out of a shot's way (entities/evade.ts): seconds left down, of how long it went down for */
  ducked = 0;
  private duckFor = 1;
  /** how far down into the ground it's drawn as it ducks (m) */
  sunk = 0;
  /** Ducked, how high what's left of it stands as hits have it (m, world): down from the moment it ducks, its drawn
   *  body following over `DUCK.down` (a Lancewood Shot crosses 7 m in five frames, and met the body half down);
   *  null while it isn't. */
  get duckedTop(): number | null {
    return this.ducked > 0 ? this.worldY + this.sunk + (this.def.evade?.top ?? this.height) : null;
  }
  /** blinked: seconds left forming again where it went (its body's dissolve running back) */
  forming = 0;
  /** a co-op guest's copy that blinked on its own game: where it went, and how long it's been gone (s; 0: it isn't),
   *  untouchable meanwhile, until the host's reports have it there */
  private goneTo: XZ | null = null;
  gone = 0;
  /** a co-op guest's copy: when its own game last had it evade, and how (the host's word of it, coming back, is passed over) */
  private ownEvade = { at: -Infinity, how: 0 };
  /** how its kill threw it, and its body from then (entities/corpse.ts) */
  fling: Fling | null = null;
  corpse: Corpse | null = null;
  /** a boss with a fight in phases (`EnemyDef.bossKit`, entities/bossKit.ts): its phase (0 the first), and the
   *  seconds left of its weak-spot window */
  bossPhase = 0;
  weak = 0;
  /** an encounter's main boss warded by its guards (`BossKitDef.ward`, told by enemyAI's `bossWard` fx) */
  warded = false;

  /** Owned permanent model for bespoke entities (bosses, guards, dummies, training, standIns); null for pooled wave foes. */
  private readonly ownModel: Model | null;
  private readonly ownObj: Node | null;
  /** Template model fallback for metadata reads on pooled foes. */
  private readonly tplModel: Model | null;
  /** Live presentation rig borrowed from `RigPool` while featured/outlined/tossed/ragdolling. */
  private rig: PooledRig | null = null;
  /** Lightweight detached node returned by `obj` while rendered in the GPU swarm batch (never added to `G.scene`). */
  private readonly stubObj = new Node();
  /** True for wave foes whose presentation uses `RigPool` + `SwarmBank` instead of owning a per-foe scene subtree. */
  readonly pooled: boolean;
  private readonly unitSize: number;
  private readonly unitScale: number;
  private readonly unitLegLen: number;
  /** Precomputed stride gait multiplier (`gaitRate(speed, legLen) * def.gait / 2.3`), avoiding per-frame recomputation. */
  readonly baseGait: number;
  private fxFrozen = 0;
  private fxDissolve = 0;
  private fxChar = 0;
  /** True when Bulwark's Rust WASM SoA step should steer this foe directly from the flow field this tick. */
  wasmFlowSteer = false;
  /** Persistent slot index inside sidecar Rust `SwarmCore` SoA (-1 when unassigned). */
  swarmSlot = -1;
  /** True when this distant swarming foe took the zero-timer/zero-AI flow-field fast path this tick. */
  swarmFastPath = false;
  /** Per-frame visibility/featured/packed output bitmask written by `SwarmCore`. */
  swarmOutFlags = 0;
  /** Frame stamp matching `swarmFrameNum` when this foe should be integrated by `SwarmCore` (replaces per-frame `Set`). */
  swarmIntegStamp = 0;
  /** True when the WASM slot's 6 FX/action fields are already zeroed, avoiding redundant writes on healthy fast-path foes. */
  swarmFxClean = true;
  /** True once `dispose()` has removed this enemy from the arena (O(1) check for burns/effects). */
  disposed = false;

  get swarmScale(): number { return this.unitScale; }
  markInSwarm(): void { this.inSwarm = true; }
  syncSwarmYFromWasm(y: number): void { this.swarmY = y; }
  writeSwarmFxToSlot(
    dissolve: Float32Array,
    frozen: Float32Array,
    charArr: Float32Array,
    hitArr: Float32Array,
    actionArr: Uint8Array,
    attackTArr: Float32Array,
    slot: number,
  ): void {
    dissolve[slot] = this.fxDissolve;
    frozen[slot] = this.fxFrozen;
    charArr[slot] = this.fxChar;
    hitArr[slot] = this.hitT;
    const a = this.action;
    if (a) {
      const ak = a.name === 'attack' ? 1 : a.name === 'slam' ? 2 : a.name === 'throw' ? 3 : 0;
      actionArr[slot] = ak;
      attackTArr[slot] = ak > 0 ? Math.min(1, a.t / Math.max(0.01, a.dur)) : -1;
    } else {
      actionArr[slot] = 0;
      attackTArr[slot] = -1;
    }
  }

  get legLen(): number { return this.unitLegLen; }
  get hasRig(): boolean { return this.ownModel !== null || this.rig !== null; }
  get worldY(): number {
    if (this.inSwarm) return this.swarmY;
    if (this.ownObj) return this.ownObj.position.y;
    if (this.rig) return this.rig.obj.position.y;
    return this.swarmY;
  }
  get crowdMember(): { readonly model: Model; readonly castsShadow: boolean } { return this.rig ? this.rig.crowdBody : this; }
  get model(): Model { return this.ownModel ?? this.rig?.model ?? this.tplModel!; }
  get obj(): Node {
    if (this.ownObj) return this.ownObj;
    if (this.rig) return this.rig.obj;
    this.stubObj.position.set(this.pos.x, this.swarmY, this.pos.z);
    return this.stubObj;
  }

  /** Borrows a live pooled rig on demand (for featured close-up LegIK, Quarry Mark outline, ping, toss, or ragdoll). */
  ensureRig(mode: RigBorrowMode = 'paced'): boolean {
    if (this.ownModel || this.rig) return true;
    const borrowed = borrowRig(this.type, this.def.model, this.unitSize, this.pos.x, this.swarmY, this.pos.z, this.facing, mode);
    if (!borrowed) return false;
    this.rig = borrowed;
    this.inSwarm = false;
    const u = borrowed.model.kit.u;
    u.uFrozen.value = this.fxFrozen;
    u.uDissolve.value = this.fxDissolve;
    u.uChar.value = this.fxChar;
    u.uHit.value = this.hitT;
    return true;
  }

  /** Updates vertical placement on both ECS swarm state (`swarmY`) and any active scene rig. */
  setWorldY(y: number): void {
    this.swarmY = y;
    if (this.ownObj) this.ownObj.position.y = y;
    else if (this.rig) this.rig.obj.position.y = y;
    this.stubObj.position.y = y;
  }

  /** Updates full world placement on both ECS swarm state (`swarmY`) and any active scene rig. */
  setWorldPos(x: number, y: number, z: number): void {
    this.swarmY = y;
    if (this.ownObj) this.ownObj.position.set(x, y, z);
    else if (this.rig) this.rig.obj.position.set(x, y, z);
    this.stubObj.position.set(x, y, z);
  }

  /** Returns any borrowed rig back to `RigPool` in O(1) without disposing nodes or materials. */
  private dropRig(): void {
    if (!this.rig) return;
    releaseRig(this.rig);
    this.rig = null;
    this.look = null;
  }

  /** the head turning to its target (models/ik.ts) */
  private look: LookAt | null = null;
  /** in view and within the leg IK's range, as last posed (`animate`) */
  private seenNear = true;
  /** the time since it was last posed, and its turn to be (Very low's `poseEvery`): every foe's its own */
  private poseOwed = 0;
  /** its body in the engine's crowd, which poses it (`models/pose/crowd.ts`): none where it's posed in script, and
   *  not yet asked while undefined */
  private posedBy: CrowdBody | null | undefined = undefined;
  private poseTurn = poseTurns++;
  /** Staggered cadence accumulator for dense-crowd 30 Hz posing (`CROWD_POSE_BUDGET`). */
  private poseCadence = (this.poseTurn & 1) * (0.5 / 30);
  /** Whether this foe is currently rendered via the GPU pose-banked swarm batch (`swarmBank.ts`). */
  private inSwarm = false;
  private swarmY = 0;
  /** Lightweight 1-point ballistic corpse used ONLY for off-screen kills or overflow past `MAX_LIVE_CORPSES`. */
  private swarmCorpse: BallisticCorpse | null = null;
  private barSuppressed = false;
  readonly height: number;
  /** how far its body reaches, drawn (models/hulls.ts): where the aim looks for it */
  readonly reach: Reach;
  /** how high over its feet what's shown over its head goes (m): over its crown (a boss's stands 1.8 times its
   *  height, and a mark over its height was inside it, hidden by its body) */
  get overHead(): number { return Math.max(this.height, this.reach.crown); }
  aura: Mesh | null = null;
  auraMat: UnlitMaterial | null = null;
  /** its aura's material is every elite's of its colour (`sharedAura`), never disposed with it */
  auraShared = false;
  auraColor: number | null = null;
  bar: Label | null = null;
  /** composed bar parts updated in place as life changes (zero canvas repaints) */
  private barComposed: ComposedBar | null = null;
  private barPaintedLife = -1;
  /** training dummies meter damage instead of losing life */
  meter: DamageMeter | null = null;
  /** a boss sharing its life with another (`EnemyDef.shares`): what of the pair's life hits on it took (the host's) */
  taken = 0;
  /** felled with its partner by the blow that killed it: it pays no spoils (the pair pays once) */
  noSpoils = false;

  constructor(typeId: EnemyId, { wave = 1, hero = false, training = !!G.run?.training, pos, lifeMult = 1, id, name, maxLife, guard = false, standIn, facing }: EnemyOpts) {
    const def = standIn?.def ?? ENEMIES[typeId];
    this.standIn = !!standIn;
    this.type = typeId;
    this.def = def;
    this.hero = hero;
    this.training = training;
    this.boss = !!def.boss;
    this.guard = guard && !!def.asGuard;
    const asGuard = this.guard ? def.asGuard! : { life: 1, damage: 1, size: 1 };
    // (a guard is a lesser body of its kind, scaled down whole: its crowd draws its joints' matrices as placed)
    const size = (hero ? HERO.scale : 1) * asGuard.size;
    this.id = id ?? nextId++;
    this.lifeMult = lifeMult;
    this.name = name ?? (hero ? `${pick(HERO.prefixes)} ${def.name}` : this.guard ? def.asGuard!.name ?? def.name : def.name);
    this.maxLife = maxLife ?? def.life * SCALING.life(wave) * (hero ? HERO.lifeMult : 1) * lifeMult * asGuard.life;
    this.life = this.maxLife;
    this.damage = training ? 0 : def.damage * SCALING.damage(wave) * (hero ? HERO.damageMult : 1) * asGuard.damage;
    this.speed = def.speed * SCALING.speed(wave) * rand(0.92, 1.08);
    this.radius = def.radius * size;
    this.mass = this.radius * this.radius * (this.boss ? 10 : 1);
    this.score = def.score + (hero ? HERO.score : 0);

    this.pos = pos.clone();
    this.facing = this.targetFacing = facing ?? Math.atan2(-pos.x, -pos.z);
    this.unitSize = size;

    // Unified presentation for all normal + elite wave foes: simulation data only; live rigs come from RigPool,
    // distant/crowd rendering comes from SwarmBank (headless server falls back cleanly when swarmReady is false).
    const wantsPooled = !standIn && !this.boss && !this.guard && !def.dummy && !this.training;
    const tpl = wantsPooled ? ensureKindTemplate(typeId, def.model) : null;
    if (tpl && tpl.swarmReady) {
      this.pooled = true;
      this.ownModel = null;
      this.ownObj = null;
      this.tplModel = tpl.model;
      this.unitScale = tpl.baseScale * size;
      this.unitLegLen = tpl.legLen * size;
      this.baseGait = gaitRate(this.speed, this.unitLegLen) * (def.gait ?? 2.3) / 2.3;
      this.height = tpl.height * size;
      this.reach = size === 1 ? tpl.reach : {
        top: tpl.reach.top * size,
        out: tpl.reach.out * size,
        crown: tpl.reach.crown * size,
      };
      this.inSwarm = true;
      this.swarmY = -this.height;
      if (hero) {
        this.auraColor = pick(HERO.auraColors);
        this.createBar();
      }
      return;
    }

    this.pooled = false;
    this.tplModel = null;
    const model = standIn?.model ?? buildModel(def.model);
    this.ownModel = model;
    const obj = new Node();
    this.ownObj = obj;
    this.unitScale = (model.root.scale.x || 1) * size;
    this.unitLegLen = legLength(model) * size;
    this.baseGait = gaitRate(this.speed, this.unitLegLen) * (def.gait ?? 2.3) / 2.3;
    // The rising branch skips updateLooks: set the projection before its first crowd row or draw.
    if (this.training && !def.dummy) {
      this.applyProjection();
      model.kit.u.uFrozen.value = 0.35;
    }
    this.height = model.height * size;
    obj.name = typeId;   // names show up in the perf report
    obj.add(model.root);
    if (size !== 1) model.root.scale.multiplyScalar(size);
    this.reach = standIn?.reach ?? reachOf(model.root);
    if (!standIn) {
      readyHulls(model.root);
      applyShadowDetail(obj);
      joinCrowd(this);
    }
    if (hero || this.boss) {
      const c = this.boss ? def.accent ?? 0x9a40ff : pick(HERO.auraColors);
      // (a guard's ring fainter and tighter: the encounter's boss is its main one)
      // (an encounter's bosses, the warded one and its guards: a soft halo, its peak where the ring's band lies, where
      // the ring's hard edges read as geometry: from Victor on #684, "Too much geometry in effects")
      const halo = this.guard || !!def.bossKit?.ward;
      this.auraShared = !this.boss && !this.guard && !halo;
      this.auraMat = this.auraShared ? sharedAura(c) : additive(c, this.guard ? 0.9 : 1.6, 0.8);
      if (halo) this.auraMat.map = haloMap();
      this.aura = new Mesh(halo ? haloGeo : auraGeo, this.auraMat);
      this.aura.userData.reach = halo ? AURA_BAND / HALO_AT : 1;
      this.aura.scale.setScalar(this.radius * (this.guard ? 1.25 : 1.6) * this.aura.userData.reach);
      this.aura.position.y = 0.05;
      obj.add(this.aura);
      this.auraColor = c;
    }
    obj.position.copy(this.pos);
    obj.position.y = -this.height;
    model.root.rotation.y = this.facing;
    G.scene.add(obj);

    // (in the village a dummy's readout shows while the hero is in the training yard alone: from play, "training dummy
    // labels only should be visible when player enters the training area")
    if (def.dummy) {
      this.meter = new DamageMeter(def.name, () => ({ x: this.pos.x, y: obj.position.y + this.height + 0.3, z: this.pos.z }),
        () => G.arena.place !== 'village' || inYard(G.player.pos.x, G.player.pos.z));
    } else if (!this.boss || this.guard) this.createBar();
  }

  createBar(): void {
    // (an encounter's guard's bar shows from its rise, its name over it, and isn't hidden behind props: from play,
    // "Bells need a health bar", to see from the main boss how close each is to falling)
    this.bar = anchorLabel(ORDER.bar, () => (this.alive && !this.spawning && !this.barSuppressed && (this.hero || this.guard || this.life < this.maxLife)
      ? { x: this.pos.x, y: this.worldY + this.height + 0.35, z: this.pos.z } : null), false, !this.guard);
    this.barComposed = null;
  }

  /** The bar's fill updated in place when life changes (static track + scaled fill quad, zero repaints). */
  protected paintBar(): void {
    if (!this.bar) return;
    // Cap simultaneous non-boss swarm HP bar overlay updates during massive AoEs (e.g. Glacial Nova on 500+ foes).
    if (this.inSwarm && !this.boss && !this.hero && !this.guard) {
      if (this.life >= this.maxLife) {
        this.barSuppressed = true;
        return;
      }
      if (swarmBarsThisFrame >= 32) {
        this.barSuppressed = true;
        return;
      }
      this.barSuppressed = false;
      swarmBarsThisFrame++;
    } else {
      this.barSuppressed = false;
    }
    const share = this.life / this.maxLife;
    this.barPaintedLife = this.life;
    if (!this.barComposed) {
      const look = this.guard ? { ...GUARD_BAR, name: this.name, nameStyle: FOE_NAME }
        : this.hero ? { ...HERO_FOE_BAR, name: this.name, nameStyle: FOE_NAME } : FOE_BAR;
      this.barComposed = createBarParts(look, share);
      this.bar.showParts(this.barComposed.parts);
      return;
    }
    updateBarShare(this.barComposed, share);
  }

  // --- actions ---------------------------------------------------------------
  /** Start a timed action; `events` are [fraction of duration, callback]. */
  startAction(name: string, dur: number, events: [number, () => void][] = [], cleanup: (() => void) | null = null): void {
    this.action = { name, dur, t: 0, events: events.map(([at, fn]) => ({ at: at * dur, fn, done: false })), cleanup };
  }

  cancelAction(): void {
    this.action?.cleanup?.();
    this.action = null;
  }

  /** Dazed for `s` seconds (less for a foe that resists freezing, a boss): it drops what it was doing and stands there,
   *  thinking of nothing, until it comes to. A player's skill dazes through `dazeEnemy` (combat/damage), as it hits. */
  daze(s: number): void {
    if (!this.alive || this.spawning > 0 || this.def.dummy) return;
    this.dazed = Math.max(this.dazed, s * (1 - (this.def.freezeResist || 0)));
    if (!this.net) this.cancelAction();
    for (const drop of this.onDazed.splice(0)) drop();
  }

  /** Rooted by vines for `s` seconds (a player's skill roots through `rootEnemy`, combat/damage): it stands where
   *  it is, still fighting what it can reach. Returns whether it took. */
  root(s: number): boolean {
    if (!this.alive || this.spawning > 0 || this.buried || s <= 0) return false;
    this.rooted = Math.max(this.rooted, s);
    this.vel.set(0, 0, 0);
    this.knock.set(0, 0, 0);
    return true;
  }

  /**
   * It gets out of an attack (entities/evade.ts, the `evade` fx): ducked where it stands (`how` 1), or blinked to
   * (`x`, `z`) (2). A co-op guest's copy blinks from its own game (`own`: as its screen shows the shot) and stays gone
   * until the host's reports have it where it went; the host's word of the same evade, coming back, is passed over.
   */
  evade(how: number, x: number, z: number, own = false): void {
    if (!this.alive) return;
    if (own) this.ownEvade = { at: G.time, how };
    else if (this.net && this.ownEvade.how === how && G.time - this.ownEvade.at < OWN_EVADE_ECHO) return;
    if (how === EVADE_HOW.duck) {
      this.ducked = this.duckFor = this.def.evade?.down ?? 1;
      if (!this.net) this.cancelAction();
      duckLooks(this);
      return;
    }
    vanishLooks(this, this.pos.x, this.pos.z);
    if (this.net) {
      this.goneTo = { x, z };
      this.gone = G.dt;
      this.invulnerable = true;
      return;
    }
    this.cancelAction();
    this.pos.set(x, this.pos.y, z);
    this.vel.set(0, 0, 0);
    this.knock.set(0, 0, 0);
    this.formAgain();
  }

  private formAgain(): void {
    this.forming = BLINK_FORM;
    this.obj.position.x = this.pos.x;
    this.obj.position.z = this.pos.z;
    formLooks(this);
  }

  /** A guest's copy gone in a blink comes back once the host's reports have it where it went. */
  private comeBack(dt: number): void {
    if (!this.goneTo) return;
    this.gone += dt;
    if (!copyBack(this, this.goneTo, this.gone)) return;
    this.goneTo = null;
    this.gone = 0;
    this.invulnerable = false;
    this.formAgain();
  }

  /** Carried before `by`'s charge along `way` (its length 1) for `seconds`, dazed meanwhile (combat/damage
   *  `carryEnemy`), then let go as the charge stops: thrown on ahead, or, an elite or a boss, shoved on. A training
   *  dummy stands its ground. */
  carry(by: Player, way: XZ, seconds: number): void {
    if (!this.alive || this.def.dummy) return;
    this.carried = { by, way: { x: way.x, z: way.z }, until: G.time + seconds, dash: by.dash };
    this.tossed = null;
    this.knock.set(0, 0, 0);
    this.daze(seconds);
  }

  /** Thrown through the air at `vx`, `vz` and `vy` (m/s), and dazed where it lands (enemyAI's `toss`, played on every
   *  game: a co-op guest's copy rises and falls as the host's reports carry it on). */
  toss(vx: number, vz: number, vy: number): void {
    // (a copy its own game carried throws itself as the host does: the host's throw of it comes after)
    if (!this.alive || (this.net && (this.carried || this.ownFor >= 0))) return;
    this.carried = null;
    this.tossed = tossOf(vx, vz, vy);
    this.cancelAction();
  }

  /** Carried before a charge or flying off it: placed by it alone, thinking of nothing. */
  private updateCarried(dt: number, t: number, frozen: boolean): boolean {
    const c = this.carried;
    if (c && !carrying(c)) this.letGo(c);
    else if (c) {
      placeBefore(this.pos, this.radius, c);
      this.keepInWorld();
      this.facing = Math.atan2(c.by.pos.x - this.pos.x, c.by.pos.z - this.pos.z);
    }
    if (this.tossed) this.fly(dt, true);
    this.vel.set(0, 0, 0);
    this.stepPhase(dt);
    this.animate(dt, t, 0);
    return this.updateLooks(dt, t, frozen);
  }

  /**
   * A copy its own hero's charge swept up, placed by its own game as it shows the hit (the host's reports come as
   * late as they do: by them it rode the charge inside him): carried, thrown on as the host throws it (an elite or a
   * boss held where it was let go), and held where it landed until the reports have it there too, then eased onto
   * them (`handOff`, `HAND_OFF`). Whether it placed it this frame.
   */
  private placedOwn(dt: number): boolean {
    const c = this.carried;
    if (c && carrying(c)) {
      placeBefore(this.pos, this.radius, c);
      return true;
    }
    if (c) {
      this.carried = null;
      this.ownFor = 0;
      const { vx, vz, vy } = throwOf(this.pos, this.radius, c);
      if (!this.hero && !this.boss) this.tossed = tossOf(vx, vz, vy);
    }
    if (this.ownFor < 0) return false;
    this.ownFor += dt;
    if (this.tossed) {
      this.fly(dt, true);
      return true;
    }
    const n = this.net!;
    if (Math.hypot(n.x - this.pos.x, n.z - this.pos.z) > HAND_OFF.near && this.ownFor < HAND_OFF.longest) return true;
    this.ownFor = -1;
    this.handOff = true;
    return true;
  }

  /** Let go of as its charge stops: thrown on ahead (on every game), or, an elite or a boss, shoved on and dazed. */
  private letGo(c: Carry): void {
    this.carried = null;
    if (this.hero || this.boss) {
      this.knock.set(c.way.x * CARRY.shove, 0, c.way.z * CARRY.shove);
      this.daze(CARRY.daze);
      return;
    }
    const { vx, vz, vy } = throwOf(this.pos, this.radius, c);
    fx('toss', this.id, vx, vz, vy);
  }

  /** On through the air by `dt` (along the ground too where it `moves`: a guest's copy is carried on by the host's
   *  reports), and as it lands, dazed and skidding on. */
  private fly(dt: number, moves: boolean): void {
    const f = this.tossed!;
    if (moves) {
      this.pos.x += f.vx * dt;
      this.pos.z += f.vz * dt;
      this.keepInWorld();
    }
    if (!flown(f, dt)) return;
    this.tossed = null;
    if (!moves) return;
    this.knock.set(f.vx * CARRY.skid, 0, f.vz * CARRY.skid);
    this.daze(CARRY.daze);
  }

  tickAction(dt: number): void {
    const a = this.action;
    if (!a) return;
    a.t += dt;
    for (const ev of a.events) if (!ev.done && a.t >= ev.at) { ev.done = true; ev.fn(); if (!this.alive) return; }
    if (this.action === a && a.t >= a.dur) this.action = null;
  }

  // --- helpers used by AI ----------------------------------------------------------
  /** Where the target is, from here (the AI only runs while it has one). */
  toPlayer(): { dx: number; dz: number; dist: number } {
    const p = this.target?.pos ?? this.pos;
    const dx = p.x - this.pos.x, dz = p.z - this.pos.z;
    return { dx, dz, dist: Math.hypot(dx, dz) };
  }

  /** Whether `by`'s shot (none: no hero's known) strikes it: any does a foe (a rival, only the other side's). */
  struckBy(_by?: Player): boolean { return true; }

  /** Whether it stands in for a partner in a co-op run (friendly fire, game/friendlyFire.ts): his own hero's skills
   *  meet it, but nothing counts it, aims at it or goes round it as a foe */
  get ally(): boolean { return false; }

  faceTo(x: number, z: number): void { this.targetFacing = Math.atan2(x - this.pos.x, z - this.pos.z); }

  inFront(x: number, z: number, arc = 1.2): boolean {
    const a = Math.atan2(x - this.pos.x, z - this.pos.z);
    const d = Math.abs(((a - this.facing + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI);
    return d < arc;
  }

  /** Kept in the world's walls and off its props: never while the hero is in a house's room, whose walls and furniture
   *  they are then while the lobby's foes stand in the village's frame (kept in them, the yard's dummies were shoved
   *  into the room's corner, by the fountain, and left there: `lab houses`). */
  private keepInWorld(): void {
    if (G.arena.room) return;
    // (a big one breaks the breakable props it walks into, before it's kept off them: from the owner, "Big enemies
    // should break it by simply walking over it")
    trampleProps(this.pos.x, this.pos.z, this.radius);
    resolveWorld(this.pos, this.radius);
  }

  /** Shared status-timer and AI steering tick used by both Bulwark WASM and fallback JS integration. */
  private tickTimers(dt: number): { frozen: boolean; dazed: boolean; rooted: boolean } {
    this.hitT = Math.max(0, this.hitT - dt * 4);
    this.chill = Math.max(0, this.chill - dt);
    this.burning = Math.max(0, this.burning - dt);
    const frozen = this.frozen > 0, dazed = this.dazed > 0, rooted = this.rooted > 0;
    if (frozen) this.frozen = Math.max(0, this.frozen - dt);
    if (dazed) this.dazed = Math.max(0, this.dazed - dt);
    if (rooted) this.rooted = Math.max(0, this.rooted - dt);
    this.ducked = Math.max(0, this.ducked - dt);
    this.forming = Math.max(0, this.forming - dt);
    this.weak = Math.max(0, this.weak - dt);
    this.desired.set(0, 0, 0);
    this.targetFacing = this.facing;
    return { frozen, dazed, rooted };
  }

  private tickAi(dt: number, t: number, frozen: boolean, dazed: boolean, allowWasmFlow: boolean): void {
    if (this.lure && (this.lure.until <= t || !lures.includes(this.lure))) this.lure = null;
    if (frozen || dazed || this.ducked > 0 || !this.pickTarget()) return;
    if (allowWasmFlow && this.pooled && !this.action && !this.lure && this.target !== null) {
      const ai = this.def.ai;
      if (ai === 'melee' || ai === 'slam') {
        // Respect throw range (Cinder Brute 7-16 m, Barkhide Hulk 6-15 m) so slam throwers always run full AI in range.
        const minRange = this.def.throws
          ? Math.max(16.5, this.def.range + this.target.radius + 2.0)
          : Math.max(12.0, this.def.range + this.target.radius + 2.0);
        const dx = this.target.pos.x - this.pos.x;
        const dz = this.target.pos.z - this.pos.z;
        if (dx * dx + dz * dz > minRange * minRange && wasmFlowMatches(this)) {
          // Let Rust WASM steer directly from the matching O(1) flow field when outside engagement / throw reach.
          this.wasmFlowSteer = true;
          this.desired.copy(this.vel);
          this.faceTo(this.target.pos.x, this.target.pos.z);
          this.tickAction(dt);
          this.cd -= dt;
          return;
        }
      }
    }
    if (this.lure && !this.def.ignoresLures) {
      lured(this, this.lure);
    } else {
      AI[this.def.ai](this, dt);
    }
    this.tickAction(dt);
    this.cd -= dt;
  }

  /** Phase 1 of the Rust WASM SoA tick: timers + AI decisions only (movement/collision/separation runs in WASM).
   *  Returns `'wasm'` if this foe should be finished after the WASM step, `'done'` if already finished, or `'remove'` if dead. */
  updatePreWasm(
    dt: number,
    coreFast = false,
    flowSlot = -1,
    flowTrample = false,
    flowMaxR = -1,
  ): 'wasm' | 'done' | 'remove' {
    const t = G.time;
    this.wasmFlowSteer = false;
    this.swarmFastPath = false;
    if (this.deadT >= 0) return this.updateDeath(dt) ? 'done' : 'remove';
    if (this.standIn || this.boss || this.guard || this.spawning > 0 || this.net || this.carried || this.tossed) {
      return this.update(dt) ? 'done' : 'remove';
    }
    // Zero-overhead fast path for healthy distant flow-steered swarming foes: Rust handles flow steering, target yaw,
    // integration, separation, ground-Y damp, frustum culling, and direct GPU instance packing in one pass.
    if (
      coreFast && flowSlot >= 0 && this.pooled && !this.rig && !this.action && !this.lure && !this.def.evade
      && this.hitT === 0 && this.chill === 0 && this.burning === 0 && this.frozen === 0
      && this.dazed === 0 && this.rooted === 0 && this.ducked === 0 && this.forming === 0
      && this.weak === 0 && this.fxFrozen < 0.001 && this.fxChar === 0 && this.fxDissolve === 0
      && (this.def.ai === 'melee' || this.def.ai === 'slam')
      && (this.radius >= TRAMPLES_FROM) === flowTrample && this.radius <= flowMaxR
    ) {
      const target = (this.target && this.target.active && G.players.length <= 1) ? this.target : this.pickTarget();
      if (target && target.slot === flowSlot) {
        const meleeRange = this.def.range + target.radius + 2.0;
        // Throwers only need JS AI at throw distance when their cooldown is actually ready (cd <= dt); while on
        // cooldown they purely follow the flow field and stay on the zero-overhead SwarmCore fast path.
        const minRange = (this.def.throws && this.cd <= dt)
          ? Math.max(16.5, meleeRange)
          : Math.max(8.0, meleeRange);
        const dx = target.pos.x - this.pos.x;
        const dz = target.pos.z - this.pos.z;
        if (dx * dx + dz * dz > minRange * minRange) {
          this.wasmFlowSteer = true;
          this.swarmFastPath = true;
          this.cd -= dt;
          return 'wasm';
        }
      }
    }
    const { frozen, dazed } = this.tickTimers(dt);
    this.tickAi(dt, t, frozen, dazed, true);
    return 'wasm';
  }

  /** Phase 3 of the Rust WASM SoA tick: animate/pack GPU swarm instance + updateLooks after WASM moved & separated. */
  updatePostWasm(dt: number, coreActive = false): void {
    const t = G.time;
    const of = this.swarmOutFlags;
    if (coreActive && this.pooled && !this.rig && !this.corpse && this.alive && this.deadT < 0 && this.spawning <= 0 && !this.tossed) {
      const packed = (of & SC_OUT_PACKED) !== 0;
      const inFrustum = (of & SC_OUT_IN_VIEW) !== 0;
      if (packed || !inFrustum) {
        this.inSwarm = true;
        if ((of & SC_OUT_HIT_PROP) !== 0 && !G.arena.room) trampleProps(this.pos.x, this.pos.z, this.radius);
        if (inFrustum && this.hero && this.auraColor !== null) {
          pushSwarmAura(this.pos.x, this.swarmY, this.pos.z, this.radius, t + this.phase, this.auraColor, 0.5 + Math.sin(t * 4) * 0.2);
        }
        if (!this.swarmFastPath || this.hero || this.life < this.maxLife) {
          const frozen = this.frozen > 0;
          if (!frozen) this.frozenAt = t;
          this.updateLooks(dt, t, frozen);
        }
        return;
      }
    }
    const frozen = this.frozen > 0;
    if (this.radius >= TRAMPLES_FROM && !G.arena.room && (!coreActive || (of & SC_OUT_HIT_PROP) !== 0)) {
      trampleProps(this.pos.x, this.pos.z, this.radius);
    }
    const speedK = Math.hypot(this.vel.x, this.vel.z) / Math.max(this.speed, 1e-3);
    this.animate(frozen && !this.meter ? 0 : dt, frozen ? this.frozenAt : t, Math.min(1, speedK));
    if (!frozen) this.frozenAt = t;
    this.updateLooks(dt, t, frozen);
  }

  // --- update ------------------------------------------------------------------
  /** Fallback JS simulation step (used for bespoke non-WASM states, co-op guests, training/rooms, and headless Node). */
  update(dt: number): boolean {
    const t = G.time;
    if (this.deadT >= 0) return this.updateDeath(dt);

    if (this.spawning > 0) {
      this.spawning = Math.max(0, this.spawning - dt);
      const k = 1 - this.spawning / RISE_TIME;
      const riseY = -this.height * (1 - k) ** 2;
      if (this.pooled && !this.rig) {
        this.swarmY = riseY;
      } else {
        this.obj.position.y = riseY;
      }
      if (G.enemies.length < 150 && Math.random() < 0.6) particles.glow.spawn({
        x: this.pos.x + rand(-0.6, 0.6), y: 0.1, z: this.pos.z + rand(-0.6, 0.6), vy: rand(1, 3),
        life: 0.6, size: 0.4, sizeEnd: 0.05, color: col(0xb050ff, 2.5), colorEnd: col(0x400080, 0.5),
      });
      if (this.spawning === 0) this.invulnerable = false;
      this.animate(dt, t, 0);
      return true;
    }

    const { frozen, dazed, rooted } = this.tickTimers(dt);
    if (this.net) return this.updateCopy(dt, t, frozen);
    if (this.carried || this.tossed) return this.updateCarried(dt, t, frozen);
    this.tickAi(dt, t, frozen, dazed, false);

    const slow = this.chill > 0 ? 0.6 : 1;
    const accel = frozen ? 0 : 10;
    this.vel.x = damp(this.vel.x, this.desired.x * slow, accel, dt);
    this.vel.z = damp(this.vel.z, this.desired.z * slow, accel, dt);
    if (frozen) this.vel.set(0, 0, 0);
    // (vines hold its feet: nothing it does and no blow moves it)
    if (rooted) { this.vel.set(0, 0, 0); this.knock.set(0, 0, 0); }
    this.pos.x += (this.vel.x + this.knock.x) * dt;
    this.pos.z += (this.vel.z + this.knock.z) * dt;
    this.knock.multiplyScalar(Math.exp(-dt * 6));
    this.keepInWorld();

    if (!frozen) this.facing = this.def.turn ? turnAtMost(this.facing, this.targetFacing, this.def.turn * dt) : angleDamp(this.facing, this.targetFacing, this.action ? 6 : 9, dt);
    const speedK = Math.hypot(this.vel.x, this.vel.z) / Math.max(this.speed, 1e-3);
    this.stepPhase(dt);
    // Frozen enemies hold their pose. A practice dummy's mechanical spring still moves.
    this.animate(frozen && !this.meter ? 0 : dt, frozen ? this.frozenAt : t, Math.min(1, speedK));
    if (!frozen) this.frozenAt = t;
    return this.updateLooks(dt, t, frozen);
  }

  /** Go for the nearest player in the fight, switching only to one clearly nearer (no dithering between two). */
  private pickTarget(): Player | null {
    const t = this.target, near = nearestPlayer(this.pos.x, this.pos.z);
    const d = (p: Player) => Math.hypot(p.pos.x - this.pos.x, p.pos.z - this.pos.z);
    if (!t || !t.active || (near && near !== t && d(near) < d(t) * 0.7)) this.target = near;
    return this.target;
  }

  /**
   * A co-op guest's copy: it is where the host's reports have it at the moment shown (read between
   * them, net/timeline), plays the action the host reports, and never thinks for itself.
   */
  private updateCopy(dt: number, t: number, frozen: boolean): boolean {
    const n = this.net!;
    if (!this.placedOwn(dt)) {
      this.pos.x = n.x;
      this.pos.z = n.z;
    }
    this.comeBack(dt);
    // (thrown by the host, as its `toss` tells every game: risen and fallen here, carried on by its reports)
    if (this.tossed && this.ownFor < 0) this.fly(dt, false);
    this.vel.set(n.vx, 0, n.vz);
    this.facing = n.f;
    const a = this.action;
    if (a) { a.t += dt; if (a.t >= a.dur) this.action = null; }
    this.stepPhase(dt);
    this.animate(frozen ? 0 : dt, frozen ? this.frozenAt : t, Math.min(1, Math.hypot(this.vel.x, this.vel.z) / Math.max(this.speed, 1e-3)));
    if (!frozen) this.frozenAt = t;
    return this.updateLooks(dt, t, frozen);
  }

  /** Projection uniforms are shared by the initial spawn and the later combat updates. */
  private applyProjection(): void {
    this.model.kit.u.uDissolve.value = Math.max(0.28, this.model.kit.u.uDissolve.value);
    this.model.kit.u.uEdge.value.set(0x67edff).multiplyScalar(0.18);
  }

  private updateLooks(dt: number, t: number, frozen: boolean): boolean {
    if (this.pooled && !this.rig) {
      // Pure data-only ECS swarm looks: zero kit.u uniform writes, lazy HP bar only when damaged inside 32-bar cap.
      if (this.def.evade) this.fxDissolve = this.goneTo ? 1 : this.forming / BLINK_FORM;
      this.fxFrozen = damp(this.fxFrozen, frozen ? 1 : this.chill > 0 ? 0.35 : 0, 10, dt);
      if (this.burning > 0 && dt > 0) {
        this.fxChar = Math.min(1, this.fxChar + dt * 0.8);
        if (G.enemies.length < 150) burnFlames(this, dt);
      }
      if (this.dazed > 0 && G.enemies.length < 150) dazedStars(this.pos.x, this.swarmY + this.overHead + 0.25, this.pos.z, t, this.dazed);
      if (this.hero) {
        if (!this.bar) this.createBar();
        if (this.bar && (!this.barComposed || this.life !== this.barPaintedLife)) this.paintBar();
      } else if (this.life < this.maxLife) {
        if (!this.bar && swarmBarsThisFrame < 32) this.createBar();
        if (this.bar) this.paintBar();
      }
      return true;
    }
    const projection = this.training && this.type !== 'dummy';
    if (this.def.evade) this.model.kit.u.uDissolve.value = this.goneTo ? 1 : this.forming / BLINK_FORM;
    if (projection) this.applyProjection();
    this.model.kit.u.uFrozen.value = damp(this.model.kit.u.uFrozen.value, frozen ? 1 : projection ? 0.35 : this.chill > 0 ? 0.35 : 0, 10, dt);
    this.model.kit.u.uHit.value = this.hitT;
    this.fxFrozen = this.model.kit.u.uFrozen.value;
    this.fxDissolve = this.model.kit.u.uDissolve.value;
    this.fxChar = this.model.kit.u.uChar.value;
    if (this.burning > 0 && dt > 0) burnFlames(this, dt);
    if (this.dazed > 0) dazedStars(this.pos.x, this.obj.position.y + this.overHead + 0.25, this.pos.z, t, this.dazed);
    // Pooled foes skip createBar() at spawn; create it lazily if promoted to a live rig before taking damage.
    if (!this.bar && !this.def.dummy && (!this.boss || this.guard) && (this.hero || this.guard || this.life < this.maxLife)) {
      this.createBar();
    }
    this.paintBar();
    this.meter?.update();
    if (this.aura && this.auraMat) { this.aura.rotation.y += dt; this.auraMat.opacity = (0.5 + Math.sin(t * 4) * 0.2) * (this.guard ? 0.45 : 1); }
    weakLooks(this);
    if (this.def.bossKit && dt > 0) bossFrame(this, dt);
    return true;
  }

  /** The walk cycle moved on by the frame (setting off from standing, it starts with the first stride: `LegIK.setOff`). */
  private stepPhase(dt: number): void {
    const speedSq = this.vel.x * this.vel.x + this.vel.z * this.vel.z;
    if (speedSq < 1e-8) return;
    const speed = Math.sqrt(speedSq);
    const gait = speed * gaitRate(speed, this.unitLegLen) * (this.def.gait ?? 2.3) / 2.3;
    if (this.inSwarm || !this.hasRig) {
      this.phase += dt * gait;
      return;
    }
    const legs = this.crowdBodyRef() ?? (this.model.joints?.root.userData.legs as LegIK | undefined);
    this.phase = (legs?.setOff(this.phase) ?? this.phase) + dt * gait * (legs?.cadence ?? 1);
  }

  private crowdBodyRef(): CrowdBody | null | undefined {
    return this.rig ? this.rig.posedBy : this.posedBy;
  }

  animate(dt: number, t: number, move: number): void {
    const cam = G.camera.position;
    const ground = groundHeight(this.pos.x, this.pos.z);
    const curY = this.inSwarm || !this.hasRig ? this.swarmY : this.obj.position.y;
    const camDist = Math.hypot(cam.x - this.pos.x, cam.y - curY, cam.z - this.pos.z);

    if (this.pooled) {
      const wantsLive = this.corpse !== null || (!this.spawning && this.alive && this.deadT < 0 && (
        isFeaturedLive(this.id) || !!this.tossed || !!this.goneTo || this.forming > 0 || this.ducked > 0
      ));
      if (!wantsLive || !this.ensureRig()) {
        if (this.rig) {
          this.swarmY = this.rig.obj.position.y;
          this.dropRig();
        }
        this.inSwarm = true;
        if (!this.spawning) {
          this.swarmY = damp(this.swarmY, ground, 12, G.dt);
        }
        if (!inView(this.pos.x, this.swarmY + this.height * 0.5, this.pos.z, Math.max(this.height, this.hero ? this.radius * 1.7 : 0))) return;
        const actionKind = this.action
          ? (this.action.name === 'attack' ? 1 : this.action.name === 'slam' ? 2 : this.action.name === 'throw' ? 3 : 0)
          : 0;
        const attackT = actionKind > 0 && this.action
          ? Math.min(1, this.action.t / Math.max(0.01, this.action.dur))
          : -1;
        pushSwarmFoe(
          this.type,
          this.pos.x,
          this.swarmY,
          this.pos.z,
          this.facing,
          this.unitScale,
          this.phase,
          move,
          attackT,
          t,
          this.fxDissolve,
          this.fxFrozen,
          this.fxChar,
          this.hitT,
          actionKind,
          this.id,
        );
        if (this.hero && this.auraColor !== null && this.alive) {
          pushSwarmAura(this.pos.x, this.swarmY, this.pos.z, this.radius, t + this.phase, this.auraColor, 0.5 + Math.sin(t * 4) * 0.2);
        }
        return;
      }
      // Borrowed live pooled rig: fall through to standard live LegIK + pose_crowd path.
    }

    this.obj.position.x = this.pos.x;
    this.obj.position.z = this.pos.z;
    if (this.tossed) this.obj.position.y = ground + this.tossed.y;
    else if (!this.spawning) {
      // (ducked, drawn down into the ground but for its top: entities/evade.ts)
      this.obj.position.y = damp(this.obj.position.y + this.sunk, ground, 12, G.dt);
      this.sunk = duckDepth(this.ducked, this.duckFor) * Math.max(0, this.height - (this.def.evade?.top ?? this.height));
      this.obj.position.y -= this.sunk;
    }
    if (this.rig) {
      this.swarmY = this.rig.obj.position.y;
      if (this.pooled && this.hero && this.auraColor !== null && this.alive
        && inView(this.pos.x, this.swarmY + 0.05, this.pos.z, this.radius * 1.7)) {
        pushSwarmAura(this.pos.x, this.swarmY, this.pos.z, this.radius, t + this.phase, this.auraColor, 0.5 + Math.sin(t * 4) * 0.2);
      }
    }
    // (thrown, tipped back about its own side as it flies: turned first, then tipped)
    this.model.root.rotation.set(this.tossed ? tipOf(this.tossed) : 0, this.facing, 0, 'YXZ');
    // (from afar its body drawn from fewer triangles, as a hero's: models/farDetail.ts)
    crowdFar(this.rig ? this.rig.crowdBody : this, camDist);
    // the leg IK only where its feet are seen: in view and (on Low) near the player
    const legs = this.model.joints?.root.userData.legs as LegIK | undefined;
    const q = QUALITY[qualityLevel()];
    if (legs || q.poseEvery > 1) {
      const h = this.height, me = G.player, range = q.ikRange;
      this.seenNear = inView(this.pos.x, this.obj.position.y + h * 0.5, this.pos.z, h)
        && (range === Infinity || !me || (me.pos.x - this.pos.x) ** 2 + (me.pos.z - this.pos.z) ** 2 < range * range);
      if (legs) legs.active = this.seenNear;
    }
    // (Very low: a living foe out of view or past the IK's range posed one frame in `poseEvery`, the time between given
    // to that one; its place and facing above every frame. Its turn counted from its own, so the foes take turns)
    this.poseOwed += dt;
    if (q.poseEvery > 1 && this.alive && !this.tossed && !this.spawning && !this.seenNear && ++this.poseTurn % q.poseEvery) return;
    if (!FOE_POSES.on && !this.boss && this.alive) return;
    if (CROWD_POSE_BUDGET.on && G.enemies.length >= CROWD_POSE_BUDGET.from && this.alive && !this.boss
      && !this.tossed && !this.spawning && this.deadT < 0 && camDist > CROWD_POSE_BUDGET.near && this.posedBy) {
      const step = 1 / CROWD_POSE_BUDGET.hz;
      this.poseCadence += dt;
      if (this.poseCadence < step) return;
      this.poseCadence = Math.min(this.poseCadence - step, step);
    } else {
      this.poseCadence = 1 / CROWD_POSE_BUDGET.hz;
    }
    dt = this.poseOwed;
    this.poseOwed = 0;
    const st: AnimState = {
      t, dt, phase: this.phase, move,
      // (from the data, so a co-op guest's copy has it too)
      action: this.action ? { name: this.action.name, t: Math.min(1, this.action.t / this.action.dur), hit: this.hitShare(this.action.name) } : null,
      hit: this.hitT, dead: this.deadT >= 0 ? Math.min(1, this.deadT / 0.8) : -1, boss: bossLook(this),
    };
    const body = this.crowdBody();
    if (body) {
      // (its look at its target is its program's last lines: `lookAt` in models/pose/humanoid.ts)
      const inputs = body.inputs;
      writePoseInputs(st, inputs);
      const target = this.model.joints && !this.def.dummy ? this.lookTarget() : null;
      writeLookInputs(inputs, this.model.root.scale.x, _lookFrom, this.facing, target);
      body.pose(this.seenNear);
      this.model.look!(st, body.outputs);
      return;
    }
    this.model.animate(st);
    this.lookAtTarget(dt);
  }

  /** Its body in the engine's crowd, joined as it's first posed in the engine (none: posed in script). */
  private crowdBody(): CrowdBody | null {
    if (this.rig) {
      if (this.rig.posedBy !== undefined) return this.rig.posedBy;
      const joined = joinPoseCrowd(this.rig.model, this.type);
      if (joined === 'later') return null;
      this.rig.posedBy = joined;
      return joined;
    }
    if (this.posedBy !== undefined) return this.posedBy;
    const joined = joinPoseCrowd(this.model, this.type);
    if (joined === 'later') return null;
    this.posedBy = joined;
    return joined;
  }

  /** Its body let go by the engine's crowd: posed in script from here (its ragdoll's, its last pose as it stands). */
  private leavePoseCrowd(): void {
    if (this.rig) {
      this.rig.posedBy?.drop();
      this.rig.posedBy = null;
      return;
    }
    if (this.pooled) return;
    this.posedBy?.drop();
    this.posedBy = null;
  }

  /** the head follows its target (the players in the fight, for a co-op guest's copy too) */
  /** the share of action `name` its blow lands at: a throw's own windup (`EnemyDef.throws`), else the data's */
  private hitShare(name: string): number {
    // (a boss's telegraphed attack: its warning's share, entities/bossKit.ts)
    const told = telegraphShare(this, name);
    if (told !== null) return told;
    const w = name === 'throw' && this.def.throws ? this.def.throws : this.def;
    return w.windup / Math.max(0.01, w.windup + w.recover);
  }

  private lookAtTarget(dt: number): void {
    const j = this.model.joints;
    if (!j || this.def.dummy) return;
    const look = this.look ??= new LookAt(j);
    const target = this.lookTarget();
    look.update(dt, _lookFrom, this.facing, target);
  }

  /** Where it looks from (`_lookFrom`, set) and at: its lure where it has one, else its target or the nearest
   *  player; none while it rises or lies dead. */
  private lookTarget(): Vec3 | null {
    const p = this.deadT >= 0 || this.spawning ? null : this.target ?? nearestPlayer(this.pos.x, this.pos.z), l = this.lure;
    _lookFrom.set(this.pos.x, this.obj.position.y, this.pos.z);
    if (l && p) _lookAt.set(l.pos.x, groundHeight(l.pos.x, l.pos.z) + 1.5, l.pos.z);
    else if (p) _lookAt.set(p.pos.x, p.obj.position.y + 1.5, p.pos.z);
    return p ? _lookAt : null;
  }

  takeDamage(amount: number, info: DamageInfo = {}): number {
    if (!this.alive) return 0;
    const before = this.life;
    // (a foe that falls in so many hits, whatever each deals: each takes its share of its most life)
    if (this.def.hits && amount > 0) amount = this.maxLife / this.def.hits + 1e-6;
    if (!this.meter) this.life -= amount;
    // (a boss sharing its life: its partner's follows it, entities/bossKit.ts)
    if (this.def.shares && !this.meter) shareHit(this, amount);
    hitFlash(this, G.time);
    if (info.by) this.killer = info.by;
    if (info.chill) this.chill = Math.max(this.chill, info.chill);
    if (info.freeze) this.frozen = Math.max(this.frozen, info.freeze * (1 - (this.def.freezeResist || 0)));
    // (a killing blow throws the body by its fling alone: its knock on top threw a charge's kills twice as far)
    if (info.knock && info.from && (this.life > 0 || this.meter)) {
      const k = info.knock * (1 - (this.def.knockbackResist || 0));
      const dx = this.pos.x - info.from.x, dz = this.pos.z - info.from.z, d = Math.hypot(dx, dz) || 1;
      this.knock.x += (dx / d) * k; this.knock.z += (dz / d) * k;
    }
    if (this.meter) {
      if (amount > 0) {
        const source = info.from ?? info.by?.pos ?? this.pos;
        this.model.impact?.(info.flight?.x ?? this.pos.x - source.x, info.flight?.z ?? this.pos.z - source.z);
      }
      this.meter.record(amount);
      emit('dummyHit');
      debris({ x: this.pos.x, y: this.height * 0.6, z: this.pos.z }, { count: 3, color: 0xc9a54e, speed: 3, size: 0.07, life: 0.7 });
    } else if (this.life <= 0) {
      this.die(info.fling ?? flingOf(this, amount - before, info.type ?? 'physical', this.frozen > 0, info.from ?? info.by?.pos, info.blow));
    } else if (this.def.bossKit && !this.net) {
      // (its phase follows its life: entities/bossKit.ts)
      checkPhase(this, amount);
    }
    return amount;
  }

  /** Killed: its body thrown by `fling` (a co-op guest's copy told of a kill elsewhere has none: it drops). */
  die(fling: Fling = flingOf(this, 0, 'physical', this.frozen > 0)): void {
    this.alive = false;
    this.life = 0;
    this.deadT = 0;
    const curY = this.inSwarm || !this.hasRig ? this.swarmY : this.obj.position.y;
    const seen = inView(this.pos.x, curY + this.height * 0.5, this.pos.z, this.height);
    // Visible kills ALWAYS get a full 16-point Verlet Corpse ragdoll up to MAX_LIVE_CORPSES (bosses/guards always).
    // Only off-screen kills (where Verlet physics cannot be seen) or overflow past MAX_LIVE_CORPSES use the
    // 1-point ballistic corpse, which follows the same fling trajectory and lie/dissolve timing.
    const wantsBallistic = this.pooled && canSwarmKind(this.type) && (!seen || liveCorpses >= MAX_LIVE_CORPSES);
    const hadRig = this.rig !== null;
    const useBallistic = wantsBallistic || (this.pooled && !this.ensureRig('urgent'));
    if (this.pooled) {
      if (useBallistic) {
        if (this.rig) {
          this.swarmY = this.rig.obj.position.y;
          this.dropRig();
        }
        this.inSwarm = true;
      } else {
        this.inSwarm = false;
        if (!hadRig && this.rig) {
          this.rig.obj.position.set(this.pos.x, this.swarmY, this.pos.z);
          this.rig.model.root.rotation.set(0, this.facing, 0, 'YXZ');
          const moveK = Math.min(1, Math.hypot(this.vel.x, this.vel.z) / Math.max(this.speed, 1e-3));
          this.rig.model.animate({
            t: G.time, dt: 0, phase: this.phase, move: moveK,
            action: this.action ? { name: this.action.name, t: Math.min(1, this.action.t / this.action.dur), hit: this.hitShare(this.action.name) } : null,
            hit: this.hitT, dead: -1,
          });
          this.rig.obj.updateMatrixWorld(true);
        }
      }
    }
    this.carried = null;
    this.tossed = null;
    this.ownFor = -1;
    this.cancelAction();
    for (const fn of this.onDeath.splice(0)) fn();

    removeLabel(this.bar);
    this.bar = null;
    this.barComposed = null;
    const c = this.auraColor ?? 0x7dffd0;
    const center = new Vec3(this.pos.x, this.height * 0.5, this.pos.z);
    if (this.boss || G.enemies.length < 100 || deathBurstsThisFrame < 8) {
      deathBurstsThisFrame++;
      burst(center, { count: this.boss ? 120 : 26, color: c, speed: this.boss ? 9 : 5, up: 3, life: 0.9, size: 0.3 });
      smokePuff(this.pos, { count: this.boss ? 20 : 5, size: this.radius * 1.5, sizeEnd: this.radius * 3 });
      if (this.boss) flash({ color: this.def.accent ?? 0xb070ff, intensity: 80, distance: 20, life: 1.2, pos: center });
      sfx.enemyDie();
    }
    this.fling = fling;
    this.leavePoseCrowd();
    if (useBallistic) {
      // 1-point ballistic throw matching Ragdoll fling velocity, ground slide, lie duration, and dissolve timing.
      if (fling.style === 'frozen') this.fxFrozen = 1;
      const turn = Math.max(-7, Math.min(7, (fling.oz * fling.vx - fling.ox * fling.vz) * 0.6));
      this.swarmCorpse = {
        vx: (this.vel.x + this.knock.x + fling.vx) * BALLISTIC_FLING_SCALE,
        vy: Math.max(0, fling.vy * BALLISTIC_FLING_SCALE),
        vz: (this.vel.z + this.knock.z + fling.vz) * BALLISTIC_FLING_SCALE,
        spin: turn,
        still: 0,
        fadeAt: -1,
        fadeDur: BALLISTIC_FADE,
        shattered: false,
        style: fling.style,
      };
      emit('enemyKilled', this);
      return;
    }
    // (its ring fades as it lies: a material of its own from here)
    if (this.auraShared && this.auraMat && this.aura) {
      this.auraMat = this.auraMat.clone();
      this.aura.material = this.auraMat;
      this.auraShared = false;
    }
    this.corpse = new Corpse(this, fling);
    liveCorpses++;
    emit('enemyKilled', this);
  }

  /** Its body falling, lying and dissolving (entities/corpse.ts); false once it's gone. */
  updateDeath(dt: number): boolean {
    this.deadT += dt;
    const bc = this.swarmCorpse;
    if (bc) {
      const drag = Math.max(0, 1 - BALLISTIC_DRAG * dt);
      bc.vx *= drag;
      bc.vz *= drag;
      bc.vy = bc.vy * drag - BALLISTIC_GRAVITY * dt;
      this.pos.x += bc.vx * dt;
      this.pos.z += bc.vz * dt;
      this.swarmY += bc.vy * dt;
      if (!G.arena.room) resolveWorld(this.pos, this.radius);

      const g = groundHeight(this.pos.x, this.pos.z);
      let impact = 0;
      if (this.swarmY <= g) {
        this.swarmY = g;
        if (bc.vy < 0) impact = -bc.vy;
        if (bc.vy < -0.5) {
          bc.vy = -bc.vy * BALLISTIC_BOUNCE;
        } else {
          bc.vy = 0;
        }
        const sp = Math.hypot(bc.vx, bc.vz);
        if (sp > 1e-4) {
          const decel = (BALLISTIC_GRAVITY * BALLISTIC_GRIP + sp * BALLISTIC_ROLL) * dt;
          const keep = Math.max(0, 1 - decel / sp);
          bc.vx *= keep;
          bc.vz *= keep;
        } else {
          bc.vx = bc.vz = 0;
        }
        bc.spin *= Math.max(0, 1 - 6 * dt);
      }
      this.facing += bc.spin * dt;

      const onFloor = this.swarmY <= g + 0.02;
      if (onFloor && Math.hypot(bc.vx, bc.vz) < BALLISTIC_STILL_SPEED && Math.abs(bc.vy) < BALLISTIC_STILL_SPEED) {
        bc.still += dt;
      } else {
        bc.still = 0;
      }

      if (bc.style === 'burn') {
        this.fxChar = Math.min(1, this.deadT / BALLISTIC_CHAR_IN);
      }
      if (bc.style === 'frozen' && !bc.shattered
        && (impact >= BALLISTIC_SHATTER_AT || bc.still >= BALLISTIC_SHATTER_LYING || this.deadT >= BALLISTIC_SHATTER_LATEST)) {
        bc.shattered = true;
        bc.fadeAt = this.deadT;
        bc.fadeDur = BALLISTIC_SHATTER_FADE;
      }
      if (bc.fadeAt < 0 && (bc.still >= BALLISTIC_LIE || this.deadT >= BALLISTIC_LONGEST)) {
        bc.fadeAt = this.deadT;
        bc.fadeDur = BALLISTIC_FADE;
      }

      const dissolve = bc.fadeAt < 0 ? 0 : Math.min(1, (this.deadT - bc.fadeAt) / bc.fadeDur);
      if (dissolve >= 1) return false;

      if (inView(this.pos.x, this.swarmY + this.height * 0.5, this.pos.z, Math.max(this.height, this.hero ? this.radius * 1.7 : 0))) {
        const frozen = bc.style === 'frozen' ? 1 : this.fxFrozen;
        const char = this.fxChar;
        // Play the model's real baked deathFall animation (`actionKind = 4`) as it lands and lies on the floor.
        const fallT = Math.min(1, this.deadT / 0.65);
        pushSwarmFoe(
          this.type,
          this.pos.x,
          this.swarmY,
          this.pos.z,
          this.facing,
          this.unitScale,
          this.phase,
          0,
          fallT,
          G.time,
          dissolve,
          frozen,
          char,
          0,
          4,
          this.id,
        );
        if (this.hero && this.auraColor !== null) {
          const fade = Math.max(0, 0.6 - this.deadT);
          if (fade > 0.01) pushSwarmAura(this.pos.x, this.swarmY, this.pos.z, this.radius, G.time + this.phase, this.auraColor, fade);
        }
      }
      return true;
    }
    const keep = this.corpse!.update(dt);
    if (this.rig) this.rig.crowdBody.casts = !this.corpse!.fading;
    if (keep && this.pooled && this.hero && this.auraColor !== null) {
      const op = Math.max(0, 0.6 - this.corpse!.t);
      if (op > 0.01) pushSwarmAura(this.pos.x, this.worldY, this.pos.z, this.radius, G.time + this.phase, this.auraColor, op);
    }
    return keep;
  }

  /** whether its body casts a shadow (models/crowd.ts): not as it dissolves */
  get castsShadow(): boolean { return !this.training && !this.corpse?.fading && !this.goneTo; }

  dispose(): void {
    this.disposed = true;
    releaseSwarmCoreSlot(this);
    if (this.corpse) liveCorpses = Math.max(0, liveCorpses - 1);
    removeLabel(this.bar);
    this.bar = null;
    this.barComposed = null;
    if (this.pooled) {
      // Pooled wave foe: detach any active Corpse ragdoll and return pooled rig in O(1).
      this.corpse?.dispose();
      this.dropRig();
      return;
    }
    leaveCrowd(this);
    this.leavePoseCrowd();
    this.corpse?.dispose();
    this.meter?.dispose();
    G.scene.remove(this.obj);
    // model geometry is built per enemy; free it (the aura ring is shared)
    // shared geometry (models/shapes.ts Sculpt) belongs to every enemy of the kind
    this.obj.traverse((o) => { const g = (o as Mesh).geometry; if (g && g !== auraGeo && g !== haloGeo && !g.userData.shared) g.dispose(); });
    this.obj.traverse((o) => { const m = o as SkinnedMesh; if (m.isSkinnedMesh) { m.skeleton.dispose(); (m.material as Material).dispose(); } });   // (skinned meshes own a copy of their material)
    this.model.dispose();
    if (!this.auraShared) this.auraMat?.dispose();
  }
}

/**
 * An elite's aura ring's material, one a colour for every elite (`Enemy.auraShared`): each pulses to the game's clock
 * alike, and each its own, the crypt's 32 elites at wave 36 were 32 materials written again every frame. A boss's,
 * a guard's and a dying elite's are their own (their colour, scale and fade).
 */
const sharedAuras = new Map<number, UnlitMaterial>();
function sharedAura(color: number): UnlitMaterial {
  let material = sharedAuras.get(color);
  if (!material) {
    material = additive(color, 1.6, 0.8);
    sharedAuras.set(color, material);
  }
  return material;
}

const wasmPostList: Enemy[] = [];
const wasmIntegrateSet = new Set<Enemy>();

export function updateEnemies(dt: number): void {
  const list = G.enemies;
  swarmBarsThisFrame = 0;
  deathBurstsThisFrame = 0;
  swarmFrameNum++;
  beginFoeGridBatch(list);
  beginRigPoolFrame();
  beginSwarmFrame();
  const useCore = isSwarmCoreActive();
  setSwarmCoreFrameActive(useCore);
  if (!useCore) {
    selectFeaturedLive(list, (e) => {
      const f = e as Enemy;
      return f.pooled && inView(f.pos.x, f.worldY + f.height * 0.5, f.pos.z, f.height);
    });
  }
  try {
    if (useCore) {
      let sampleR = 0;
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        if (e.alive && e.pooled && !e.boss && !e.guard && (e.def.ai === 'melee' || e.def.ai === 'slam')) {
          sampleR = e.radius;
          break;
        }
      }
      const flow = flowFieldForWasm(sampleR);
      const flowSlot = flow ? flow.slot : -1;
      const flowTrample = flow ? flow.trample : false;
      const flowMaxR = flow ? flow.r : -1;
      const stamp = swarmFrameNum;
      for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i];
        const ox = e.pos.x, oz = e.pos.z;
        const res = e.updatePreWasm(dt, true, flowSlot, flowTrample, flowMaxR);
        if (res === 'remove') {
          releaseSwarmCoreSlot(e);
          if (e.pooled) e.dispose();
          else pendingDispose.push(e);
          list[i] = list[list.length - 1];
          list.pop();
          trackFoeGridRemove();
        } else if (res === 'wasm') {
          e.swarmIntegStamp = stamp;
        } else {
          trackFoeGridStep(ox, oz, e.pos.x, e.pos.z, list);
        }
      }
      if (_frustumAt !== G.time) {
        _frustumAt = G.time;
        _frustum.setFromProjectionMatrix(_pm.multiplyMatrices(G.camera.projectionMatrix, G.camera.matrixWorldInverse));
      }
      const { focusX, focusZ, targetLive, farStart, farEnd } = swarmFocusParams(list.length);
      const stepRes = stepAndPackSwarmCore(
        list, stamp, dt, _frustum, focusX, focusZ, targetLive, farStart, farEnd, wasmFlowMatches,
      );
      if (stepRes) {
        setFeaturedLiveIds(stepRes.featuredIds);
        markWasmSeparated();
        const post = stepRes.postList;
        for (let i = 0; i < post.length; i++) {
          post[i].updatePostWasm(dt, true);
        }
      } else {
        for (let i = 0; i < list.length; i++) {
          if (list[i].swarmIntegStamp === stamp) list[i].updatePostWasm(dt, false);
        }
      }
    } else if (isSwarmWasmActive()) {
      wasmPostList.length = 0;
      wasmIntegrateSet.clear();
      for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i];
        const ox = e.pos.x, oz = e.pos.z;
        const res = e.updatePreWasm(dt, false);
        if (res === 'remove') {
          releaseSwarmCoreSlot(e);
          if (e.pooled) e.dispose();
          else pendingDispose.push(e);
          list[i] = list[list.length - 1];
          list.pop();
          trackFoeGridRemove();
        } else if (res === 'wasm') {
          wasmPostList.push(e);
          wasmIntegrateSet.add(e);
        } else {
          trackFoeGridStep(ox, oz, e.pos.x, e.pos.z, list);
        }
      }
      // Single Bulwark WASM SoA call: flow steering + velocity integration + obstacle/wall resolve + spatial-hash separation.
      stepSwarmWasm(list, wasmIntegrateSet, dt);
      for (let i = 0; i < wasmPostList.length; i++) {
        wasmPostList[i].updatePostWasm(dt, false);
      }
      wasmPostList.length = 0;
      wasmIntegrateSet.clear();
    } else {
      for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i];
        const ox = e.pos.x, oz = e.pos.z;
        if (!e.update(dt)) {
          if (e.pooled) e.dispose();
          else pendingDispose.push(e);
          list[i] = list[list.length - 1];
          list.pop();
          trackFoeGridRemove();
        } else {
          trackFoeGridStep(ox, oz, e.pos.x, e.pos.z, list);
        }
      }
    }
  } finally {
    endSwarmFrame();
    endFoeGridBatch();
  }
  // Spread heavy scene/WASM teardowns across frames for owned-model enemies so mass AoE kills never freeze the main thread.
  for (let d = 0; d < MAX_DISPOSE_PER_FRAME && pendingDispose.length > 0; d++) {
    pendingDispose.pop()!.dispose();
  }
}

export function clearEnemies(): void {
  for (const e of G.enemies) e.dispose();
  G.enemies.length = 0;
  while (pendingDispose.length > 0) pendingDispose.pop()!.dispose();
  releaseAllRigs();
  liveCorpses = 0;
  clearFoeGrid();
  clearSwarm();
  clearSwarmCore();
}
