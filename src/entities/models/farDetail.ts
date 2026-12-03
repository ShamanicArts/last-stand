// A hero seen from afar drawn from fewer triangles. On High he is about 140k, made for the views that stand beside him;
// from above, or across the hall on his plinth, a triangle of his is a fraction of a pixel, and the frame drew every
// one (from play, in the hall, three heroes in view: "1.3m not expected either"). Past `FAR.out` from the camera each
// of his meshes draws a geometry of the same vertices under an index of fewer triangles (`farIndex`, three's
// meshoptimizer: no vertex moved, so his colours, normals and skin are as they were), and its own again within
// `FAR.back`. A swap of geometry: no program, no material. `?farDetail=0` draws every triangle at any distance, for
// A/B.
import { Attribute, Geometry, InstancedMesh, Material, Mesh, Node } from '../../engine/api/index.ts';
import { G } from '../../state';
import {
  coarseFoeIndex, coarseIndex, detailPending, detailSettled, farFoeIndex, farIndex, shadowDetailVersion, shadowsWhole, tickDetail,
} from './shadowDetail';

/** how far from the camera he goes coarse, and how near he comes back whole (m): apart, so he never flips on a line.
 *  The close views stand 3 to 5 m off him; the view from above 18 and more. */
export const FAR = { out: 11, back: 9 };

/**
 * How a coarse geometry reaches the engine before it's drawn: `prepare` (the engine's `AHEAD.prepare`, set as it
 * starts; none on a page with no engine), at most `vertices` a frame of every hero's and foe's together, his
 * shadow's casters of fewer triangles (`casterGeometry`) among them. Made over many frames as the
 * simplifier gets to each, a dais hero's were found all at once and swapped in together, and the engine met 146 new
 * meshes in one frame's draw: 80 ms with the CPU 4 times slower (`npm run stalls -- --scenario lobby --cpu-slowdown
 * 4 --read "window.__slowMeshes()"`). A mesh goes coarse only once its geometry is handed over.
 */
export const farHandOver = {
  prepare: null as ((objects: readonly Node[]) => void) | null,
  vertices: 40000,
};

/** the coarse geometries handed over to the engine */
const handed = new WeakSet<Geometry>();

/** the frame the hand-over's budget was last begun in (the browser's frame time, the game's clock), and what's left
 *  of it (vertices) */
let budgetFrame = -1;
let budgetGame = -1;
let budgetLeft = 0;

/** What's left of this frame's hand-over budget, begun afresh in a new frame: the browser's (its time is every task's
 *  of it) or the game's (its clock moved). By the browser's alone, the lab's frames, all stepped in one of its tasks,
 *  shared one budget: a hero's casters stayed waiting and he cast every triangle (`lab rustcheck`). */
function frameBudget(): number {
  const now = typeof document === 'undefined' ? 0 : Number(document.timeline?.currentTime ?? 0);
  if (now !== budgetFrame || G.time !== budgetGame) {
    budgetFrame = now;
    budgetGame = G.time;
    budgetLeft = farHandOver.vertices;
  }
  return budgetLeft;
}

/** whether heroes go coarse at all (`?farDetail=0`: never; a harness's hold) */
export const farDetailOn = { on: typeof location === 'undefined' || !/[?&]farDetail=0/.test(location.search) };

/** One hero's far detail: told how far the camera is each frame. */
export interface FarDetail {
  /** whether he's drawn coarse now */
  readonly far: boolean;
  /** the meshes that have a coarse geometry */
  readonly meshes: number;
  update(distance: number): void;
  dispose(): void;
}

/** each mesh of a hero's that goes coarse, with its own geometry, whichever it draws now */
const wholeOf = new WeakMap<Mesh, Geometry>();
/** Foe shadow-caster meshes, which simplify with `DETAIL.foeShadow` rather than the close-up hero `DETAIL.shadow`. */
const foeCaster = new WeakSet<Mesh>();
/** Returns `mesh`'s original un-coarsened geometry when registered with `farDetail`, or `mesh.geometry` otherwise. */
export const wholeGeometryOf = (mesh: Mesh): Geometry => wholeOf.get(mesh) ?? mesh.geometry;
/** Updates `mesh`'s registered whole geometry when a merged caster swaps its shared index mask (`bodyAsOne.ts`). */
export function setWholeGeometry(mesh: Mesh, geometry: Geometry): void { wholeOf.set(mesh, geometry); }
/** each geometry's caster of fewer triangles (`coarseIndex` / `coarseFoeIndex`), made once */
const casterOf = new WeakMap<Geometry, Geometry>();
/** Meshes that asked for a shadow caster while its simplified index was still pending; redrawn once ready. */
const castersBuilding = new Map<Geometry, { use: 'shadow' | 'foeShadow'; meshes: Set<Mesh> }>();
let castersBuildingVersion = -1;

