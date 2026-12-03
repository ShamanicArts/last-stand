// What each mesh under the shown world draws, kept by the engine on its node (`stage.ts`): a record a material (a
// group of its geometry each), its matrix the node's, its bones the engine's from its skeleton's nodes. Written
// once, and again only where what it was written under changed: the stage tells of a mesh's own changes (its
// geometry, material, casting, layers), and the frame looks at the materials and geometries in use, not the meshes
// (hundreds against thousands): one whose engine id, version or see-through flags moved has its meshes written
// again. What has to be made each frame (a look run before its draw, or listing its own rows) is written into the
// frame's records each frame, as the walk wrote every mesh.
import {
  AttachedBindMode, Camera, Geometry, takeChanged, takeGlows, InstancedGeometry, InstancedMesh, Mat4, Mesh, NONE, Node, Skeleton, SkinnedMesh,
} from './api/index.ts';
import { RECORD, type Core } from './core';
import { lookOf } from './custom';
import { TUNE, houseSmoothNow, type Grade } from './globals';
import type { Geometries } from './geometry';
import { watchGeometries, watchMaterials } from './watchRules';
import type { AnyMaterial, Materials } from './materials';
import { SEE_FLAGS, type SeeKinds } from './seeKinds';
import { OWN, OWN_FLOATS, OwnNumbers, kitOf, writeKit } from './ownNumbers';
import { casterGeometry, casterHanded } from '../entities/models/farDetail';

/** a record's flags (plan.rs) */
const CASTS_SHADOW = 1, NEVER_CULLED = 2, SHADOW_ONLY = 4, ARMS = 8, SOLID = 16, LOW_RES = 32;
/** where a record says how many instances its mesh draws by itself (`RAW_INSTANCES` in plan.rs) */
const RAW_INSTANCES = 7;
/** how a record casts: as its mesh says, not at all (another record casts for it), or in the shadow alone */
type Cast = 'own' | 'none' | 'only';
/** how a view draws a mesh: the world's camera, his arms' through his eyes, for its shadow alone, or none */
type Role = 'seen' | 'arms' | 'unseen' | 'none';

const IDENTITY = new Float32Array(new Mat4().elements);
const scratchMatrix = new Mat4();

/** What the frame's views draw by: the world's camera, his arms' (through his eyes), the grade. */
export interface View {
  camera: Camera;
  arms: Camera | null;
  grade: Grade;
}

/** A mesh drawn on its node. */
interface Entry {
  mesh: Mesh;
  /** its records in the engine */
  drawn: number[];
  skin: number;
  /** what they were written under, compared as it's told something changed */
  under: number[];
  /** how many are see-through drawn solid, and how many cast from fewer triangles */
  solid: number;
  casters: number;
  /** its records of his arms through his eyes */
  arms: number;
  /** written into each frame's records, not kept */
  eachFrame: boolean;
  /** the materials and geometry it's listed under, as last written */
  materials: AnyMaterial[];
  geometry: Geometry | null;
  /** the node it holds its kit's numbers on (`OwnNumbers`), if any */
  ownOn: number;
}

/** A material or geometry in use: what it was last seen as, and the meshes drawn by it. */
/** A material's or a geometry's meshes, and the stamp they were written under (`apart`: one written under another,
 *  as a frame's key wrote every mesh again, a hidden place's among them, while its material was hidden by a polled
 *  switch the frame passed by unseen: put back, its stamp was the use's again and its mesh stayed written hidden, the
 *  forest's flames after the crypt's were read in `lab fire`) */
interface Use { stamp: number; meshes: Set<Mesh>; apart?: boolean }

