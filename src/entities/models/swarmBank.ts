// GPU pose-banked swarm renderer (Warmap pose_bank architecture):
// Bakes each normal foe kind's real animation clips (idle, walk, attack) once at startup into a compact
// Dual-Quaternion pose bank and merges ALL material slots of that foe kind into ONE single InstancedGeometry
// draw call (using a per-slot material palette + async meshoptimizer farFoeIndex simplification).
import {
  Attribute, Color, DoubleSide, DynamicDrawUsage, type Geometry, InstancedGeometry, InstancedMesh,
  LitMaterial, Mat4, Mesh, Node, Quat, type UnlitMaterial, Vec3,
} from '../../engine/api/index.ts';
import * as shapes from '../../engine/api/shapes/index.ts';
import { SWARM_MAX_SLOTS, attachSwarmLook, type SwarmPaletteEntry } from '../../engine/looks/swarm';
import { G } from '../../state';
import { groundHeight, reliefNow } from '../../world/ground';
import { asOneSwarmData } from './bodyAsOne';
import { farFoeIndex, detailSettled, tickDetail } from './shadowDetail';
import type { CrowdBody } from './crowd';
import type { LegIK } from './ik';
import { additive, type KitLooks } from '../../core/materials';

/** Maximum simultaneous live pooled skeletal rigs for closest visible swarm foes (rest draw via GPU pose bank). */
export const MAX_LIVE_RIGS = 24;

/** Set of enemy IDs allowed to hold a live pooled CPU `LegIK` rig this frame (closest `MAX_LIVE_RIGS` visible foes). */
const featuredLive = new Set<number>();
const prevFeatured = new Set<number>();
const topIds = new Int32Array(128);
const topD2 = new Float32Array(128);

/** Selects at most `MAX_LIVE_RIGS` closest visible alive non-boss foes to the player/camera focus for live `LegIK`;
 *  every other pooled foe renders through the single-draw GPU pose-banked swarm batch. Uses ~15% distance hysteresis
 *  so foes milling near the 24th-closest boundary don't thrash pooled rigs frame-to-frame. */
export function selectFeaturedLive(
  enemies: readonly { id: number; alive: boolean; boss: boolean; guard?: boolean; pos: { x: number; z: number } }[],
  visible?: (e: { id: number; alive: boolean; boss: boolean; guard?: boolean; pos: { x: number; z: number } }) => boolean,
): void {
  prevFeatured.clear();
  for (const id of featuredLive) prevFeatured.add(id);
  featuredLive.clear();
  const cap = Math.min(MAX_LIVE_RIGS, topIds.length);
  if (cap === 0) return;

  const cam = G.camera.position;
  // In top-down view, focus near the player projected toward the camera; in third-person, camera is right behind player.
  const focusX = G.player ? G.player.pos.x * 0.65 + cam.x * 0.35 : cam.x;
  const focusZ = G.player ? G.player.pos.z * 0.65 + cam.z * 0.35 : cam.z;

  let k = 0;
  let worstIdx = 0;
  let worstD2 = -1;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!e.alive || e.boss || e.guard) continue;
    if (visible && !visible(e)) continue;
    const dx = e.pos.x - focusX;
    const dz = e.pos.z - focusZ;
    const rawD2 = dx * dx + dz * dz;
    const d2 = prevFeatured.has(e.id) ? rawD2 * 0.72 : rawD2;
    if (k < cap) {
      topIds[k] = e.id;
      topD2[k] = d2;
      if (d2 > worstD2) { worstD2 = d2; worstIdx = k; }
      k++;
    } else if (d2 < worstD2) {
      topIds[worstIdx] = e.id;
      topD2[worstIdx] = d2;
      worstD2 = -1;
      for (let j = 0; j < cap; j++) {
        if (topD2[j] > worstD2) { worstD2 = topD2[j]; worstIdx = j; }
      }
    }
  }
  for (let j = 0; j < k; j++) featuredLive.add(topIds[j]);
}

export function isFeaturedLive(id: number): boolean {
  return featuredLive.has(id);
}

