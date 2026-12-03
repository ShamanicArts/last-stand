// A creature's body drawn as one under the engine: its kind's pieces merged per material once, in the kind's bind
// pose (`crowd.ts`'s merge: a rigid piece skinned whole to the joint it hangs on, a skinned piece kept on its bones),
// and each body drawn as a skinned mesh a material on its own joints. The crowd's draw is a shader of three's, which
// the engine never runs, so under the engine every body was drawn piece by piece: 31 to 50 meshes a foe, each walked,
// written as a record and its material asked after every frame (from play, a party at wave 36 of the Crypt at 12
// frames a second on a laptop, 2,668 draws; `lab perf --wave 36`: of a frame's 1,532 records 1,288 were the foes'
// pieces). Now a foe is a record a material, some 9, and the engine batches a kind's alike records into one draw.
// What a foe's look changes through is the crowd's rule (its kit's uniforms and its materials' `emissiveIntensity`:
// each body draws with its own materials, so both reach it); a mesh hidden or a material swapped on one foe shows on
// none. Its pieces stay where they hang, on a layer no camera draws (`CROWD_LAYER`), for what reads them (an arrow
// lodged in one, the aim's hulls, the outline). `--tune bodyAsOne.on=0` draws each piece on its own again.
import {
  AttachedBindMode, Attribute, Bone, DetachedBindMode, Geometry, LitMaterial, Mat3, Mat4, Material, Mesh, Node, Side,
  Skeleton, SkinnedMesh,
} from '../../engine/api/index.ts';
import { G } from '../../state';
import { CROWD_LAYER } from '../../core/layers';
import { tunable } from '../../core/tuning';
import { syncCrowdUnder } from '../../engine/crowd';
import { mulberry } from '../../util';
import type { Model } from '../../types';
import { baseOf, castsOf, piecesOf, placeAll, turnAll, type CrowdBody } from './crowd';
import { farDetail, setWholeGeometry, type FarDetail } from './farDetail';

/** whether a creature's body is drawn as one under the engine (1) or piece by piece (0), as its body joins; and
 *  whether its pieces, unseen, are left unplaced from frame to frame (1), placed where they're read
 *  (`placeUnplaced`), or placed every frame as before (0) */
export const BODY_AS_ONE = tunable('bodyAsOne', { on: 1, unplaced: 1 });

/** whether a body drawn as one goes coarse from afar as a hero does (`farDetail.ts`; 0: every triangle at any
 *  distance, to compare). From above, at a laptop's pixels on the lent 3060, a crowd's depth alone was 1.24 ms */
export const FAR_FOES = tunable('farFoes', { on: 1 });

/** One kind's merge: its joints' inverse bind matrices, of a body's pieces the one hung on each rigid joint and
 *  the one whose material each scene slot takes, the side of each shadow-only caster slot, how many pieces a body has,
 *  and each slot's geometry (scene slots first, then unified shadow-only caster slots). */
interface Kind {
  inverses: Mat4[];
  jointFrom: number[];
  /** piece index for each scene slot (one per unique material, `castShadow = false`) */
  slotFrom: number[];
  /** side for each unified `SHADOW_ONLY` caster slot (appended after scene slots) */
  shadowSides: Side[];
  /** contiguous vertex ranges `[start, count)` of each member inside each shadow caster geometry */
  shadowRanges: { start: number; count: number }[][];
  /** cached indexed geometries per shadow slot and active-member bitmask (sharing the slot's vertex buffers) */
  shadowMasked: Map<string, Geometry>[];
  pieces: number;
  geometries: Geometry[];
  /** of a body's pieces, those each slot merged, in the order it laid them (scene slots, then shadow slots) */
  members: number[][];
  /** how far from its root a body of the kind reaches at its root's scale of 1, in its bind pose */
  reach: number;
}

/** A body drawn as one: its meshes (scene slots, then shadow-only caster slots), and the skeleton they share. */
interface Drawn {
  kind: Kind;
  meshes: SkinnedMesh[];
  /** unified `SHADOW_ONLY` caster slots, their original pieces, and last applied active-member mask */
  shadowCasters: { mesh: SkinnedMesh; sIdx: number; pieces: Mesh[]; mask: string }[];
  skeleton: Skeleton;
  /** its pieces left unplaced from frame to frame, none if they're placed */
  unplaced: Mesh[];
  /** its pieces, and the layers each was on before it was put on the crowd's */
  pieces: readonly Mesh[];
  layers: readonly number[];
  /** how far from its root it reaches, at its root's scale of 1 (its kind's, a limb flung out and its shadow) */
  reach: number;
  /** its meshes drawn from fewer triangles from afar: its kind's coarse geometry, shared by every body of it */
  far: FarDetail;
  /** cached `body.castsShadow` and `shadowGen` from last `syncAsOneShadows` pass */
  lastCasts: boolean;
  lastShadowGen: number;
}