export class Draws {
  private entries = new Map<Mesh, Entry>();
  private pending = new Set<Mesh>();
  private eachFrame = new Set<Entry>();
  private materialUse = new Map<AnyMaterial, Use>();
  /** which of the materials and geometries in use the frame looks at (`useWatch.ts`) */
  private materialWatch = watchMaterials();
  private geometryWatch = watchGeometries();
  private geometryUse = new Map<Geometry, Use>();
  /** each instanced mesh's last engine set id and whether it had instances (`count > 0`): `set_instances` reuses the
   *  same id when a pool empties to 0 and refills (`groundItems` after a clear or pickup + `frameKey` redraw), so
   *  tracking `shown` ensures its records are rewritten when `count` moves between 0 and >0 */
  private instanced = new Map<InstancedMesh, { set: number; shown: boolean }>();
  /** the frame's key every record reads (the casting switches, the views' layers): all written again as it moves */
  private frameKey = '';
  private under: number[] = [];
  private scratch = new Float32Array(RECORD * 8);
  private scratchCount = 0;
  /** the engine's table of its drawn records' glows (`glowsView`), and one past the largest record id drawn */
  private glows = new Float32Array(0);
  private drawnMost = 0;
  /** the skins by skeleton and bind, made once, and the meshes drawn on each skeleton's: dropped with its last mesh
   *  (`remove`). Kept for good, every foe's skeleton was, and through its bones its whole body, 2 MB of the heap a
   *  wave (`lab memory --snapshots`: `Bridge.draws < Draws.skins`) */
  private skins = new Map<Skeleton, Map<string, number>>();
  private skinUsers = new Map<Skeleton, Set<Mesh>>();
  private view: View | null = null;
  /** the stage's node of a bone, for a skin: given by the stage */
  nodeOf: (node: Node) => number = (node) => node.engineId;
  /** the kept records' totals of see-through drawn solid and of casting from fewer triangles */
  solid = 0;
  casters = 0;
  /** the kept records of his arms drawn through his eyes, by their own view */
  arms = 0;
  /** whether the records being made are kept on their node, and so counted in the totals (`write`) */
  private counting = false;
  /** whether the records being made are written whatever the mesh's layers (`recordNow`) */
  private anyLayer = false;
  /** the kits' numbers on the nodes their records are drawn on */
  private readonly own: OwnNumbers;

  constructor(private core: Core, private materials: Materials, private geometries: Geometries,
    private seeKinds: SeeKinds) {
    this.own = new OwnNumbers(core);
  }

  /** How many meshes are drawn on nodes, and how many of them each frame. */
  get count(): { meshes: number; eachFrame: number } {
    return { meshes: this.entries.size, eachFrame: this.eachFrame.size };
  }

  /** `mesh` drawn from the next frame. */
  add(mesh: Mesh): void {
    const entry: Entry = {
      mesh, drawn: [], skin: NONE, under: [], solid: 0, casters: 0, arms: 0, eachFrame: false, materials: [], geometry: null,
      ownOn: NONE,
    };
    this.entries.set(mesh, entry);
    this.pending.add(mesh);
  }

  /** `mesh` no longer drawn. */
  remove(mesh: Mesh): void {
    const entry = this.entries.get(mesh);
    if (!entry) return;
    this.dropRecords(entry);
    this.unlist(entry);
    this.eachFrame.delete(entry);
    this.entries.delete(mesh);
    this.pending.delete(mesh);
    const instanced = mesh as InstancedMesh;
    if (instanced.isInstancedMesh) this.instanced.delete(instanced);
    const skinned = mesh as SkinnedMesh;
    if (skinned.isSkinnedMesh && skinned.skeleton) this.leaveSkin(skinned, skinned.skeleton);
  }

  /** `mesh` drawn on `skeleton`'s skins no more: the skins dropped in the engine and forgotten with the last such. */
  private leaveSkin(mesh: Mesh, skeleton: Skeleton): void {
    const users = this.skinUsers.get(skeleton);
    if (!users?.delete(mesh) || users.size) return;
    this.skinUsers.delete(skeleton);
    for (const id of this.skins.get(skeleton)?.values() ?? []) this.core.engine.drop_skin(id);
    this.skins.delete(skeleton);
  }

  /** What `node` draws to be written again at the next frame. */
  redraw(node: Node): void {
    if (this.entries.has(node as Mesh)) this.pending.add(node as Mesh);
  }

  /** Every mesh's records written again (what was handed over is forgotten). */
  forget(): void {
    for (const entry of this.entries.values()) {
      this.dropRecords(entry);
      this.pending.add(entry.mesh);
    }
    for (const binds of this.skins.values()) for (const id of binds.values()) this.core.engine.drop_skin(id);
    this.skins.clear();
    this.skinUsers.clear();
    for (const use of this.materialUse.values()) use.stamp = NaN;
    for (const use of this.geometryUse.values()) use.stamp = NaN;
    this.materialWatch.lookAtAll();
    this.geometryWatch.lookAtAll();
  }

  /** The frame's views, before anything of it is written. */
  begin(view: View): void {
    this.view = view;
  }