/**
 * The geometry a hero's or foe's `mesh` casts its shadow from under the Rust engine: its own vertices under the
 * shadow's fewer triangles (`coarseIndex` / `coarseFoeIndex`), or null where it casts as it's drawn (not registered,
 * a card cut by its picture, or its fewer triangles not made yet).
 */
export function casterGeometry(mesh: Mesh): Geometry | null {
  const whole = wholeOf.get(mesh);
  if (!whole || shadowsWhole() || (mesh.material as Material).alphaTest > 0) return null;
  const known = casterOf.get(whole);
  if (known && handed.has(known)) return known;
  if (known) {
    castersAsked.get(known)?.add(mesh);
    return null;
  }
  const use = foeCaster.has(mesh) ? 'foeShadow' : 'shadow';
  const index = use === 'foeShadow' ? coarseFoeIndex(whole) : coarseIndex(whole);
  if (!index) {
    if (!detailSettled(whole, use)) {
      let pending = castersBuilding.get(whole);
      if (!pending) {
        pending = { use, meshes: new Set() };
        castersBuilding.set(whole, pending);
      }
      pending.meshes.add(mesh);
    }
    return null;
  }
  const caster = new Geometry();
  for (const name of Object.keys(whole.attributes)) caster.setAttribute(name, whole.attributes[name]);
  caster.setIndex(new Attribute(index, 1));
  caster.boundingSphere = whole.boundingSphere;
  caster.boundingBox = whole.boundingBox;
  caster.userData.shared = true;
  casterOf.set(whole, caster);
  // (cast whole till it's handed over: made here in the draw, a hero's were met all at once there, `farHandOver`)
  castersWaiting.push([mesh, caster]);
  castersAsked.set(caster, new Set([mesh]));
  return null;
}

/** Whether `mesh`'s caster of fewer triangles is handed over (asked with nothing made): what its records are written
 *  under (`Draws.underOf`), so they're written again as it comes. */
export function casterHanded(mesh: Mesh): boolean {
  if (shadowsWhole()) return false;
  const whole = wholeOf.get(mesh);
  const caster = whole && casterOf.get(whole);
  return !!caster && handed.has(caster);
}

/** each caster still to be handed over, and the meshes that asked for it: drawn again once it is, as their records
 *  were written casting every triangle and are written again only as their geometry, material or flags move (a
 *  hero cast his whole body into the sun's map for good, `lab rustcheck`) */
const castersAsked = new WeakMap<Geometry, Set<Mesh>>();

/** the casters made and still to be handed over, each with a mesh it casts for */
const castersWaiting: [Mesh, Geometry][] = [];

/** Some of the casters waiting handed over, `left` vertices at most: what's left of it. */
function handCastersOver(left: number): number {
  const ver = shadowDetailVersion();
  if (castersBuilding.size > 0 && castersBuildingVersion !== ver) {
    castersBuildingVersion = ver;
    for (const [whole, pending] of castersBuilding) {
      if (!detailSettled(whole, pending.use)) continue;
      castersBuilding.delete(whole);
      const index = pending.use === 'foeShadow' ? coarseFoeIndex(whole) : coarseIndex(whole);
      if (index) {
        for (const mesh of pending.meshes) mesh.redraw();
      }
    }
  }
  while (castersWaiting.length && left > 0) {
    const [mesh, caster] = castersWaiting.shift()!;
    if (handed.has(caster)) continue;
    const standIn = new Mesh(caster, mesh.material);
    standIn.name = `${mesh.name} cast`;
    farHandOver.prepare?.([standIn]);
    handed.add(caster);
    for (const asked of castersAsked.get(caster) ?? []) asked.redraw();
    castersAsked.delete(caster);
    left -= caster.attributes.position.count;
  }
  return left;
}