/** Incremented when piece-level shadow casting changes (e.g. quality level change in `core/quality.ts`). */
let shadowGen = 0;
export function markBodyShadowsDirty(): void { shadowGen++; }
export function bodyShadowGen(): number { return shadowGen; }

/** A body drawn as one as the engine's nodes take it (`engine/bodies.ts`): its meshes, its joints (the skeleton's
 *  bones, in its order) and how far from its root it reaches. */
export interface AsOne {
  readonly meshes: readonly SkinnedMesh[];
  skeleton: Skeleton;
  reach: number;
}

/** A piece in its slot: the mesh, and the joint it hangs on (-1: skinned on the skeleton's bones). */
export interface Part {
  mesh: Mesh;
  joint: number;
  /** its place among the body's pieces */
  k: number;
}

/** Shared plain shadow-only materials (by face culling side) for unified caster slots across all merged bodies. */
const shadowMaterials = new Map<Side, LitMaterial>();
export function shadowOnlyMaterial(side: Side): LitMaterial {
  let mat = shadowMaterials.get(side);
  if (!mat) {
    mat = new LitMaterial({ colorWrite: false, side });
    mat.name = `shadow-only-${side}`;
    shadowMaterials.set(side, mat);
  }
  return mat;
}

const kinds = new Map<string, Kind>();
const drawn = new Map<CrowdBody, Drawn>();
/** what the bodies' meshes hang under: the scene, never a body's own root, whose readers (the aim's hulls, an
 *  arrow's lodging) walk its meshes */
let holder: Node | null = null;
const IDENTITY = new Mat4();
/** how far past the camera's view a body is still drawn, m (the engine culls it by its reach and this): for its
 *  shadow, which falls into the view from off it */
const SHADOW_MARGIN = 8;
/** a body's reach past its bind pose's, for a limb flung out in a blow or a fall */
const REACH_SLACK = 1.5;
const scratchPlace = new Mat4();
const scratchNormalMatrix = new Mat3();

/** The group the bodies' meshes hang under, added to the scene the first time it's asked for. */
function holderOf(): Node {
  if (!holder) {
    holder = madeAside(() => new Node());
    holder.name = 'bodies as one';
    holder.matrixAutoUpdate = false;
    G.scene.add(holder);
  }
  return holder;
}

/** the random numbers the bodies' own three.js objects draw their ids from */
const ownRandom = mulberry(0xb0d1e5);

/**
 * What `make` returns, made with `Math.random` drawing from a stream of the bodies' own: each three.js object draws
 * random numbers for its id, and a body joining mid-fight took them from the game's, so every roll after it (a foe's
 * attack, its aim) came out otherwise, and two pictures of the same fight drawn as one and piece by piece differed.
 */
function madeAside<T>(make: () => T): T {
  const random = Math.random;
  Math.random = ownRandom;
  try {
    return make();
  } finally {
    Math.random = random;
  }
}

/** The kind of `model` (its pieces `pieces`) merged: its joints, and each slot's geometry. Null where its skinned
 *  pieces don't share one skeleton. */