  /** `mesh`'s records written into this frame's alone, as the walk wrote every mesh (a lamp's casters, an outline).
   *  `anyLayer`: written whatever its layers (an outline's mask: a foe drawn as one keeps its pieces on the crowd's
   *  layer, which no camera draws, and Quarry Mark's and a ping's outline went round nothing). */
  recordNow(mesh: Mesh, anyLayer = false): void {
    this.anyLayer = anyLayer;
    try {
      this.recordInto(mesh, true);
    } finally {
      this.anyLayer = false;
    }
  }

  /** `mesh`'s records as they'd be kept on its node, copied out (a body drawn as one keeps them on its root's). */
  recordsOf(mesh: Mesh): Float32Array {
    this.scratchCount = 0;
    this.recordInto(mesh, false);
    return this.scratch.slice(0, this.scratchCount * RECORD);
  }

  /**
   * The frame's draws: what changed written again, what's made each frame written into the frame's records. After
   * the stage has placed its nodes, and `begin`.
   */
  frame(seen: (node: Node) => boolean): void {
    const view = this.view!;
    const key = frameKeyOf(view);
    if (key !== this.frameKey) {
      this.frameKey = key;
      // (written again whatever their own inputs: what they're written under is theirs alone, `underOf`)
      for (const [mesh, entry] of this.entries) {
        entry.under = [];
        this.pending.add(mesh);
      }
    }
    const changed = takeChanged();
    for (const material of this.materialWatch.toVisit(changed)) {
      const use = this.materialUse.get(material);
      if (!use) continue;
      // (one asked every frame and drawn nowhere now, another place's: asked once it's drawn again. The crypt's fight
      // asked the village's grass, portals and skies every frame)
      if (this.materialWatch.isPolled(material) && !anySeen(use.meshes, seen)) continue;
      const stamp = this.materialStamp(material);
      if (stamp === use.stamp && !use.apart) continue;
      use.stamp = stamp;
      use.apart = false;
      for (const mesh of use.meshes) this.pending.add(mesh);
    }
    for (const geometry of this.geometryWatch.toVisit(changed)) {
      const use = this.geometryUse.get(geometry);
      if (!use) continue;
      const stamp = geometryStamp(geometry);
      if (stamp === use.stamp) continue;
      use.stamp = stamp;
      for (const mesh of use.meshes) this.pending.add(mesh);
    }
    for (const [mesh, state] of this.instanced) {
      const now = this.geometries.setId(mesh);
      const shown = mesh.count > 0;
      if (now === state.set && shown === state.shown) continue;
      state.set = now;
      state.shown = shown;
      this.pending.add(mesh);
    }
    // (taken out first: a mesh whose node isn't the engine's yet queues itself again for the next frame)
    if (this.pending.size) {
      const writing = [...this.pending];
      this.pending.clear();
      for (let i = 0; i < writing.length; i++) {
        const entry = this.entries.get(writing[i]);
        if (entry) this.write(entry);
      }
    }
    for (const entry of this.eachFrame) if (seen(entry.mesh)) this.recordInto(entry.mesh, true);
    const glowMoved = takeGlows();
    if (glowMoved.size) {
      const glows = this.glowsView();
      for (const material of glowMoved) {
        const use = this.materialUse.get(material as AnyMaterial);
        if (!use) continue;
        const glow = (material as AnyMaterial).glowScale - 1;
        for (const mesh of use.meshes) {
          const entry = this.entries.get(mesh);
          if (!entry || entry.materials.length !== 1 || entry.drawn.length === 0) continue;
          const drawn = entry.drawn;
          for (let i = 0; i < drawn.length; i++) glows[drawn[i]] = glow;
        }
      }
    }
    this.own.write();
  }

  /** `entry`'s records' glow written as its material's is now (`Material.glowScale`); a mesh of several materials keeps
   *  its own light. */
  private writeGlow(entry: Entry): void {
    if (entry.materials.length !== 1 || entry.drawn.length === 0) return;
    const glows = this.glowsView();
    const glow = entry.materials[0].glowScale - 1;
    for (const id of entry.drawn) glows[id] = glow;
  }

  /** The engine's table of its records' glows, viewed again where drawing a record or growing its memory moved it. */
  private glowsView(): Float32Array {
    const engine = this.core.engine, memory = this.core.memory;
    const at = engine.node_drawn_glows();
    const view = this.glows;
    if (view.buffer !== memory || view.byteOffset !== at || view.length < this.drawnMost) {
      this.glows = new Float32Array(memory, at, this.drawnMost);
    }
    return this.glows;
  }