/** each geometry's coarse one, made once: a shared geometry (a head's) is every hero's */
const coarseOf = new WeakMap<Geometry, Geometry>();

/** how many of a hair card's steps along it are drawn as one from afar */
const RIBBON_RUN = 3;
/** the most of its triangles a geometry of cards may keep for its fewer to be worth a geometry */
const RIBBONS_UNDER = 0.8;

/**
 * A geometry of cards cut by their picture (the hair: `hairCard` in `head.ts`, a ribbon of two vertices a step along
 * its lock) under fewer triangles: each `RIBBON_RUN` steps of a ribbon drawn as one, from its first row to its last.
 * A simplifier can't tell what of a card its picture leaves, so `farIndex` isn't asked; a ribbon keeps its width, its
 * ends and its picture's place along it (the rows kept have their own uv), and loses only some of its bend. The
 * warrior's hair is 53k triangles, more than the rest of him from afar. Null where few of its triangles are
 * ribbons'.
 */
export function ribbonIndex(geometry: Geometry): Uint32Array | null {
  const own = geometry.index;
  if (!own) return null;
  const count = own.count;
  // (a ribbon's step from row `a`: the triangles a, a+1, a+3 and a, a+3, a+2; the step after it starts at a+2)
  const stepAt = (i: number): number => {
    if (i + 6 > count) return -1;
    const a = own.getX(i);
    const first = own.getX(i + 1) === a + 1 && own.getX(i + 2) === a + 3;
    const second = own.getX(i + 3) === a && own.getX(i + 4) === a + 3 && own.getX(i + 5) === a + 2;
    return first && second ? a : -1;
  };
  const fewer: number[] = [];
  for (let i = 0; i < count;) {
    const a = stepAt(i);
    if (a < 0) {
      fewer.push(own.getX(i), own.getX(i + 1), own.getX(i + 2));
      i += 3;
      continue;
    }
    let run = 1;
    while (run < RIBBON_RUN && stepAt(i + run * 6) === a + run * 2) run++;
    const b = a + run * 2;
    fewer.push(a, a + 1, b + 1, a, b + 1, b);
    i += run * 6;
  }
  return fewer.length <= count * RIBBONS_UNDER ? Uint32Array.from(fewer) : null;
}

/** `geometry`'s vertices under fewer triangles, or null where it has none to spare; `cards`: cut by a picture;
 *  `foe`: a foe's body, at its own looser detail. */
function coarseGeometry(geometry: Geometry, cards: boolean, foe: boolean): Geometry | null {
  const known = coarseOf.get(geometry);
  if (known) return known;
  // (none yet where its index is still being made: asked again once `shadowDetailVersion` has moved on)
  const index = cards ? ribbonIndex(geometry) : foe ? farFoeIndex(geometry) : farIndex(geometry);
  if (!index) return null;
  const coarse = new Geometry();
  for (const name of Object.keys(geometry.attributes)) coarse.setAttribute(name, geometry.attributes[name]);
  coarse.setIndex(new Attribute(index, 1));
  coarse.boundingSphere = geometry.boundingSphere;
  coarse.boundingBox = geometry.boundingBox;
  // (named and marked as its own: the lab finds a piece by them, and a hero seen from above, built afresh, drew his
  // hood's coarse one, where `lab hood` found no hood)
  coarse.name = geometry.name;
  // (kept with the geometry it's of: let go by nothing, as a shared geometry is)
  coarse.userData = { ...geometry.userData, shared: true };
  coarseOf.set(geometry, coarse);
  return coarse;
}

/** Whether `mesh` can draw from fewer triangles: one material. */
function goesCoarse(mesh: Mesh): boolean {
  if (!mesh.isMesh || (mesh as InstancedMesh).isInstancedMesh) return false;
  if (Array.isArray(mesh.material)) return false;
  return true;
}

/** `root`'s meshes (a hero's model), or the meshes listed (a foe's body drawn as one: `foe`, at its own looser
 *  detail), drawn coarse from afar. */