function kindOf(model: Model, pieces: Mesh[]): Kind | null {
  model.root.updateMatrixWorld(true);
  const rootInv = model.root.matrixWorld.clone().invert();
  const skinned = pieces.filter((piece) => (piece as SkinnedMesh).isSkinnedMesh) as SkinnedMesh[];
  const skeleton = skinned[0]?.skeleton;
  if (skinned.some((piece) => piece.skeleton !== skeleton)) return null;
  const inverses = skeleton ? skeleton.boneInverses.map((inverse) => inverse.clone()) : [];
  const jointFrom: number[] = [];
  const slotFrom: number[] = [];
  const parts: Part[][] = [];
  const shadowSides: Side[] = [];
  const shadowParts: Part[][] = [];
  const jointOf = new Map<Node, number>();
  // Scene slots group solely by material (shadows are cast by unified SHADOW_ONLY caster slots below, so small
  // non-casting pieces no longer split scene materials into duplicate slots).
  const slotOf = new Map<string, number>();
  const shadowSlotOf = new Map<Side, number>();
  pieces.forEach((mesh, k) => {
    const base = baseOf(model, mesh.material as Material)!;
    const key = base.uuid;
    let slot = slotOf.get(key);
    if (slot === undefined) {
      slot = slotFrom.push(k) - 1;
      slotOf.set(key, slot);
      parts.push([]);
    }
    let joint = -1;
    if (!(mesh as SkinnedMesh).isSkinnedMesh) {
      const parent = mesh.parent!;
      joint = jointOf.get(parent) ?? -1;
      if (joint < 0) {
        joint = inverses.length;
        jointOf.set(parent, joint);
        jointFrom.push(k);
        inverses.push(new Mat4().multiplyMatrices(rootInv, parent.matrixWorld).invert());
      }
    }
    const part: Part = { mesh, joint, k };
    parts[slot].push(part);
    if (castsOf(mesh)) {
      const side = base.side;
      let sSlot = shadowSlotOf.get(side);
      if (sSlot === undefined) {
        sSlot = shadowSides.push(side) - 1;
        shadowSlotOf.set(side, sSlot);
        shadowParts.push([]);
      }
      shadowParts[sSlot].push(part);
    }
  });
  const shadowRanges: { start: number; count: number }[][] = [];
  const shadowMasked: Map<string, Geometry>[] = [];
  const geometries = [
    ...parts.map((list, slot) => {
      const base = baseOf(model, pieces[slotFrom[slot]].material as Material)!;
      return mergeParts(list, rootInv, base.vertexColors);
    }),
    ...shadowParts.map((list) => {
      const ranges: { start: number; count: number }[] = [];
      shadowRanges.push(ranges);
      shadowMasked.push(new Map());
      return mergeParts(list, rootInv, false, ranges);
    }),
  ];
  const reach = Math.max(...geometries.map((geometry) => {
    const bounds = geometry.boundingSphere!;
    return bounds.center.length() + bounds.radius;
  }));
  const members = [
    ...parts.map((list) => list.map((part) => part.k)),
    ...shadowParts.map((list) => list.map((part) => part.k)),
  ];
  return {
    inverses, jointFrom, slotFrom, shadowSides, shadowRanges, shadowMasked, pieces: pieces.length, geometries, members,
    reach,
  };
}

/** Next power of two >= `n`, for the vertex-welding hash table. */
function nextPow2(n: number): number {
  let size = 256;
  while (size < n) size *= 2;
  return size;
}

/**
 * A slot's pieces merged into one indexed skinned geometry in the kind's bind pose, its vertices in the root's space:
 * a rigid piece put where it hangs at rest and skinned whole to its joint, a skinned piece kept on its bones.
 * Coincident vertices with matching attributes are welded so Bulwark skins ~3-4x fewer vertices and `meshoptimizer`
 * can collapse shared edges cleanly. Shared by every body of the kind, never disposed (`userData.shared`).
 */