  /** `entry`'s records written again where what they're written under changed. */
  private write(entry: Entry): void {
    const mesh = entry.mesh;
    this.list(entry);
    const instanced = mesh as InstancedMesh;
    if (instanced.isInstancedMesh && !this.instanced.has(instanced)) {
      this.instanced.set(instanced, { set: this.geometries.setId(instanced), shown: instanced.count > 0 });
    }
    if (this.madeEachFrame(mesh)) {
      if (entry.drawn.length) this.dropRecords(entry);
      this.eachFrame.add(entry);
      return;
    }
    this.eachFrame.delete(entry);
    const under = this.underOf(mesh);
    this.markApart(entry.materials, under);
    if (sameList(under, entry.under)) return;
    this.dropRecords(entry);
    entry.under = under.slice();
    this.scratchCount = 0;
    const solid = this.solid, casters = this.casters, arms = this.arms;
    this.counting = true;
    this.recordInto(mesh, false);
    this.counting = false;
    entry.solid = this.solid - solid;
    entry.casters = this.casters - casters;
    entry.arms = this.arms - arms;
    this.keepOnNode(entry);
  }

  /** Each of `materials` whose stamp in `under` (their stamps first, in order) isn't its use's marked `apart`. */
  private markApart(materials: AnyMaterial[], under: number[]): void {
    materials.forEach((material, at) => {
      const use = this.materialUse.get(material);
      if (use && use.stamp !== under[at]) use.apart = true;
    });
  }

  /** The records in the scratch kept on `entry`'s node. */
  private keepOnNode(entry: Entry): void {
    const engine = this.core.engine, mesh = entry.mesh as SkinnedMesh;
    const skin = mesh.isSkinnedMesh && mesh.skeleton ? this.skinOf(mesh) : NONE;
    // (a skinned mesh's matrix: its node's after its bind's inverse, or none where it's bound where it stands)
    const attached = skin !== NONE && mesh.bindMode === AttachedBindMode;
    const offset = skin !== NONE && !attached ? new Float32Array(mesh.bindMatrixInverse.elements) : IDENTITY;
    entry.skin = skin;
    // (a body drawn as one: kept on its root's node, culled there by the body's reach, `bodyAsOne.ts`)
    const drawnOn = entry.mesh.userData.drawnOn as Node | undefined;
    if (drawnOn && drawnOn.engineId === NONE) {
      // (its root isn't the engine's yet: written again next frame)
      entry.under = [];
      this.pending.add(entry.mesh);
      return;
    }
    const node = drawnOn ? drawnOn.engineId : entry.mesh.engineId;
    const reach = drawnOn ? entry.mesh.userData.reach as number : this.reachOf(entry.mesh);
    const placed = drawnOn ? false : !attached;
    const placing = drawnOn ? IDENTITY : offset;
    for (let i = 0; i < this.scratchCount; i++) {
      const record = this.scratch.subarray(i * RECORD, (i + 1) * RECORD);
      const id = engine.draw_on_node(node, record, placing, placed, skin, reach);
      entry.drawn.push(id);
      this.drawnMost = Math.max(this.drawnMost, id + 1);
    }
    this.core.freshViews();
    // (a new record's glow is its material's own light: one that glows brighter is written)
    if (entry.materials.length === 1 && entry.materials[0].glowScale !== 1) this.writeGlow(entry);
    // (its kit's or its look's own numbers on the node, written each frame: `ownNumbers.ts`)
    for (const material of entry.materials) {
      const kit = kitOf(material);
      if (kit) {
        this.own.holdKit(node, kit);
        entry.ownOn = node;
        break;
      }
      const look = lookOf(material);
      if (look?.own) {
        this.own.hold(node, look.own);
        entry.ownOn = node;
        break;
      }
    }
  }

  /**
   * How far `mesh` reaches from its node's place, at its node's size: what the engine culls it by there (0: the plan
   * culls it, by its vertices' own sphere where it stands). Only a plain mesh with joints (a body's rigid piece,
   * skinned whole to its joint) is culled here: the engine takes it as skinned, and the plan culls none of those.
   * Culled here, a merge stood at its root's place or a seat at its room's middle reached over the whole place and
   * was never culled, in the view or the sun's (`lab village --only sweepWithinBudgets`, the tavern facing its door
   * 173 draws to main's 139).
   */
  private reachOf(mesh: Mesh): number {
    const plain = !(mesh as SkinnedMesh).isSkinnedMesh && !(mesh as InstancedMesh).isInstancedMesh;
    if (!mesh.frustumCulled || !plain || !mesh.geometry.attributes.skinIndex) return 0;
    const geometry = mesh.geometry;
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    const sphere = geometry.boundingSphere;
    if (!sphere || !Number.isFinite(sphere.radius)) return 0;
    return sphere.center.length() + sphere.radius;
  }