const IDLE_FRAMES = 8;
const WALK_FRAMES = 12;
const ATTACK_FRAMES = 8;
const SLAM_FRAMES = 8;
const THROW_FRAMES = 8;
const DEAD_FRAMES = 6;
const IDLE_START = 0;
const WALK_START = IDLE_START + IDLE_FRAMES;
const ATTACK_START = WALK_START + WALK_FRAMES;
const SLAM_START = ATTACK_START + ATTACK_FRAMES;
const THROW_START = SLAM_START + SLAM_FRAMES;
const DEAD_START = THROW_START + THROW_FRAMES;
const TOTAL_ROWS = DEAD_START + DEAD_FRAMES;

interface SwarmKind {
  name: string;
  boneStride: number;
  bankMatRows: number;
  bankFloats: number;
  geo: InstancedGeometry;
  mesh: Mesh;
  mat: LitMaterial;
  srcGeos: readonly Geometry[];
  vertOffsets: number[];
  simplified: boolean;
  buf: Float32Array;
  capacity: number;
  count: number;
}

const kinds = new Map<string, SwarmKind | null>();
let holder: Node | null = null;

// Single-draw instanced ground aura rings for ECS elite foes (zero per-elite scene meshes or materials).
let auraMesh: InstancedMesh | null = null;
let auraGeo: Geometry | null = null;
let auraMat: UnlitMaterial | null = null;
let auraCount = 0;
let auraCapacity = 0;
const _auraColor = new Color();

const _rootInv = new Mat4();
const _skinMat = new Mat4();
const _pos = new Vec3();
const _quat = new Quat();
const _scale = new Vec3();
const _rimZero = new Vec3();

function holderOf(): Node {
  if (!holder) {
    holder = new Node();
    holder.name = 'swarmBank';
  }
  if (holder.parent !== G.scene) G.scene.add(holder);
  return holder;
}

function ensureAuraMesh(need: number): InstancedMesh {
  if (auraMesh && need <= auraCapacity) {
    if (auraMesh.parent !== holderOf()) holderOf().add(auraMesh);
    return auraMesh;
  }
  if (!auraGeo) {
    auraGeo = shapes.ring(0.7, 1, 48).rotateX(-Math.PI / 2);
    auraGeo.userData.shared = true;
  }
  if (!auraMat) {
    auraMat = additive(0xffffff, 1.6, 1);
    auraMat.forceSinglePass = true;
  }
  let nextCap = Math.max(128, auraCapacity);
  while (nextCap < need) nextCap *= 2;
  const next = new InstancedMesh(auraGeo, auraMat, nextCap);
  next.name = 'swarm:eliteAuras';
  next.instanceMatrix.setUsage(DynamicDrawUsage);
  next.setColorAt(0, _auraColor.setHex(0xffffff));
  next.frustumCulled = false;
  next.raycast = () => undefined;
  next.count = 0;
  next.visible = false;
  if (auraMesh) {
    if (auraCount > 0) {
      (next.instanceMatrix.array as Float32Array).set(
        (auraMesh.instanceMatrix.array as Float32Array).subarray(0, auraCount * 16),
      );
      if (auraMesh.instanceColor && next.instanceColor) {
        (next.instanceColor.array as Float32Array).set(
          (auraMesh.instanceColor.array as Float32Array).subarray(0, auraCount * 3),
        );
      }
    }
    auraMesh.parent?.remove(auraMesh);
    auraMesh.dispose();
  }
  auraMesh = next;
  auraCapacity = nextCap;
  holderOf().add(next);
  return next;
}

/** Converts a rigid transform Mat4 into a normalized Dual Quaternion written at `out[at..at+7]`. */
function writeDualQuat(m: Mat4, out: Float32Array, at: number): void {
  m.decompose(_pos, _quat, _scale);
  const qx = _quat.x, qy = _quat.y, qz = _quat.z, qw = _quat.w;
  const tx = _pos.x, ty = _pos.y, tz = _pos.z;
  out[at] = qx;
  out[at + 1] = qy;
  out[at + 2] = qz;
  out[at + 3] = qw;
  out[at + 4] = 0.5 * (tx * qw + ty * qz - tz * qy);
  out[at + 5] = 0.5 * (-tx * qz + ty * qw + tz * qx);
  out[at + 6] = 0.5 * (tx * qy - ty * qx + tz * qw);
  out[at + 7] = 0.5 * (-tx * qx - ty * qy - tz * qz);
}