export function mergeParts(
  list: Part[], rootInv: Mat4, colours: boolean, ranges?: { start: number; count: number }[],
): Geometry {
  let rawVerts = 0;
  let totalIndices = 0;
  let colourSize = 0;
  for (let n = 0; n < list.length; n++) {
    const g = list[n].mesh.geometry;
    const vCount = g.attributes.position.count;
    rawVerts += vCount;
    totalIndices += g.index ? g.index.count : vCount;
    if (colours && !colourSize && g.attributes.color) colourSize = g.attributes.color.itemSize;
  }

  const keepUv = !ranges;
  const position = new Float32Array(rawVerts * 3);
  const normal = new Float32Array(rawVerts * 3);
  const uv = new Float32Array(rawVerts * 2);
  const colour = new Float32Array(rawVerts * colourSize);
  const skinIndex = new Uint16Array(rawVerts * 4);
  const skinWeight = new Float32Array(rawVerts * 4);
  const indices = new Uint32Array(totalIndices);

  const tableSize = nextPow2(rawVerts * 2);
  const tableMask = tableSize - 1;
  const bucketHead = new Int32Array(tableSize).fill(-1);
  const bucketNext = new Int32Array(rawVerts);

  let scratchPos = new Float32Array(0);
  let scratchNorm = new Float32Array(0);
  let unique = 0;
  let iAt = 0;

  for (let n = 0; n < list.length; n++) {
    const { mesh, joint } = list[n];
    const g = mesh.geometry;
    const vCount = g.attributes.position.count;
    const gIdx = g.index;
    const iCount = gIdx ? gIdx.count : vCount;
    const iStart = iAt;
    if (ranges) ranges.push({ start: iStart, count: iCount });
    if (vCount === 0 || iCount === 0) continue;

    if (scratchPos.length < vCount * 3) {
      scratchPos = new Float32Array(vCount * 3);
      scratchNorm = new Float32Array(vCount * 3);
    }

    const skin = joint < 0 ? mesh as SkinnedMesh : null;
    const place = skin ? scratchPlace.copy(skin.bindMatrix) : scratchPlace.multiplyMatrices(rootInv, mesh.matrixWorld);
    scratchNormalMatrix.getNormalMatrix(place);
    placeAll(g.attributes.position, place, scratchPos, 0);
    turnAll(g.attributes.normal, scratchNormalMatrix, scratchNorm, 0);

    const uvs = keepUv ? g.attributes.uv : undefined;
    const cols = colourSize ? g.attributes.color : undefined;
    const sIdxAttr = skin ? g.attributes.skinIndex : undefined;
    const sWtAttr = skin ? g.attributes.skinWeight : undefined;

    const remap = new Uint32Array(vCount);
    for (let i = 0; i < vCount; i++) {
      const px = scratchPos[i * 3], py = scratchPos[i * 3 + 1], pz = scratchPos[i * 3 + 2];
      const nx = scratchNorm[i * 3], ny = scratchNorm[i * 3 + 1], nz = scratchNorm[i * 3 + 2];
      const u = uvs ? uvs.getX(i) : 0;
      const v = uvs ? uvs.getY(i) : 0;
      const si0 = sIdxAttr ? sIdxAttr.getComponent(i, 0) : joint;
      const si1 = sIdxAttr ? sIdxAttr.getComponent(i, 1) : 0;
      const si2 = sIdxAttr ? sIdxAttr.getComponent(i, 2) : 0;
      const si3 = sIdxAttr ? sIdxAttr.getComponent(i, 3) : 0;
      const sw0 = sWtAttr ? sWtAttr.getComponent(i, 0) : 1;
      const sw1 = sWtAttr ? sWtAttr.getComponent(i, 1) : 0;
      const sw2 = sWtAttr ? sWtAttr.getComponent(i, 2) : 0;
      const sw3 = sWtAttr ? sWtAttr.getComponent(i, 3) : 0;

      const qx = Math.round(px * 1e4);
      const qy = Math.round(py * 1e4);
      const qz = Math.round(pz * 1e4);
      const h = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & tableMask;

      let match = -1;
      for (let cand = bucketHead[h]; cand !== -1; cand = bucketNext[cand]) {
        const c3 = cand * 3;
        if (Math.abs(position[c3] - px) > 1e-4 || Math.abs(position[c3 + 1] - py) > 1e-4
          || Math.abs(position[c3 + 2] - pz) > 1e-4) continue;
        if (Math.abs(normal[c3] - nx) > 1e-3 || Math.abs(normal[c3 + 1] - ny) > 1e-3
          || Math.abs(normal[c3 + 2] - nz) > 1e-3) continue;
        if (keepUv && (Math.abs(uv[cand * 2] - u) > 1e-4 || Math.abs(uv[cand * 2 + 1] - v) > 1e-4)) continue;
        const c4 = cand * 4;
        if (skinIndex[c4] !== si0 || skinIndex[c4 + 1] !== si1 || skinIndex[c4 + 2] !== si2
          || skinIndex[c4 + 3] !== si3) continue;
        if (Math.abs(skinWeight[c4] - sw0) > 1e-3 || Math.abs(skinWeight[c4 + 1] - sw1) > 1e-3
          || Math.abs(skinWeight[c4 + 2] - sw2) > 1e-3 || Math.abs(skinWeight[c4 + 3] - sw3) > 1e-3) continue;
        if (colourSize && cols) {
          let colMatch = true;
          const cc = cand * colourSize;
          for (let c = 0; c < colourSize; c++) {
            if (Math.abs(colour[cc + c] - cols.getComponent(i, c)) > 1e-3) { colMatch = false; break; }
          }
          if (!colMatch) continue;
        }
        match = cand;
        break;
      }

      if (match >= 0) {
        remap[i] = match;
      } else {
        const idx = unique++;
        const o3 = idx * 3;
        position[o3] = px; position[o3 + 1] = py; position[o3 + 2] = pz;
        normal[o3] = nx; normal[o3 + 1] = ny; normal[o3 + 2] = nz;
        if (keepUv) { uv[idx * 2] = u; uv[idx * 2 + 1] = v; }
        if (colourSize && cols) {
          const oc = idx * colourSize;
          for (let c = 0; c < colourSize; c++) colour[oc + c] = cols.getComponent(i, c);
        }
        const o4 = idx * 4;
        skinIndex[o4] = si0; skinIndex[o4 + 1] = si1; skinIndex[o4 + 2] = si2; skinIndex[o4 + 3] = si3;
        skinWeight[o4] = sw0; skinWeight[o4 + 1] = sw1; skinWeight[o4 + 2] = sw2; skinWeight[o4 + 3] = sw3;
        bucketNext[idx] = bucketHead[h];
        bucketHead[h] = idx;
        remap[i] = idx;
      }
    }

    if (gIdx) {
      for (let i = 0; i < iCount; i++) indices[iAt++] = remap[gIdx.getX(i)];
    } else {
      for (let i = 0; i < iCount; i++) indices[iAt++] = remap[i];
    }
  }

  const out = new Geometry();
  out.setAttribute('position', new Attribute(position.slice(0, unique * 3), 3));
  out.setAttribute('normal', new Attribute(normal.slice(0, unique * 3), 3));
  out.setAttribute('uv', new Attribute(uv.slice(0, unique * 2), 2));
  if (colourSize) out.setAttribute('color', new Attribute(colour.slice(0, unique * colourSize), colourSize));
  out.setAttribute('skinIndex', new Attribute(skinIndex.slice(0, unique * 4), 4));
  out.setAttribute('skinWeight', new Attribute(skinWeight.slice(0, unique * 4), 4));
  out.setIndex(new Attribute(indices, 1));
  out.computeBoundingSphere();
  out.userData.shared = true;
  return out;
}

