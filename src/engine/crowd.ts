// The engine's crowd as the page drives it (Bulwark's crowd.rs, its binding web/crowd.rs): bodies posed by their pose
// programs onto their nodes in one call a frame. A body is a rig over some of the shown world's nodes, its root the
// game's to place and turn; each frame the game writes its inputs into the crowd's table and asks for its pose
// (`CrowdBody.pose`), and the stage has every asked body posed after it wrote the frame's moved nodes and before the
// engine places them (`Stage.place`). Each posed joint is taken back into its node as the engine wrote it (no write
// back to the engine: `Node.takeLocal`), for what the page reads of a body (an arrow's hit, a bolt's tip, the outline,
// a ragdoll's start): a frame behind the drawing, as a pose made in the game's update was. Knows no kind of body.
import type { Engine, InitOutput } from './pkg/bulwark';
import { NONE, type Node } from './api/index.ts';

/** a body's flags (crowd.rs's): posed this frame, its legs' IK on */
const POSE = 1;
const LEGS_ON = 2;
/** a node's numbers in the engine: its place, its turn, its size */
const LOCAL = 10;
/** euler orders as the engine numbers them (`Order::from_index`) */
const ORDERS = ['XYZ', 'YXZ', 'ZXY', 'ZYX', 'YZX', 'XZY'];
/** Reused 16-double scratch buffer for `CrowdBody.setOff` matrix uploads. */
const scratchMatrix64 = new Float64Array(16);

/** What a body is made of as it joins the crowd. */
export interface CrowdBodyOf {
  /** its program's numbers, its joints numbered by `nodes`' order */
  program: Float64Array;
  /** its rig's joints, depth first from its root, each under the world shown */
  nodes: readonly Node[];
  /** each node's parent's index among them (-1 the root's) */
  parents: readonly number[];
  /** its named joints' indices (`rigNodes.ts`'s `NAMED` order) */
  named: readonly number[];
  thigh: number;
  shin: number;
  /** its feet's shapes (sole, toe, heel, the left then the right), where it walks */
  feet: readonly number[] | null;
}

/** One body of the crowd: its id, and its rows of the crowd's tables. */
export class CrowdBody {
  private inputRow: Float64Array = new Float64Array(0);
  private outputRow: Float64Array = new Float64Array(0);
  /** the crowd's tables' layout its rows were viewed in (`Crowd.layout`) */
  private viewedIn = -1;
  private dropped = false;
  /** True after `Crowd.pose()` updates this body in WASM until JS pulls its joint locals via `sync()`. */
  stale = false;
  /** Cached `crowd_cadence` value (constant per body after join; avoids a JS->WASM call per foe per frame). */
  private cachedCadence: number | null = null;

  constructor(private readonly crowd: Crowd, readonly id: number, readonly nodes: readonly Node[]) {}

  /** where its inputs are written this frame */
  get inputs(): Float64Array {
    this.viewRows();
    return this.inputRow;
  }

  /** its outputs as its last pose wrote them */
  get outputs(): Float64Array {
    this.viewRows();
    return this.outputRow;
  }

  /** Its rows viewed again where the tables moved: a body added grows them, and the engine's memory with them. */
  private viewRows(): void {
    const crowd = this.crowd;
    if (this.viewedIn === crowd.layout && this.inputRow.buffer === crowd.memory()) return;
    this.inputRow = crowd.row(this.id, 'inputs');
    this.outputRow = crowd.row(this.id, 'outputs');
    this.viewedIn = crowd.layout;
  }

  /** Posed by the engine this frame, its legs' IK on where `legsOn`. */
  pose(legsOn: boolean): void {
    if (!this.dropped) this.crowd.ask(this.id, legsOn);
  }

  /** Its walk cycle setting off from standing, as its legs do it: the phase it starts at. */
  setOff(phase: number): number {
    // (asked first: walking, its phase is given back as it is, and the root's matrix made and copied over for it every
    // frame of every foe was 1.4 ms of a frame with the CPU slowed 4 times at three times wave 36)
    if (this.dropped || !this.crowd.engine.crowd_may_set_off(this.id)) return phase;
    const root = this.nodes[0];
    root.updateWorldMatrix(true, false);
    const e = root.matrixWorld.elements;
    for (let i = 0; i < 16; i++) scratchMatrix64[i] = e[i];
    return this.crowd.engine.crowd_set_off(this.id, phase, scratchMatrix64);
  }