  /** `entry`'s records let go. */
  private dropRecords(entry: Entry): void {
    const engine = this.core.engine;
    for (const id of entry.drawn) engine.drop_node_drawn(id);
    entry.drawn.length = 0;
    if (entry.ownOn !== NONE) this.own.release(entry.ownOn);
    entry.ownOn = NONE;
    entry.under = [];
    this.solid -= entry.solid;
    this.casters -= entry.casters;
    this.arms -= entry.arms;
    entry.solid = entry.casters = entry.arms = 0;
  }

  /** `entry` listed under the materials and geometry it draws by now, and off those it drew by. */
  private list(entry: Entry): void {
    const mesh = entry.mesh;
    const materials = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as AnyMaterial[];
    if (entry.geometry !== mesh.geometry || !sameItems(entry.materials, materials)) {
      this.unlist(entry);
      entry.materials = materials.slice();
      entry.geometry = mesh.geometry;
      for (const material of entry.materials) {
        useOf(this.materialUse, material, this.materialStamp(material)).add(mesh);
        this.materialWatch.add(material);
      }
      useOf(this.geometryUse, mesh.geometry, geometryStamp(mesh.geometry)).add(mesh);
      this.geometryWatch.add(mesh.geometry);
    }
  }

  /** `entry` off the materials and geometry it was listed under. */
  private unlist(entry: Entry): void {
    for (const material of entry.materials) {
      dropUse(this.materialUse, material, entry.mesh);
      if (!this.materialUse.has(material)) this.materialWatch.drop(material);
    }
    if (entry.geometry) {
      dropUse(this.geometryUse, entry.geometry, entry.mesh);
      if (!this.geometryUse.has(entry.geometry)) this.geometryWatch.drop(entry.geometry);
    }
    entry.materials = [];
    entry.geometry = null;
  }

  /** What a material's records read of it now: its engine id, its see-through flags, whether it writes colour. */
  private materialStamp(material: AnyMaterial): number {
    const id = material.visible ? this.materials.materialId(material) : 0;
    const flags = this.seeKinds.flagsOf(material);
    return id * 4096 + flags * 2 + (material.colorWrite === false ? 1 : 0);
  }

  /** Whether `mesh`'s records are made each frame: a look run before its draw, or one listing its own rows. */
  private madeEachFrame(mesh: Mesh): boolean {
    if (mesh.userData.particles || mesh.name === 'dazed stars') return false;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    return materials.some((material) => {
      const look = lookOf(material);
      return !!look?.before || !!look?.list;
    });
  }

  /** What `mesh`'s records are written under now. */
  private underOf(mesh: Mesh): number[] {
    const under = this.under;
    under.length = 0;
    const materials = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as AnyMaterial[];
    for (const material of materials) under.push(this.materialStamp(material));
    const look = Array.isArray(mesh.material) ? undefined : lookOf(mesh.material);
    const range = mesh.geometry.drawRange;
    under.push(this.geometries.geometryId(mesh.geometry, look?.position, mesh), range.start, range.count,
      mesh.castShadow ? 1 : 0, mesh.receiveShadow ? 1 : 0, mesh.frustumCulled ? 1 : 0, mesh.layers.mask,
      this.instanced.get(mesh as InstancedMesh)?.set ?? 0,
      (mesh as InstancedMesh).isInstancedMesh && (mesh as InstancedMesh).count > 0 ? 1 : 0,
      (mesh.geometry as InstancedGeometry).instanceCount ?? 0,
      // (its caster of fewer triangles handed over: made a few frames after its first records, which cast every
      // triangle, and left out of these, a hero's were never written again and he cast his whole body for good)
      casterHanded(mesh) ? 1 : 0);
    return under;
  }