/** `body`'s scene slot `slot` as a skinned mesh on `skeleton`, in its own material (shadows handled by caster slots). */
function slotMesh(kind: Kind, slot: number, body: CrowdBody, pieces: Mesh[], skeleton: Skeleton,
  ): SkinnedMesh {
  const model = body.model;
  const piece = pieces[kind.slotFrom[slot]];
  const mesh = new SkinnedMesh(kind.geometries[slot], baseOf(model, piece.material as Material)!);
  mesh.name = `${model.root.userData.crowdKind as string} as one`;
  // (whose body it draws, for what counts a body's meshes: `tools/lab/page/bodyRecords.ts`)
  mesh.userData.bodyOf = model.root;
  // (its vertices are skinned into the world by its joints: its own matrix stays the scene's)
  mesh.matrixAutoUpdate = false;
  mesh.matrixWorldAutoUpdate = false;
  // (bound detached and its matrix never remade: attached, three inverted its identity every frame, 306 a frame
  // at wave 36)
  mesh.bindMode = DetachedBindMode;
  mesh.bind(skeleton, IDENTITY);
  mesh.updateMatrixWorld = () => undefined;
  mesh.frustumCulled = false;
  // (met by no ray: its pieces, where they hang, are what a ray meets, an arrow or a foot finding the floor)
  mesh.raycast = () => undefined;
  mesh.receiveShadow = true;
  mesh.layers.mask = piece.layers.mask;
  mesh.castShadow = false;
  // (drawn on its body's root's node, shown as it is and culled there by the body's reach: `engine/draws.ts`)
  mesh.userData.drawnOn = model.root;
  mesh.userData.reach = kind.reach + REACH_SLACK + SHADOW_MARGIN;
  return mesh;
}

/** Whether `node` and every ancestor up to `root` is visible. */
function shownUnder(node: Node, root: Node): boolean {
  for (let p: Node | null = node; p; p = p.parent) {
    if (!p.visible) return false;
    if (p === root) return true;
  }
  return false;
}