/** Merges all scene slots of a foe kind into ONE InstancedGeometry with slot index in uv.x and 2-bone skin in color. */
function buildMergedSwarmGeometry(srcGeos: readonly Geometry[], slotCount: number): {
  geo: InstancedGeometry;
  vertOffsets: number[];
} {
  let totalVerts = 0;
  let totalIndices = 0;
  const vertOffsets: number[] = [];
  for (let s = 0; s < slotCount; s++) {
    const g = srcGeos[s];
    vertOffsets.push(totalVerts);
    const vCount = (g.attributes.position as Attribute).count;
    totalVerts += vCount;
    totalIndices += g.index ? g.index.count : vCount;
  }

  const posOut = new Float32Array(totalVerts * 3);
  const normOut = new Float32Array(totalVerts * 3);
  const uvOut = new Float32Array(totalVerts * 2);
  const skinCol = new Float32Array(totalVerts * 4);
  const idxOut = new Uint32Array(totalIndices);

  let iAt = 0;
  for (let s = 0; s < slotCount; s++) {
    const g = srcGeos[s];
    const vBase = vertOffsets[s];
    const pos = g.attributes.position as Attribute;
    const norm = g.attributes.normal as Attribute;
    const sIdx = g.attributes.skinIndex as Attribute;
    const sWt = g.attributes.skinWeight as Attribute;
    const vCount = pos.count;
    const slotId = Math.min(s, SWARM_MAX_SLOTS - 1);

    for (let i = 0; i < vCount; i++) {
      const vo = vBase + i;
      posOut[vo * 3] = pos.getX(i);
      posOut[vo * 3 + 1] = pos.getY(i);
      posOut[vo * 3 + 2] = pos.getZ(i);
      normOut[vo * 3] = norm.getX(i);
      normOut[vo * 3 + 1] = norm.getY(i);
      normOut[vo * 3 + 2] = norm.getZ(i);
      uvOut[vo * 2] = slotId;
      uvOut[vo * 2 + 1] = 0;

      let b0 = 0, b1 = 0, w0 = -1, w1 = -1;
      for (let k = 0; k < 4; k++) {
        const w = sWt.getComponent(i, k);
        const b = sIdx.getComponent(i, k);
        if (w > w0) {
          b1 = b0; w1 = w0;
          b0 = b; w0 = w;
        } else if (w > w1) {
          b1 = b; w1 = w;
        }
      }
      if (w0 < 0) { w0 = 1; w1 = 0; }
      if (w1 < 0) w1 = 0;
      const sum = w0 + w1;
      const inv = sum > 1e-6 ? 1 / sum : 1;
      skinCol[vo * 4] = b0;
      skinCol[vo * 4 + 1] = b1;
      skinCol[vo * 4 + 2] = w0 * inv;
      skinCol[vo * 4 + 3] = w1 * inv;
    }

    const gIdx = g.index;
    if (gIdx) {
      for (let i = 0; i < gIdx.count; i++) idxOut[iAt++] = vBase + gIdx.getX(i);
    } else {
      for (let i = 0; i < vCount; i++) idxOut[iAt++] = vBase + i;
    }
  }

  const geo = new InstancedGeometry();
  geo.setAttribute('position', new Attribute(posOut, 3));
  geo.setAttribute('normal', new Attribute(normOut, 3));
  geo.setAttribute('uv', new Attribute(uvOut, 2));
  geo.setAttribute('color', new Attribute(skinCol, 4));
  geo.setIndex(new Attribute(idxOut, 1));
  geo.instanceCount = 0;
  geo.userData.shared = true;
  return { geo, vertOffsets };
}

/** Upgrades a SwarmKind's merged index once async `farFoeIndex` finishes for all its slots (~65-75% triangle cut). */
function trySimplifyKind(kind: SwarmKind): void {
  if (kind.simplified) return;
  const n = kind.srcGeos.length;
  let allSettled = true;
  let totalIndices = 0;
  const perSlot: (Uint32Array | Attribute)[] = [];
  for (let s = 0; s < n; s++) {
    const g = kind.srcGeos[s];
    const coarse = farFoeIndex(g);
    if (!coarse && !detailSettled(g, 'foe')) {
      allSettled = false;
      break;
    }
    if (coarse) {
      perSlot.push(coarse);
      totalIndices += coarse.length;
    } else if (g.index) {
      perSlot.push(g.index);
      totalIndices += g.index.count;
    }
  }
  if (!allSettled) {
    tickDetail();
    return;
  }
  const merged = new Uint32Array(totalIndices);
  let iAt = 0;
  for (let s = 0; s < n; s++) {
    const vBase = kind.vertOffsets[s];
    const src = perSlot[s];
    if (src instanceof Uint32Array) {
      for (let i = 0; i < src.length; i++) merged[iAt++] = vBase + src[i];
    } else if (src) {
      for (let i = 0; i < src.count; i++) merged[iAt++] = vBase + src.getX(i);
    }
  }
  kind.geo.setIndex(new Attribute(merged, 1));
  kind.simplified = true;
}