  /** how fast its legs step against its cycle */
  get cadence(): number {
    if (this.dropped) return 1;
    if (this.cachedCadence === null) this.cachedCadence = this.crowd.engine.crowd_cadence(this.id);
    return this.cachedCadence;
  }

  /** Pull the engine's latest posed joint transforms into this body's JS nodes on demand. */
  sync(): void {
    if (!this.stale || this.dropped) return;
    this.stale = false;
    const locals = this.crowd.locals();
    if (!locals) return;
    const nodes = this.nodes;
    for (let i = 1; i < nodes.length; i++) {
      const node = nodes[i];
      const id = node.engineId;
      if (id !== NONE && (id + 1) * LOCAL <= locals.length) node.takeLocal(locals, id * LOCAL);
    }
  }

  /** Let go: its nodes are the game's again, standing as last posed. */
  drop(): void {
    if (this.dropped) return;
    this.sync();
    this.dropped = true;
    this.crowd.drop(this);
  }
}

/** The crowd: its programs, its bodies, and its tables viewed in the engine's memory. */
export class Crowd {
  private programs = new Map<string, number>();
  private bodies: (CrowdBody | null)[] = [];
  /** Lookup from a body's root node (`nodes[0]`) to its `CrowdBody` for O(1) lazy joint sync. */
  private byRoot = new Map<Node, CrowdBody>();
  /** Callback from `Stage` that returns a fresh view of engine node locals (re-created after WASM memory growth). */
  private readLocals: (() => Float32Array) | null = null;
  /** the bodies asked to be posed this frame, by id */
  private asked: number[] = [];
  private flags: Uint8Array = new Uint8Array(0);
  /** bodies posed by the last frame */
  posed = 0;
  /** counted up as a body is added: its tables may have moved in the engine's memory (a view of a row from before
   *  wrote into memory the engine had let go, and its heap came apart: a trap a few frames on) */
  layout = 0;

  constructor(readonly engine: Engine, private readonly wasm: InitOutput, readonly inputsEach: number,
    readonly outputsEach: number) {
    engine.crowd_begin(inputsEach, outputsEach);
  }

  /** the engine's memory as it is now (its views are taken again where it moved) */
  memory(): ArrayBufferLike {
    return this.wasm.memory.buffer;
  }

  /** A body's row of the inputs or the outputs, viewed in the engine's memory as it is now. */
  row(id: number, table: 'inputs' | 'outputs'): Float64Array {
    const each = table === 'inputs' ? this.inputsEach : this.outputsEach;
    const at = table === 'inputs' ? this.engine.crowd_inputs() : this.engine.crowd_outputs();
    return new Float64Array(this.memory(), at + id * each * 8, each);
  }

  private flagsLayout = -1;

  private flagsNow(): Uint8Array {
    if (this.flagsLayout === this.layout && this.flags.buffer === this.memory()) return this.flags;
    this.flags = new Uint8Array(this.memory(), this.engine.crowd_flags(), this.bodies.length);
    this.flagsLayout = this.layout;
    return this.flags;
  }

  /** The engine's program of these numbers, handed over once for every body with the same. */
  private programOf(numbers: Float64Array): number {
    const key = numbers.join(',');
    let id = this.programs.get(key);
    if (id === undefined) {
      id = this.engine.crowd_program(numbers);
      this.programs.set(key, id);
    }
    return id;
  }

  /** A body joined, each of its nodes as it stands now; none where a node isn't in the engine (not shown yet). */
  add(body: CrowdBodyOf): CrowdBody | null {
    const ids = new Uint32Array(body.nodes.length);
    const joints = new Float64Array(body.nodes.length * 14);
    for (let i = 0; i < body.nodes.length; i++) {
      const node = body.nodes[i];
      if (node.engineId === NONE) return null;
      ids[i] = node.engineId;
      jointNumbers(node, joints, i * 14);
    }
    const named = Uint32Array.from(body.named, (at) => Math.max(0, at));
    const program = this.programOf(body.program);
    const walks = body.feet !== null;
    const id = this.engine.crowd_add(program, ids, Int32Array.from(body.parents), named, body.thigh, body.shin, walks,
      joints);
    this.layout++;
    if (body.feet) this.engine.crowd_shape(id, Float64Array.from(body.feet));
    const made = new CrowdBody(this, id, body.nodes);
    this.bodies[id] = made;
    if (body.nodes.length > 0) this.byRoot.set(body.nodes[0], made);
    return made;
  }