/** Computes the active-member mask for a shadow bucket: `'0'` (none), `'1'` (all), or a per-piece bitstring. */
function shadowMaskOf(casts: boolean, pieces: readonly Mesh[], root: Node): string {
  if (!casts) return '0';
  let active = 0;
  for (let i = 0; i < pieces.length; i++) {
    if (pieces[i].castShadow && shownUnder(pieces[i], root)) active++;
  }
  if (active === 0) return '0';
  if (active === pieces.length) return '1';
  let mask = '';
  for (let i = 0; i < pieces.length; i++) {
    mask += pieces[i].castShadow && shownUnder(pieces[i], root) ? '1' : '0';
  }
  return mask;
}

/** Returns a cached indexed geometry sharing `kind`'s shadow vertex buffers for a mixed active-member bitmask. */
function maskedShadowGeometry(kind: Kind, sIdx: number, mask: string): Geometry {
  const cache = kind.shadowMasked[sIdx];
  const existing = cache.get(mask);
  if (existing) return existing;
  const base = kind.geometries[kind.slotFrom.length + sIdx];
  const ranges = kind.shadowRanges[sIdx];
  let total = 0;
  for (let i = 0; i < ranges.length; i++) if (mask.charCodeAt(i) === 49) total += ranges[i].count;
  const baseIdx = base.index!.array as Uint32Array;
  const idx = new Uint32Array(total);
  let at = 0;
  for (let i = 0; i < ranges.length; i++) {
    if (mask.charCodeAt(i) !== 49) continue;
    const { start, count } = ranges[i];
    for (let k = 0; k < count; k++) idx[at++] = baseIdx[start + k];
  }
  const geo = madeAside(() => {
    const g = new Geometry();
    for (const name of Object.keys(base.attributes)) g.setAttribute(name, base.attributes[name]);
    g.setIndex(new Attribute(idx, 1));
    g.boundingSphere = base.boundingSphere;
    g.boundingBox = base.boundingBox;
    g.userData.shared = true;
    g.userData.fullIndex = base.index;
    return g;
  });
  cache.set(mask, geo);
  return geo;
}

/** Unified `SHADOW_ONLY` caster slot for `body`: merges all casting pieces of one face-culling side into a single
 *  batched shadow draw with a plain `colorWrite: false` material. */
function shadowSlotMesh(kind: Kind, shadowIdx: number, body: CrowdBody, pieces: Mesh[], skeleton: Skeleton,
  ): { mesh: SkinnedMesh; sIdx: number; pieces: Mesh[]; mask: string } {
  const model = body.model;
  const geoIdx = kind.slotFrom.length + shadowIdx;
  const memberPieces = kind.members[geoIdx].map((k) => pieces[k]);
  const mask = shadowMaskOf(body.castsShadow, memberPieces, model.root);
  const active = mask !== '0';
  const geo = mask === '1' || mask === '0' ? kind.geometries[geoIdx] : maskedShadowGeometry(kind, shadowIdx, mask);
  const mesh = new SkinnedMesh(geo, shadowOnlyMaterial(kind.shadowSides[shadowIdx]));
  mesh.name = `${model.root.userData.crowdKind as string} shadow as one`;
  mesh.userData.bodyOf = model.root;
  mesh.matrixAutoUpdate = false;
  mesh.matrixWorldAutoUpdate = false;
  mesh.bindMode = DetachedBindMode;
  mesh.bind(skeleton, IDENTITY);
  mesh.updateMatrixWorld = () => undefined;
  mesh.frustumCulled = false;
  mesh.raycast = () => undefined;
  mesh.receiveShadow = false;
  mesh.layers.mask = memberPieces[0].layers.mask;
  mesh.castShadow = active;
  mesh.visible = active;
  mesh.userData.drawnOn = model.root;
  mesh.userData.reach = kind.reach + REACH_SLACK + SHADOW_MARGIN;
  return { mesh, sIdx: shadowIdx, pieces: memberPieces, mask };
}

/**
 * `body` drawn as one from now on (its pieces put on `CROWD_LAYER`): false where it isn't a creature whose kind shares
 * its geometry, or its pieces aren't its kind's, which is then drawn piece by piece.
 */