/** Lazily bakes a foe kind's Dual-Quaternion pose bank and single merged instanced draw once from its real clips. */
export function ensureSwarmKind(type: string, body: CrowdBody): boolean {
  const existing = kinds.get(type);
  if (existing !== undefined) return existing !== null;

  const data = asOneSwarmData(body);
  if (!data || data.slotCount === 0 || data.slotCount > SWARM_MAX_SLOTS) {
    kinds.set(type, null);
    return false;
  }
  for (let s = 0; s < data.slotCount; s++) {
    const mat = data.meshes[s].material as LitMaterial;
    if (mat.vertexColors) {
      kinds.set(type, null);
      return false;
    }
  }

  const { skeleton, meshes, geometries, slotCount } = data;
  const boneCount = skeleton.bones.length;
  const boneStride = (boneCount + 1) & ~1;
  const bankMatRows = (TOTAL_ROWS * boneStride) >>> 1;
  const bankFloats = bankMatRows * 16;
  const initialCap = 128;
  const buf = new Float32Array(bankFloats + initialCap * 16);

  const model = body.model;
  const root = model.root;
  const legs = model.joints?.root.userData.legs as LegIK | undefined;
  const prevLegs = legs ? legs.active : false;
  if (legs) legs.active = false;

  const bakeFrame = (row: number, t: number, phase: number, move: number, actionName: string | null, actionT: number, dead = -1): void => {
    model.animate({
      t,
      dt: 0.05,
      phase,
      move,
      action: actionName ? { name: actionName, t: actionT, hit: 0.5 } : null,
      hit: 0,
      dead,
      boss: undefined,
    });
    root.updateMatrixWorld(true);
    _rootInv.copy(root.matrixWorld).invert();
    const rowBase = row * boneStride * 8;
    for (let b = 0; b < boneCount; b++) {
      _skinMat.multiplyMatrices(_rootInv, skeleton.bones[b].matrixWorld).multiply(skeleton.boneInverses[b]);
      writeDualQuat(_skinMat, buf, rowBase + b * 8);
    }
    if (boneStride > boneCount) {
      buf[rowBase + boneCount * 8 + 3] = 1;
    }
  };

  for (let i = 0; i < IDLE_FRAMES; i++) {
    bakeFrame(IDLE_START + i, (i / IDLE_FRAMES) * 2.5, 0, 0, null, -1);
  }
  for (let i = 0; i < WALK_FRAMES; i++) {
    const frac = i / WALK_FRAMES;
    bakeFrame(WALK_START + i, frac * 1.2, frac * Math.PI * 2, 1, null, -1);
  }
  for (let i = 0; i < ATTACK_FRAMES; i++) {
    const frac = i / Math.max(1, ATTACK_FRAMES - 1);
    bakeFrame(ATTACK_START + i, frac * 0.8, 0, 0, 'attack', frac);
  }
  for (let i = 0; i < SLAM_FRAMES; i++) {
    const frac = i / Math.max(1, SLAM_FRAMES - 1);
    bakeFrame(SLAM_START + i, frac * 1.1, 0, 0, 'slam', frac);
  }
  for (let i = 0; i < THROW_FRAMES; i++) {
    const frac = i / Math.max(1, THROW_FRAMES - 1);
    bakeFrame(THROW_START + i, frac * 0.9, 0, 0, 'throw', frac);
  }
  for (let i = 0; i < DEAD_FRAMES; i++) {
    const frac = i / Math.max(1, DEAD_FRAMES - 1);
    bakeFrame(DEAD_START + i, frac * 0.8, 0, 0, null, -1, frac);
  }

  model.animate({ t: 0, dt: 0, phase: 0, move: 0, action: null, hit: 0, dead: -1 });
  if (legs) {
    legs.reset();
    legs.active = prevLegs;
  }

  const palette: SwarmPaletteEntry[] = [];
  let rim: typeof _rimZero | LitMaterial['color'] = _rimZero;
  let nearGlow = 1;
  for (let s = 0; s < slotCount; s++) {
    const m = meshes[s].material as LitMaterial;
    const ei = (m.emissiveIntensity ?? 1) * (m.emissiveMap ? 0.06 : 1);
    const mapMul = m.map ? 0.8 : 1;
    palette.push({
      baseR: m.color.r * mapMul,
      baseG: m.color.g * mapMul,
      baseB: m.color.b * mapMul,
      roughness: m.roughness,
      emissiveR: m.emissive.r * ei,
      emissiveG: m.emissive.g * ei,
      emissiveB: m.emissive.b * ei,
      metalness: m.metalness,
    });
    const kit = (m as { kitLooks?: KitLooks }).kitLooks;
    if (kit && rim === _rimZero) {
      const rv = kit.rim.value;
      if (rv.r + rv.g + rv.b > 0) {
        rim = rv;
        nearGlow = kit.near.value;
      }
    }
  }

  const srcGeos = geometries.slice(0, slotCount);
  const { geo, vertOffsets } = buildMergedSwarmGeometry(srcGeos, slotCount);
  const mat = new LitMaterial({ color: 0xffffff, roughness: 0.75, metalness: 0, side: DoubleSide });

  const kind: SwarmKind = {
    name: type,
    boneStride,
    bankMatRows,
    bankFloats,
    geo,
    mesh: null as unknown as Mesh,
    mat,
    srcGeos,
    vertOffsets,
    simplified: false,
    buf,
    capacity: initialCap,
    count: 0,
  };

  attachSwarmLook(mat, {
    bankMatRows,
    boneStride,
    nearGlow,
    rim,
    palette,
    list: () => kind.buf.subarray(0, kind.bankFloats + kind.count * 16),
  });

  const mesh = new Mesh(geo, mat);
  mesh.name = `swarm:${type}`;
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.raycast = () => undefined;
  mesh.visible = false;
  kind.mesh = mesh;
  holderOf().add(mesh);

  kinds.set(type, kind);
  return true;
}