  /** `mesh`'s records as the frame's view draws it: into the scratch (kept on its node), or into the frame's own
   *  records (`frame`: made each frame, placed by the matrix written). */
  private recordInto(mesh: Mesh, frame: boolean): void {
    // (the particles' pools are handed over whole: `sprites.ts`)
    if (mesh.userData.particles || mesh.name === 'dazed stars') return;
    const role = this.roleOf(mesh);
    if (role === 'none') return;
    const look = Array.isArray(mesh.material) ? undefined : lookOf(mesh.material);
    if (frame && look?.before) mesh.onBeforeRender?.(mesh);
    const geometry = mesh.geometry;
    // (a geometry of instances it counts itself: each placed by its material's look, from its index)
    const counted = geometry as InstancedGeometry;
    const raw = counted.isInstancedGeometry ? counted.instanceCount : 0;
    if (counted.isInstancedGeometry && (!look || !(raw > 0) || raw === Infinity)) {
      if (!look) this.core.skip('instanced geometry');
      return;
    }
    const geometryId = this.geometries.geometryId(geometry, look?.position, mesh);
    if (!geometryId) return;
    const instanced = mesh as InstancedMesh, skinned = mesh as SkinnedMesh;
    if (instanced.isInstancedMesh && instanced.count === 0) return;
    const set = instanced.isInstancedMesh ? this.instanced.get(instanced)?.set ?? this.geometries.setId(instanced) : 0;
    // (a skinned mesh's records made for the frame alone carry its bones as they stand: the outline's mask and the
    // lamps' shadows of movers took the body in its bind pose, the arms held out, with none; kept on its node, its
    // skin is the engine's, `skinOf`)
    const skinnedNow = frame && skinned.isSkinnedMesh && skinned.skeleton;
    const bones = frame && look?.list ? this.geometries.listOf(look.list())
      : skinnedNow ? this.geometries.bonesOf(skinned) : skinned.isSkinnedMesh ? 0 : -1;
    const range = geometry.drawRange;
    const from = range.start, to = range.count === Infinity ? Infinity : range.start + range.count;
    const put = (material: AnyMaterial, first: number, count: number, geometryOf: number, rawCount: number,
      cast: Cast): void => this.record(mesh, geometryOf, material, first, count, set, bones, rawCount, cast, role,
      frame);
    if (Array.isArray(mesh.material)) {
      for (const group of geometry.groups) {
        const material = mesh.material[group.materialIndex ?? 0] as AnyMaterial | undefined;
        if (!material || !material.visible) continue;
        const first = Math.max(group.start, from), end = Math.min(group.start + group.count, to);
        if (end > first) put(material, first, end - first, geometryId, 0, 'own');
      }
      return;
    }
    const material = mesh.material as AnyMaterial;
    if (!material.visible) return;
    // (a hero's piece casts from fewer triangles, a record of its own for the shadow alone: `casterGeometry`)
    const whole = to === Infinity && from === 0 && !raw && !set && role !== 'arms' && mesh.castShadow;
    const caster = whole ? casterGeometry(mesh) : null;
    const casterId = caster ? this.geometries.geometryId(caster, look?.position, mesh) : 0;
    // (unseen or shadow-only, a piece that casts from fewer triangles is in the frame by those alone)
    if (!((role === 'unseen' || material.colorWrite === false) && casterId)) {
      put(material, from, to === Infinity ? 0 : range.count, geometryId, raw, casterId ? 'none' : 'own');
    }
    if (casterId) {
      put(material, 0, 0, casterId, 0, 'only');
      if (this.counting) this.casters++;
    }
    // (his arms through his eyes cast their shadow where they are in the world, with his body's)
    if (role === 'arms' && mesh.castShadow) this.recordUnseen(mesh, material, geometryId, from, to, range.count, set,
      bones, frame);
  }

  /** `mesh`'s arms' record again, for their shadow alone. */
  private recordUnseen(mesh: Mesh, material: AnyMaterial, geometryId: number, from: number, to: number,
    count: number, set: number, bones: number, frame: boolean): void {
    this.record(mesh, geometryId, material, from, to === Infinity ? 0 : count, set, bones, 0, 'only', 'unseen', frame);
  }

  /** How the frame's views draw `mesh`. */
  private roleOf(mesh: Mesh): Role {
    const view = this.view!;
    if (this.anyLayer || mesh.layers.test(view.camera.layers)) return 'seen';
    // (on the arms' layer alone, seen through his eyes: the game draws them with a camera of their own, which the
    // engine's frame has in it. Left out, he held nothing: from play, "no warrior weapon in first person")
    if (view.arms && mesh.layers.test(view.arms.layers)) return 'arms';
    // (his body through his eyes, on the layer no camera draws: unseen, its shadow cast as he stands)
    if (mesh.userData.castsUnseen && mesh.castShadow) return 'unseen';
    return 'none';
  }