  /** Fresh view of the engine's node locals buffer, or null before the first `pose()` call. */
  locals(): Float32Array | null {
    return this.readLocals ? this.readLocals() : null;
  }

  /** Sync any stale crowd body containing `node` (walks up ancestors to `model.root`; for lodged arrows/limbs). */
  syncFor(node: Node): void {
    for (let cur: Node | null = node; cur; cur = cur.parent) {
      const body = this.byRoot.get(cur);
      if (body) {
        body.sync();
        return;
      }
    }
  }

  /** Sync any stale crowd body whose root is `root` or a direct child of `root` (e.g. `enemy.obj` -> `model.root`). */
  syncUnder(root: Node): void {
    const direct = this.byRoot.get(root);
    if (direct) {
      direct.sync();
      return;
    }
    const children = root.children;
    for (let i = 0; i < children.length; i++) {
      const child = this.byRoot.get(children[i]);
      if (child) child.sync();
    }
  }

  /** Body `id` posed this frame. */
  ask(id: number, legsOn: boolean): void {
    const flags = this.flagsNow();
    if (!(flags[id] & POSE)) this.asked.push(id);
    flags[id] = POSE | (legsOn ? LEGS_ON : 0);
  }

  drop(body: CrowdBody): void {
    this.engine.crowd_drop(body.id);
    this.bodies[body.id] = null;
    if (body.nodes.length > 0 && this.byRoot.get(body.nodes[0]) === body) this.byRoot.delete(body.nodes[0]);
    const at = this.asked.indexOf(body.id);
    if (at >= 0) this.asked.splice(at, 1);
  }

  /** Every asked body posed onto its nodes in WASM; JS joint readback is deferred until a reader calls `sync()` or
   *  `syncCrowdUnder()` (arrow rays, bolt tips, outlines, or death ragdoll handoff). */
  pose(localsNow: () => Float32Array): void {
    this.readLocals = localsNow;
    if (this.asked.length === 0) {
      this.posed = 0;
      return;
    }
    this.posed = this.engine.pose_crowd();
    const flags = this.flagsNow();
    for (let i = 0; i < this.asked.length; i++) {
      const id = this.asked[i];
      flags[id] = 0;
      const body = this.bodies[id];
      if (body) body.stale = true;
    }
    this.asked.length = 0;
  }
}

/** Where a crowd is made and posed: the engine, its memory and the stage, once the engine has started. */
interface CrowdHost {
  engine: Engine;
  wasm: InitOutput;
  /** sets the crowd the stage poses each frame */
  posedBy(crowd: Crowd): void;
}

let host: CrowdHost | null = null;
let made: Crowd | null = null;

/** The engine started: a crowd can be made on it (`bridge.ts`). */
export function crowdHost(given: CrowdHost): void {
  host = given;
  made = null;
}

/** The engine's crowd, each body reading `inputs` inputs and writing `outputs` outputs (made at the first ask, the
 *  same counts every ask after); none before the engine has started. */
export function engineCrowd(inputs: number, outputs: number): Crowd | null {
  if (!host) return null;
  if (!made) {
    made = new Crowd(host.engine, host.wasm, inputs, outputs);
    host.posedBy(made);
  }
  if (made.inputsEach !== inputs || made.outputsEach !== outputs) throw new Error('crowd: asked with other counts');
  return made;
}

/** Pull any stale WASM-posed crowd joints under `root` into JS nodes before reading joint/piece world matrices. */
export function syncCrowdUnder(root: Node): void {
  made?.syncUnder(root);
}

/** Pull any stale WASM-posed crowd joints for the body owning `node` (walking up from a limb/joint to `model.root`). */
export function syncCrowdFor(node: Node): void {
  made?.syncFor(node);
}

/** A node's numbers as the engine's crowd takes a joint: place, angles, their order, quaternion, size. */
function jointNumbers(node: Node, out: Float64Array, at: number): void {
  const { position: p, rotation: r, quaternion: q, scale: s } = node;
  out[at] = p.x;
  out[at + 1] = p.y;
  out[at + 2] = p.z;
  out[at + 3] = r.x;
  out[at + 4] = r.y;
  out[at + 5] = r.z;
  out[at + 6] = Math.max(0, ORDERS.indexOf(r.order));
  out[at + 7] = q.x;
  out[at + 8] = q.y;
  out[at + 9] = q.z;
  out[at + 10] = q.w;
  out[at + 11] = s.x;
  out[at + 12] = s.y;
  out[at + 13] = s.z;
}