export function canSwarmKind(type: string): boolean {
  return !!kinds.get(type);
}

/** Returns the GPU swarm mesh + shared instanced elite aura mesh for `type` so load-time warmup compiles their pipelines. */
export function swarmWarmMeshes(type: string): Node[] {
  const kind = kinds.get(type);
  if (!kind) return [];
  return [kind.mesh, ensureAuraMesh(1)];
}

/** Resets per-frame active counts for all baked swarm kinds and instanced elite auras. */
export function beginSwarmFrame(): void {
  for (const kind of kinds.values()) {
    if (kind) kind.count = 0;
  }
  auraCount = 0;
}

/** Appends one ECS elite ground aura ring into the single-draw instanced ring batch (zero allocation). */
export function pushSwarmAura(
  x: number,
  y: number,
  z: number,
  radius: number,
  rotY: number,
  colorHex: number,
  opacity: number,
): void {
  const mesh = ensureAuraMesh(auraCount + 1);
  const s = radius * 1.6;
  const c = Math.cos(rotY) * s;
  const sn = Math.sin(rotY) * s;
  const m = mesh.instanceMatrix.array as Float32Array;
  const o = auraCount * 16;
  m[o] = c;      m[o + 1] = 0;  m[o + 2] = -sn; m[o + 3] = 0;
  m[o + 4] = 0;  m[o + 5] = s;  m[o + 6] = 0;   m[o + 7] = 0;
  m[o + 8] = sn; m[o + 9] = 0;  m[o + 10] = c;  m[o + 11] = 0;
  m[o + 12] = x; m[o + 13] = y + 0.05; m[o + 14] = z; m[o + 15] = 1;
  mesh.setColorAt(auraCount, _auraColor.setHex(colorHex).multiplyScalar(opacity));
  auraCount++;
}