  /** One record of `mesh`: into the scratch, or the frame's records. */
  private record(mesh: Mesh, geometryId: number, material: AnyMaterial, first: number, count: number, set: number,
    bones: number, raw: number, cast: Cast, role: Role, frame: boolean): void {
    const core = this.core, grade = this.view!.grade;
    if (role === 'unseen' && cast === 'own') cast = 'only';
    const materialId = this.materials.materialId(material);
    if (!materialId) {
      core.skip(material.type);
      return;
    }
    const r = frame ? this.frameRecord() : this.scratchRecord();
    const at = frame ? core.count * RECORD : this.scratchCount * RECORD;
    r[at] = geometryId;
    r[at + 1] = materialId;
    r[at + 2] = first;
    r[at + 3] = count;
    r[at + 4] = set;
    r[at + 5] = bones;
    // (a body moved by its bones casts only where the game says; the village's still things cast whatever a
    // level's least caster: `TUNE.castAll`)
    const still = !(mesh as SkinnedMesh).isSkinnedMesh;
    const casts = cast !== 'none' && (mesh.castShadow || (TUNE.castAll && mesh.receiveShadow && still
      && radiusOf(mesh) >= (grade.casterLeast ?? 0)));
    const sees = this.seeKinds.flagsOf(material);
    let flags = (casts ? CASTS_SHADOW : 0) | (mesh.frustumCulled ? 0 : NEVER_CULLED)
      | (material.colorWrite === false || cast === 'only' || sees & SEE_FLAGS.gone ? SHADOW_ONLY : 0)
      | (sees & ~SEE_FLAGS.gone)
      // (what a game marks as costing by its pixels, `userData.lowRes`, and the fires' flames: at a share of them)
      | (TUNE.lowRes && (mesh.userData.lowRes || mesh.userData.fireFlames) ? LOW_RES : 0);
    if (flags & SOLID && this.counting) this.solid++;
    // (his arms through his eyes: by their own view, never culled by the world's, casting nothing)
    if (role === 'arms' && cast !== 'only') {
      flags = ARMS | NEVER_CULLED;
      if (this.counting) this.arms++;
    }
    r[at + 6] = flags;
    r[at + RAW_INSTANCES] = raw;
    // (kept on a node, the engine writes its node's in their place)
    const kit = kitOf(material);
    if (kit) writeKit(kit, r, at + OWN);
    else {
      const own = lookOf(material)?.own;
      if (own) own(r, at + OWN);
      else r.fill(0, at + OWN, at + OWN + OWN_FLOATS);
    }
    const skinned = mesh as SkinnedMesh;
    if (skinned.isSkinnedMesh && frame && skinned.bindMode === AttachedBindMode) {
      // (bound where it stands: its world after its world's inverse, as three keeps an attached bind's inverse. By
      // the inverse as bound, a hero placed after his bind had his pieces' masks off him: a glove beside him)
      r.set(IDENTITY, at + 8);
    } else if (skinned.isSkinnedMesh && frame) {
      scratchMatrix.multiplyMatrices(mesh.matrixWorld, skinned.bindMatrixInverse).toArray(r, at + 8);
    } else {
      r.set(mesh.matrixWorld.elements, at + 8);
    }
    if (frame) core.count++;
    else this.scratchCount++;
  }

  /** The frame's records, with room for one more. */
  private frameRecord(): Float32Array {
    const core = this.core;
    if (core.count === core.capacity) core.takeViews(core.capacity * 2, core.boneCapacity);
    return core.records;
  }

  /** The scratch, with room for one more. */
  private scratchRecord(): Float32Array {
    if ((this.scratchCount + 1) * RECORD > this.scratch.length) {
      const grown = new Float32Array(this.scratch.length * 2);
      grown.set(this.scratch);
      this.scratch = grown;
    }
    return this.scratch;
  }