export function drawAsOne(body: CrowdBody): boolean {
  const model = body.model;
  const name = model.root.userData.crowdKind as string | undefined;
  if (!BODY_AS_ONE.on || !name || drawn.has(body)) return false;
  const pieces = mergedPieces(model);
  if (!pieces.length) return false;
  let kind = kinds.get(name);
  if (!kind) {
    const made = madeAside(() => kindOf(model, pieces));
    if (!made) return false;
    kind = made;
    kinds.set(name, kind);
  }
  if (pieces.length !== kind.pieces) return false;
  const skinned = pieces.find((piece) => (piece as SkinnedMesh).isSkinnedMesh) as SkinnedMesh | undefined;
  const bones = skinned?.skeleton.bones ?? [];
  const joints = [...bones, ...kind.jointFrom.map((k) => pieces[k].parent!)] as Bone[];
  const { skeleton, meshes, shadowCasters } = madeAside(() => {
    const made = new Skeleton(joints, kind.inverses.map((inverse) => inverse.clone()));
    const sceneMeshes = kind.slotFrom.map((_, slot) => slotMesh(kind, slot, body, pieces, made));
    const casters = kind.shadowSides.map((_, sIdx) => shadowSlotMesh(kind, sIdx, body, pieces, made));
    return { skeleton: made, meshes: [...sceneMeshes, ...casters.map((c) => c.mesh)], shadowCasters: casters };
  });
  const layers = pieces.map((piece) => piece.layers.mask);
  for (const piece of pieces) piece.layers.set(CROWD_LAYER);
  // Tag shadow members and their ancestors up to `model.root` so direct `.visible`/`.castShadow` changes dirty masks.
  for (const caster of shadowCasters) {
    for (const piece of caster.pieces) {
      for (let p: Node | null = piece; p; p = p.parent) {
        p.userData.shadowMember = true;
        if (p === model.root) break;
      }
    }
  }
  holderOf().add(...meshes);
  const unplaced = BODY_AS_ONE.unplaced ? pieces : [];
  for (const piece of unplaced) leaveUnplaced(piece);
  const far = farDetail(meshes, true);
  const reach = kind.reach + REACH_SLACK + SHADOW_MARGIN;
  drawn.set(body, {
    kind, meshes, shadowCasters, skeleton, unplaced, pieces, layers,
    reach, far, lastCasts: body.castsShadow, lastShadowGen: shadowGen,
  });
  return true;
}

/** `body`'s meshes told how far the camera is (m), each frame: coarse past `FAR.out`, its own within `FAR.back`. */
export function farAsOne(body: CrowdBody, distance: number): void {
  drawn.get(body)?.far.update(FAR_FOES.on ? distance : 0);
}

/**
 * `piece` passed over by the frame's placing (`placeShown` in `engine/bridge.ts`), its place in the world made only
 * where something reads it (`placeUnplaced`). Placed every frame, a foe's 31 to 50 pieces cost the frame as much
 * again as its body drawn as one saved (wave 36's 34 foes: the render's matrices 0.92 s of a run's 3.5 s in the
 * bridge's draw, its records 0.85). Its own flags are three's as before, so whatever asks three for fresh matrices
 * (`updateMatrixWorld(true)`) still has them: with the flags off, the lab's head aim read every foe's skull where it
 * stood as it joined, and a husk's head shot struck its body.
 */
function leaveUnplaced(piece: Mesh): void {
  piece.userData.unplaced = true;
}

/** `piece` placed by the frame again, as its body leaves being drawn as one. */
function placedAgain(piece: Mesh): void {
  delete piece.userData.unplaced;
  piece.matrixWorldNeedsUpdate = true;
}

/**
 * Every unplaced piece under `root` put where its joint holds it now (its joint as last placed): what reads a foe's
 * pieces asks for this first (an arrow's ray, the aim's, the outline). A skinned piece's bind is kept attached.
 */
export function placeUnplaced(root: Node): void {
  syncCrowdUnder(root);
  root.traverse((object) => {
    if (!object.userData.unplaced || !object.parent) return;
    if (object.matrixAutoUpdate) object.updateMatrix();
    object.matrixWorld.multiplyMatrices(object.parent.matrixWorld, object.matrix);
    const skinned = object as SkinnedMesh;
    if (skinned.isSkinnedMesh && skinned.bindMode === AttachedBindMode) {
      skinned.bindMatrixInverse.copy(skinned.matrixWorld).invert();
    }
  });
}

/** The pieces of `model` a body drawn as one merges: a pooled piece is placed by its own matrix, not its joint's,
 *  and is drawn on its own (`rootCage.ts`). */