/** Appends one visible foe into its kind's single-draw GPU swarm instance buffer (16 floats, zero allocation). */
export function pushSwarmFoe(
  type: string,
  x: number,
  y: number,
  z: number,
  yaw: number,
  scale: number,
  phase: number,
  move: number,
  attackT: number,
  time: number,
  dissolve: number,
  frozen: number,
  char: number,
  hit: number,
  actionKind = 1,
): void {
  const kind = kinds.get(type);
  if (!kind) return;

  if (kind.count >= kind.capacity) {
    const nextCap = kind.capacity * 2;
    const nextBuf = new Float32Array(kind.bankFloats + nextCap * 16);
    nextBuf.set(kind.buf);
    kind.buf = nextBuf;
    kind.capacity = nextCap;
  }

  let rowA: number, rowB: number, blendW: number;
  if (attackT >= 0 && actionKind > 0) {
    const start = actionKind === 2 ? SLAM_START : actionKind === 3 ? THROW_START : actionKind === 4 ? DEAD_START : ATTACK_START;
    const frames = actionKind === 2 ? SLAM_FRAMES : actionKind === 3 ? THROW_FRAMES : actionKind === 4 ? DEAD_FRAMES : ATTACK_FRAMES;
    const pos = Math.min(1, Math.max(0, attackT)) * (frames - 1);
    const i0 = Math.floor(pos);
    const i1 = Math.min(frames - 1, i0 + 1);
    rowA = start + i0;
    rowB = start + i1;
    blendW = pos - i0;
  } else if (move > 0.15) {
    const wrapped = ((phase / (Math.PI * 2)) % 1 + 1) % 1;
    const pos = wrapped * WALK_FRAMES;
    const i0 = Math.floor(pos) % WALK_FRAMES;
    const i1 = (i0 + 1) % WALK_FRAMES;
    rowA = WALK_START + i0;
    rowB = WALK_START + i1;
    blendW = pos - Math.floor(pos);
  } else {
    const wrapped = ((time / 2.5) % 1 + 1) % 1;
    const pos = wrapped * IDLE_FRAMES;
    const i0 = Math.floor(pos) % IDLE_FRAMES;
    const i1 = (i0 + 1) % IDLE_FRAMES;
    rowA = IDLE_START + i0;
    rowB = IDLE_START + i1;
    blendW = pos - Math.floor(pos);
  }

  // Local terrain gradient for GPU analytic foot-ground conformity (skip 4x groundHeight probes on flat arenas).
  let slopeX = 0, slopeZ = 0;
  if (reliefNow()) {
    const hDx = groundHeight(x + 0.35, z) - groundHeight(x - 0.35, z);
    const hDz = groundHeight(x, z + 0.35) - groundHeight(x, z - 0.35);
    slopeX = Math.max(-0.6, Math.min(0.6, hDx * (1 / 0.7)));
    slopeZ = Math.max(-0.6, Math.min(0.6, hDz * (1 / 0.7)));
  }

  const o = kind.bankFloats + kind.count * 16;
  const b = kind.buf;
  b[o] = x;
  b[o + 1] = y;
  b[o + 2] = z;
  b[o + 3] = yaw;
  b[o + 4] = scale;
  b[o + 5] = rowA;
  b[o + 6] = rowB;
  b[o + 7] = blendW;
  b[o + 8] = dissolve;
  b[o + 9] = frozen;
  b[o + 10] = char;
  b[o + 11] = hit;
  b[o + 12] = slopeX;
  b[o + 13] = slopeZ;
  b[o + 14] = 0;
  b[o + 15] = 1;
  kind.count++;
}

/** Finalizes GPU instance counts, visibility, and async mesh simplification for every swarm kind. */
export function endSwarmFrame(): void {
  if (holder && holder.parent !== G.scene) G.scene.add(holder);
  for (const kind of kinds.values()) {
    if (!kind) continue;
    if (!kind.simplified) trySimplifyKind(kind);
    const visible = kind.count > 0;
    kind.geo.instanceCount = kind.count;
    kind.mesh.visible = visible;
  }
  if (auraMesh) {
    auraMesh.count = auraCount;
    auraMesh.visible = auraCount > 0;
    if (auraCount > 0) {
      auraMesh.instanceMatrix.needsUpdate = true;
      if (auraMesh.instanceColor) auraMesh.instanceColor.needsUpdate = true;
    }
  }
}

/** Hides all swarm batches on arena reset (keeps baked banks warm across waves). */
export function clearSwarm(): void {
  for (const kind of kinds.values()) {
    if (!kind) continue;
    kind.count = 0;
    kind.geo.instanceCount = 0;
    kind.mesh.visible = false;
  }
  auraCount = 0;
  if (auraMesh) {
    auraMesh.count = 0;
    auraMesh.visible = false;
  }
}