  /** The engine's skin for `mesh`'s skeleton and bind: its joints the bones' nodes, each bone's inverse bind with
   *  the mesh's bind after it. */
  private skinOf(mesh: SkinnedMesh): number {
    const skeleton = mesh.skeleton!;
    // (by its bones' nodes as they are now too: a body that left the shown world and came back has new ones)
    const joints = skeleton.bones.map((bone) => this.nodeOf(bone));
    const key = `${skeleton.version}|${mesh.bindMatrix.elements.join(',')}|${joints.join(',')}`;
    let users = this.skinUsers.get(skeleton);
    if (!users) this.skinUsers.set(skeleton, users = new Set());
    users.add(mesh);
    let binds = this.skins.get(skeleton);
    const known = binds?.get(key);
    if (known !== undefined) return known;
    const inverses = new Float32Array(skeleton.bones.length * 16);
    const folded = new Mat4();
    skeleton.boneInverses.forEach((inverse, at) => {
      inverses.set(folded.multiplyMatrices(inverse, mesh.bindMatrix).elements, at * 16);
    });
    const id = this.core.engine.add_skin(Uint32Array.from(joints), inverses);
    if (!binds) this.skins.set(skeleton, binds = new Map());
    binds.set(key, id);
    return id;
  }

  /** Each mesh drawn on the nodes, with records in the engine (a harness's: what was handed over). */
  eachDrawn(visit: (mesh: Mesh) => void): void {
    for (const entry of this.entries.values()) if (entry.drawn.length || entry.eachFrame) visit(entry.mesh);
  }
}

/** The frame's switches every record reads, as one key. The see-through switches too (`rust.solidSee`,
 *  `rust.houseRule`): a material drawn nowhere now isn't asked again (`frame`), so its records kept the old flags. */
function frameKeyOf(view: View): string {
  const arms = view.arms ? view.arms.layers.mask : -1;
  const see = `${TUNE.solidSee}|${TUNE.houseRule}|${houseSmoothNow()}`;
  return `${TUNE.castAll}|${TUNE.lowRes}|${view.grade.casterLeast ?? 0}|${view.camera.layers.mask}|${arms}|${see}`;
}

/** each geometry's attributes as a list, kept while its version stands (an attribute set or taken away moves it):
 *  walked by name each frame, the geometries' stamps were 1 s of a slowed CPU's wave 36 */
const attributeLists = new WeakMap<Geometry, { version: number; attributes: { version: number }[] }>();

/** What a geometry's records read of it: its own version and its attributes' and index's. */
function geometryStamp(geometry: Geometry): number {
  let kept = attributeLists.get(geometry);
  if (!kept || kept.version !== geometry.version) {
    kept = { version: geometry.version, attributes: Object.values(geometry.attributes) };
    attributeLists.set(geometry, kept);
  }
  let stamp = geometry.version * 65536;
  const attributes = kept.attributes;
  for (let i = 0; i < attributes.length; i++) stamp += attributes[i].version;
  return stamp + (geometry.index?.version ?? 0) * 256;
}

/** each still mesh's radius in the world (m), found once: it doesn't move */
const radii = new WeakMap<Mesh, number>();

/** How far a still mesh reaches from its middle (m): a level keeps what's smaller than its least caster from casting
 *  the sun's shadow (`minCasterRadius`), and the still things taken for casters (`TUNE.castAll`) whatever their
 *  size. */
function radiusOf(mesh: Mesh): number {
  let radius = radii.get(mesh);
  if (radius === undefined) {
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    radius = (mesh.geometry.boundingSphere?.radius ?? Infinity) * mesh.matrixWorld.getMaxScaleOnAxis();
    radii.set(mesh, radius);
  }
  return radius;
}

/** The meshes listed under `key` (listed first, at `stamp`, if it wasn't). */
function useOf<K>(uses: Map<K, Use>, key: K, stamp: number): Set<Mesh> {
  let use = uses.get(key);
  if (!use) uses.set(key, use = { stamp, meshes: new Set() });
  return use.meshes;
}

/** `mesh` off `key`'s list, and the list gone once empty. */
function dropUse<K>(uses: Map<K, Use>, key: K, mesh: Mesh): void {
  const use = uses.get(key);
  if (!use) return;
  use.meshes.delete(mesh);
  if (!use.meshes.size) uses.delete(key);
}

/** Whether two lists hold the same numbers. */
function sameList(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Whether two lists hold the same things in the same order. */
function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Whether any of `meshes` is shown now. */
function anySeen(meshes: Set<Mesh>, seen: (node: Node) => boolean): boolean {
  for (const mesh of meshes) if (seen(mesh)) return true;
  return false;
}