export function farDetail(root: Node | readonly Mesh[], foe = false): FarDetail {
  /** each mesh that goes coarse, with its own geometry and its coarse one */
  let pairs: [Mesh, Geometry, Geometry][] = [];
  /** the pairs whose coarse geometry is still to be handed over, the first first */
  let waiting: [Mesh, Geometry, Geometry][] = [];
  let found = -1;
  /** whether every mesh's fewer triangles were settled as they were found (`detailSettled`), and whether every
   *  triangle was held whole then: found again at a new `shadowDetailVersion` only if not, or if that's changed */
  let settled = false;
  let wasWhole = false;
  let far = false;

  const show = (coarse: boolean): void => {
    for (const [mesh, whole, fewer] of pairs) mesh.geometry = coarse && handed.has(fewer) ? fewer : whole;
    far = coarse;
  };

  /** Some of the coarse geometries still waiting handed over: whether any was. */
  const handOver = (): boolean => {
    const prepare = farHandOver.prepare;
    let left = handCastersOver(frameBudget()), any = false;
    while (waiting.length && left > 0) {
      const [mesh, , fewer] = waiting.shift()!;
      if (handed.has(fewer)) continue;
      // (a stand-in drawing it as the mesh would: the engine keys what it's handed by the geometry)
      const standIn = new Mesh(fewer, mesh.material);
      standIn.name = `${mesh.name} afar`;
      prepare?.([standIn]);
      handed.add(fewer);
      left -= fewer.attributes.position.count;
      any = true;
    }
    budgetLeft = left;
    return any;
  };

  /** The meshes found again (the simplifier has loaded, a harness's hold): each whole meanwhile. */
  const find = (): void => {
    const wholeChanged = found >= 0 && wasWhole !== shadowsWhole();
    show(false);
    pairs = [];
    waiting = [];
    found = shadowDetailVersion();
    settled = true;
    wasWhole = shadowsWhole();
    const visit = (object: Node): void => {
      const mesh = object as Mesh;
      if (!goesCoarse(mesh)) return;
      const mat = mesh.material as Material;
      wholeOf.set(mesh, mesh.geometry);
      if (foe && mat.colorWrite === false) foeCaster.add(mesh);
      if (mat.colorWrite === false) {
        const use = foe ? 'foeShadow' : 'shadow';
        if (wasWhole) {
          if (wholeChanged) mesh.redraw();
          return;
        }
        if (!detailSettled(mesh.geometry, use)) {
          settled = false;
          // Kick off simplification immediately so shadow casters don't wait for a later redraw.
          if (foe) coarseFoeIndex(mesh.geometry);
          else coarseIndex(mesh.geometry);
        } else if (!casterHanded(mesh) || wholeChanged) {
          // Index is ready (or whole-shadows toggled back off): prompt `Draws` to pick up the simplified caster.
          casterGeometry(mesh);
          mesh.redraw();
        }
        return;
      }
      const cards = mat.alphaTest > 0;
      if (!cards && !detailSettled(mesh.geometry, foe ? 'foe' : 'far')) settled = false;
      const fewer = coarseGeometry(mesh.geometry, cards, foe);
      if (!fewer) return;
      pairs.push([mesh, mesh.geometry, fewer]);
      if (!handed.has(fewer)) waiting.push([mesh, mesh.geometry, fewer]);
    };
    if (Array.isArray(root)) root.forEach(visit);
    else (root as Node).traverse(visit);
  };

  return {
    get far() { return far; },
    get meshes() { return pairs.length; },
    update(distance) {
      // (the Rust engine draws each part on its own: fewer triangles from afar)
      // (only tick simplifier or upload queues when work is actually pending: avoids 300+ DOM/budget checks per frame)
      if (detailPending()) tickDetail();
      const ver = shadowDetailVersion();
      if (found !== ver && (!settled || wasWhole !== shadowsWhole())) find();
      const coarse = farDetailOn.on && distance > (far ? FAR.back : FAR.out);
      const needsHandOver = waiting.length > 0 || castersWaiting.length > 0
        || (castersBuilding.size > 0 && castersBuildingVersion !== ver);
      // (those handed over this frame go coarse with the rest)
      if (needsHandOver && handOver() && coarse) show(true);
      else if (coarse !== far) show(coarse);
    },
    dispose() {
      show(false);
      pairs = [];
      waiting = [];
    },
  };
}