const mergedPieces = (model: Model): Mesh[] => piecesOf(model).filter((piece) => !piece.userData.pooled);

/** The pieces each of `body`'s meshes merged, in the order it laid them (none drawn as one): a harness's. */
export function slotPieces(body: CrowdBody): Mesh[][] {
  const kind = kinds.get(body.model.root.userData.crowdKind as string);
  if (!kind || !drawn.has(body)) return [];
  const pieces = mergedPieces(body.model);
  return kind.members.map((list) => list.map((k) => pieces[k]));
}

/** Every body drawn as one now, by its key, for the engine's nodes (`engine/bodies.ts`). */
export function eachAsOne(visit: (body: CrowdBody, one: AsOne) => void): void {
  for (const [body, one] of drawn) visit(body, one);
}

/** Syncs `castShadow`, `visible`, and masked member indices on unified shadow-only caster slots; returns the count of
 *  active merged bodies. Skips bodies whose `castsShadow` and global `shadowGen` have not changed. */
export function syncAsOneShadows(force = false): number {
  const gen = shadowGen;
  for (const [body, one] of drawn) {
    // Skip hidden GPU-swarm foes (their bodyAsOne shadow casters aren't drawn while in swarm batch).
    if (!body.model.root.visible) continue;
    const casts = body.castsShadow;
    if (!force && one.lastShadowGen === gen && casts === one.lastCasts) continue;
    one.lastCasts = casts;
    one.lastShadowGen = gen;
    const root = body.model.root;
    const kind = one.kind;
    const casters = one.shadowCasters;
    for (let i = 0; i < casters.length; i++) {
      const entry = casters[i];
      const mask = shadowMaskOf(casts, entry.pieces, root);
      if (!force && mask === entry.mask) continue;
      entry.mask = mask;
      const active = mask !== '0';
      if (active) {
        const target = mask === '1'
          ? kind.geometries[kind.slotFrom.length + entry.sIdx]
          : maskedShadowGeometry(kind, entry.sIdx, mask);
        if (entry.mesh.geometry !== target) {
          entry.mesh.geometry = target;
          setWholeGeometry(entry.mesh, target);
          entry.mesh.redraw();
        }
      }
      entry.mesh.castShadow = active;
      entry.mesh.visible = active;
    }
  }
  return drawn.size;
}

/** What the bodies' meshes hang under, if any hang yet: the engine's nodes draw them, and hide it from its walk. */
export const holderAsOne = (): Node | null => holder;

/** Whether `body` is drawn as one. */
export const drawnAsOne = (body: CrowdBody): boolean => drawn.has(body);

/** Exposes a body's merged scene slots and skeleton so `swarmBank` can bake a GPU pose bank without re-merging. */
export function asOneSwarmData(body: CrowdBody): {
  skeleton: Skeleton;
  meshes: readonly SkinnedMesh[];
  geometries: readonly Geometry[];
  slotCount: number;
} | null {
  const one = drawn.get(body);
  if (!one) return null;
  return {
    skeleton: one.skeleton,
    meshes: one.meshes,
    geometries: one.kind.geometries,
    slotCount: one.kind.slotFrom.length,
  };
}

/** The meshes `body` is drawn as, none when it's drawn piece by piece: what a harness counts as the body's. */
export const meshesAsOne = (body: CrowdBody): readonly Mesh[] => drawn.get(body)?.meshes ?? [];

/** `body` no longer drawn as one: its meshes out of the scene and its skeleton let go (the geometry is its kind's). */
export function leaveAsOne(body: CrowdBody): void {
  const one = drawn.get(body);
  if (!one) return;
  drawn.delete(body);
  one.far.dispose();
  for (const piece of one.unplaced) placedAgain(piece);
  // (its pieces on their own layers again: left on the crowd's, a body that joined again, the yard's ghost out of
  // its crowd while hidden, made its meshes on the crowd's layer, which no camera draws, and was never seen again)
  one.pieces.forEach((piece, at) => {
    piece.layers.mask = one.layers[at];
  });
  for (const caster of one.shadowCasters) {
    for (const piece of caster.pieces) {
      for (let p: Node | null = piece; p; p = p.parent) {
        delete p.userData.shadowMember;
        if (p === body.model.root) break;
      }
    }
  }
  for (const mesh of one.meshes) mesh.removeFromParent();
  one.skeleton.dispose();
}
