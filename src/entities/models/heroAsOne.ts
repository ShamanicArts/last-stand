// Animated heroes drawn as merged indexed skinned meshes under Bulwark (`draw_on_node` + `add_skin`, matching
// `bodyAsOne.ts`): a hero's 60-81 rigid and skinned pieces are merged per compatible look into indexed skinned meshes on
// one unified skeleton, plus 1-2 unified `SHADOW_ONLY` caster meshes (`colorWrite: false`) for all opaque shadow-casting
// pieces. Reuses each piece's already-cached `farIndex` / `ribbonIndex` / `coarseIndex` from `shadowDetail.ts` directly
// over shared vertex buffers (zero re-simplification of merged meshes).
// Materials that share identical non-color, non-repeat PBR state collapse via linear vertex colors and pre-scaled UVs.
// Dynamic cloths (`DynamicDrawUsage`), hands (`drawsAlone` / dual-quaternion), swaying fur (`drawsAlone`), hooded faces
// reading local space (`shade`), transparent parts, and first-person / `StillAsOne` states remain untouched.
import {
  AttachedBindMode, Attribute, Bone, Color, DetachedBindMode, Geometry, InstancedMesh, LitMaterial, LookMaterial,
  Mat3, Mat4, Material, Mesh, Node, RepeatWrapping, Side, Skeleton, SkinnedMesh, StaticDrawUsage, Texture, Vec2, Vec3,
  Vec4,
} from '../../engine/api/index.ts';
import { G } from '../../state';
import { CROWD_LAYER, WORLD_LAYER } from '../../core/layers';
import { sameLooks, type KitLooks } from '../../core/materials';
import { tunable } from '../../core/tuning';
import { mulberry } from '../../util';
import type { Model } from '../../types';
import { placeAll, turnAll } from './crowd';
import { shadowOnlyMaterial } from './bodyAsOne';
import { FAR, farDetailOn, ribbonIndex, wholeGeometryOf } from './farDetail';
import { coarseIndex, detailSettled, farIndex, shadowDetailVersion, shadowsWhole, tickDetail } from './shadowDetail';
import { isViewModelActive } from '../viewModel';

/** Whether animated heroes merge rigid+skinned parts under Bulwark (`--tune heroAsOne.on=0` draws piece by piece;
 *  `colorMerge=0` merges only identical material instances without vertex-color/UV-repeat collapsing). */
export const HERO_AS_ONE = tunable('heroAsOne', { on: 1, colorMerge: 1 });

interface HeroPart {
  mesh: Mesh;
  wholeGeo: Geometry;
  /** rigid joint index into the unified skeleton, or -1 for a SkinnedMesh */
  joint: number;
  /** for a SkinnedMesh: maps local bone index -> unified skeleton index */
  boneMap: Int32Array | null;
  color: Color;
  hasVertexColor: boolean;
  uvRx: number;
  uvRy: number;
  uvOx: number;
  uvOy: number;
}

interface BuiltSlot {
  mesh: SkinnedMesh;
  wholeGeo: Geometry;
  farGeo: Geometry | null;
  parts: readonly { wholeGeo: Geometry; baseVertex: number; vCount: number; mirrored: boolean }[];
  totalVertices: number;
  alphaTest: number;
  shadowOnly: boolean;
}

const IDENTITY = new Mat4();
const SHADOW_MARGIN = 8;
const REACH_SLACK = 1.5;
const scratchPlace = new Mat4();
const scratchNormal = new Mat3();
const ownRandom = mulberry(0x4e20a51);

let holder: Node | null = null;
function holderOf(): Node {
  if (!holder) {
    holder = madeAside(() => new Node());
    holder.name = 'heroes as one';
    holder.matrixAutoUpdate = false;
    G.scene.add(holder);
  }
  return holder;
}

function madeAside<T>(make: () => T): T {
  const random = Math.random;
  Math.random = ownRandom;
  try {
    return make();
  } finally {
    Math.random = random;
  }
}

/** Stable numeric ID for texture image objects so clones sharing one image match cleanly. */
const imageIds = new WeakMap<object, number>();
let nextImageId = 0;
function imageId(tex: Texture | null | undefined): number {
  if (!tex) return 0;
  const img = tex.image as object | null | undefined;
  if (!img) return -tex.id;
  let id = imageIds.get(img);
  if (id === undefined) imageIds.set(img, id = ++nextImageId);
  return id;
}

function shownUnder(object: Node, root: Node): boolean {
  for (let at: Node | null = object; at; at = at.parent) {
    if (!at.visible) return false;
    if (at === root) return true;
  }
  return false;
}

function readsOwnSpace(material: Material): boolean {
  const looks = (material as { kitLooks?: KitLooks }).kitLooks;
  const shade = (material.userData.shade as { value?: Vec4 } | undefined)?.value ?? looks?.shade.value;
  if (shade && shade.x > 0) return true;
  if (material.userData.triplanar) return true;
  return false;
}

/** Whether `mesh` is eligible to be merged into a hero's unified skinned meshes. */
function mergeable(mesh: Mesh): boolean {
  if (!mesh.isMesh || (mesh as unknown as InstancedMesh).isInstancedMesh) return false;
  if (mesh.onBeforeRender || mesh.renderOrder !== 0 || mesh.userData.drawsAlone) return false;
  if (mesh.layers.mask !== (1 << WORLD_LAYER)) return false;
  const skinned = mesh as SkinnedMesh;
  if (skinned.isSkinnedMesh && (!skinned.skeleton || skinned.bindMode !== AttachedBindMode)) return false;
  const material = mesh.material;
  if (Array.isArray(material) || !material.visible || material.transparent || (material as LookMaterial).isLookMaterial) {
    return false;
  }
  if (readsOwnSpace(material)) return false;
  const geometry = wholeGeometryOf(mesh);
  if (geometry.groups.length > 1 || geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity) return false;
  if (Object.keys(geometry.morphAttributes).length || geometry.attributes.tangent) return false;
  const position = geometry.attributes.position as Attribute | undefined;
  const normal = geometry.attributes.normal as Attribute | undefined;
  if (!position || !normal) return false;
  if (position.usage !== StaticDrawUsage) return false;
  return position.array instanceof Float32Array && normal.array instanceof Float32Array;
}

const MAP_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'bumpMap', 'emissiveMap', 'alphaMap'] as const;

interface SlotKeyResult {
  key: string;
  canColorMerge: boolean;
  uvRx: number;
  uvRy: number;
  uvOx: number;
  uvOy: number;
}

/** Grouping key for a mergeable hero mesh: collapses identical-PBR LitMaterials that differ only in `color` and
 *  uniform tiled `repeat`/`offset`, while keeping emissive/special materials in exact-material buckets. */
function slotKeyOf(mesh: Mesh, material: Material): SlotKeyResult {
  const exact: SlotKeyResult = {
    key: `exact|${material.id}|${mesh.receiveShadow ? 1 : 0}`,
    canColorMerge: false,
    uvRx: 1, uvRy: 1, uvOx: 0, uvOy: 0,
  };
  if (!HERO_AS_ONE.colorMerge) return exact;
  if (!(material instanceof LitMaterial)) return exact;
  // Keep genuinely emissive / per-record glowing / alpha-tested materials in exact buckets, while allowing default
  // LitMaterials (`emissive = #000`, `emissiveIntensity = 1`) to color-merge cleanly.
  const hasEmissive = material.emissiveIntensity > 0
    && (material.emissive.r > 0 || material.emissive.g > 0 || material.emissive.b > 0 || !!material.emissiveMap);
  if (hasEmissive || material.alphaTest > 0 || mesh.userData.glowScale !== undefined) return exact;

  let rx = 1, ry = 1, ox = 0, oy = 0, haveTransform = false;
  const mapParts: string[] = [];
  for (const name of MAP_SLOTS) {
    const tex = material[name];
    if (!tex) {
      mapParts.push('0');
      continue;
    }
    const nonIdentity = tex.repeat.x !== 1 || tex.repeat.y !== 1 || tex.offset.x !== 0 || tex.offset.y !== 0;
    if (nonIdentity && (tex.wrapS !== RepeatWrapping || tex.wrapT !== RepeatWrapping)) return exact;
    if (!haveTransform) {
      rx = tex.repeat.x; ry = tex.repeat.y; ox = tex.offset.x; oy = tex.offset.y;
      haveTransform = true;
    } else if (tex.repeat.x !== rx || tex.repeat.y !== ry || tex.offset.x !== ox || tex.offset.y !== oy) {
      return exact;
    }
    mapParts.push(`${imageId(tex)}:${tex.colorSpace}:${tex.flipY ? 1 : 0}:${tex.wrapS}:${tex.wrapT}`);
  }

  const looks = (material as { kitLooks?: KitLooks }).kitLooks;
  const ns = material.normalScale as Vec2;
  const lookPart = looks
    ? `k:${looks.near.value}|${looks.rim.value.r.toFixed(4)},${looks.rim.value.g.toFixed(4)},${looks.rim.value.b.toFixed(4)}`
      + `|${looks.aura.value.r.toFixed(4)},${looks.aura.value.g.toFixed(4)},${looks.aura.value.b.toFixed(4)}`
      + `|${looks.hairTinted ? 1 : 0}|${looks.hair.value.x.toFixed(4)},${looks.hair.value.y.toFixed(4)},${looks.hair.value.z.toFixed(4)}`
    : 'p';

  const key = [
    'lit',
    mesh.receiveShadow ? 1 : 0,
    material.side,
    material.flatShading ? 1 : 0,
    material.roughness.toFixed(4),
    material.metalness.toFixed(4),
    material.clearcoat.toFixed(4),
    material.clearcoatRoughness.toFixed(4),
    material.depthWrite ? 1 : 0,
    material.polygonOffset ? `${material.polygonOffsetFactor},${material.polygonOffsetUnits}` : '0',
    `${ns.x.toFixed(4)},${ns.y.toFixed(4)}`,
    material.bumpScale.toFixed(4),
    lookPart,
    mapParts.join(';'),
  ].join('|');

  return { key, canColorMerge: true, uvRx: rx, uvRy: ry, uvOx: ox, uvOy: oy };
}

/** Builds a merged index attribute for `parts` using `'whole'`, `'far'` (`farIndex`/`ribbonIndex`), or `'shadow'`
 *  (`coarseIndex`) indices, preserving triangle winding for mirrored rigid parts. Returns `null` for `'far'` when no
 *  part simplified. */
function buildMergedIndex(
  parts: readonly { wholeGeo: Geometry; baseVertex: number; vCount: number; mirrored: boolean }[],
  totalVertices: number,
  mode: 'whole' | 'far' | 'shadow',
  alphaTest: number,
): Attribute | null {
  let totalIndices = 0;
  let anySimplified = false;
  const sources: (ArrayLike<number> | null)[] = new Array(parts.length);
  for (let n = 0; n < parts.length; n++) {
    const { wholeGeo, vCount } = parts[n];
    let src: ArrayLike<number> | null = null;
    if (mode === 'far') {
      const simplified = alphaTest > 0 ? ribbonIndex(wholeGeo) : farIndex(wholeGeo);
      if (simplified) { src = simplified; anySimplified = true; }
      else src = wholeGeo.index?.array ?? null;
    } else if (mode === 'shadow') {
      const simplified = shadowsWhole() ? null : coarseIndex(wholeGeo);
      if (simplified) { src = simplified; anySimplified = true; }
      else src = wholeGeo.index?.array ?? null;
    } else {
      src = wholeGeo.index?.array ?? null;
    }
    sources[n] = src;
    totalIndices += src ? src.length : vCount;
  }
  if (mode === 'far' && !anySimplified) return null;

  const out = totalVertices <= 65535 ? new Uint16Array(totalIndices) : new Uint32Array(totalIndices);
  let at = 0;
  for (let n = 0; n < parts.length; n++) {
    const { baseVertex, vCount, mirrored } = parts[n];
    const src = sources[n];
    if (src) {
      const len = src.length;
      if (mirrored) {
        for (let i = 0; i + 2 < len; i += 3) {
          out[at++] = baseVertex + src[i];
          out[at++] = baseVertex + src[i + 2];
          out[at++] = baseVertex + src[i + 1];
        }
      } else {
        for (let i = 0; i < len; i++) out[at++] = baseVertex + src[i];
      }
    } else if (mirrored) {
      for (let i = 0; i + 2 < vCount; i += 3) {
        out[at++] = baseVertex + i;
        out[at++] = baseVertex + i + 2;
        out[at++] = baseVertex + i + 1;
      }
    } else {
      for (let i = 0; i < vCount; i++) out[at++] = baseVertex + i;
    }
  }
  return new Attribute(out, 1);
}

/** Merges a hero slot's rigid and skinned parts into one indexed skinned `Geometry` in hero-root space, returning the
 *  base geometry plus per-part offsets for fast LOD/shadow index rebuilding over the exact same vertex buffers. */
function mergeHeroSlotIndexed(
  list: HeroPart[],
  rootInv: Mat4,
  bakeColor: boolean,
  keepExistingColors: boolean,
  mode: 'whole' | 'shadow',
  alphaTest: number,
): {
  geometry: Geometry;
  parts: { wholeGeo: Geometry; baseVertex: number; vCount: number; mirrored: boolean }[];
  totalVertices: number;
} {
  let count = 0;
  for (let n = 0; n < list.length; n++) count += list[n].wholeGeo.attributes.position.count;
  const colourSize = bakeColor ? 3 : keepExistingColors ? (list[0].wholeGeo.attributes.color?.itemSize ?? 0) : 0;
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const colour = colourSize ? new Float32Array(count * colourSize) : null;
  const skinIndex = new Uint16Array(count * 4);
  const skinWeight = new Float32Array(count * 4);
  const partMeta: { wholeGeo: Geometry; baseVertex: number; vCount: number; mirrored: boolean }[] = [];
  let at = 0;

  for (let n = 0; n < list.length; n++) {
    const part = list[n];
    const { mesh, wholeGeo, joint, boneMap, color, hasVertexColor, uvRx, uvRy, uvOx, uvOy } = part;
    const vCount = wholeGeo.attributes.position.count;
    const skin = joint < 0 ? (mesh as SkinnedMesh) : null;
    const place = skin ? scratchPlace.copy(skin.bindMatrix) : scratchPlace.multiplyMatrices(rootInv, mesh.matrixWorld);
    const mirrored = !skin && place.determinant() < 0;
    partMeta.push({ wholeGeo, baseVertex: at, vCount, mirrored });

    scratchNormal.getNormalMatrix(place);
    placeAll(wholeGeo.attributes.position, place, position, at);
    turnAll(wholeGeo.attributes.normal, scratchNormal, normal, at);

    const uvs = wholeGeo.attributes.uv;
    const srcColor = wholeGeo.attributes.color;
    const srcSkinIdx = skin ? wholeGeo.attributes.skinIndex : null;
    const srcSkinW = skin ? wholeGeo.attributes.skinWeight : null;
    const cr = color.r, cg = color.g, cb = color.b;

    for (let i = 0; i < vCount; i++, at++) {
      if (uvs) {
        uv[at * 2] = uvs.getX(i) * uvRx + uvOx;
        uv[at * 2 + 1] = uvs.getY(i) * uvRy + uvOy;
      }
      if (colour) {
        if (bakeColor) {
          if (hasVertexColor && srcColor) {
            colour[at * 3] = srcColor.getX(i) * cr;
            colour[at * 3 + 1] = srcColor.getY(i) * cg;
            colour[at * 3 + 2] = srcColor.getZ(i) * cb;
          } else {
            colour[at * 3] = cr;
            colour[at * 3 + 1] = cg;
            colour[at * 3 + 2] = cb;
          }
        } else if (srcColor) {
          for (let c = 0; c < colourSize; c++) colour[at * colourSize + c] = srcColor.getComponent(i, c);
        }
      }
      if (srcSkinIdx && srcSkinW && boneMap) {
        for (let j = 0; j < 4; j++) {
          const w = srcSkinW.getComponent(i, j);
          skinIndex[at * 4 + j] = w > 0 ? boneMap[srcSkinIdx.getComponent(i, j)] : 0;
          skinWeight[at * 4 + j] = w;
        }
      } else {
        skinIndex[at * 4] = joint;
        skinIndex[at * 4 + 1] = 0;
        skinIndex[at * 4 + 2] = 0;
        skinIndex[at * 4 + 3] = 0;
        skinWeight[at * 4] = 1;
        skinWeight[at * 4 + 1] = 0;
        skinWeight[at * 4 + 2] = 0;
        skinWeight[at * 4 + 3] = 0;
      }
    }
  }

  const out = new Geometry();
  out.setAttribute('position', new Attribute(position, 3));
  out.setAttribute('normal', new Attribute(normal, 3));
  out.setAttribute('uv', new Attribute(uv, 2));
  if (colour) out.setAttribute('color', new Attribute(colour, colourSize));
  out.setAttribute('skinIndex', new Attribute(skinIndex, 4));
  out.setAttribute('skinWeight', new Attribute(skinWeight, 4));
  const idx = buildMergedIndex(partMeta, count, mode, alphaTest);
  if (idx) out.setIndex(idx);
  out.computeBoundingSphere();
  return { geometry: out, parts: partMeta, totalVertices: count };
}

/** Creates a far-LOD `Geometry` sharing all vertex attributes with `whole` under a coarser index attribute. */
function makeFarTwin(whole: Geometry, farIdx: Attribute): Geometry {
  const twin = new Geometry();
  for (const name of Object.keys(whole.attributes)) twin.setAttribute(name, whole.attributes[name]);
  twin.setIndex(farIdx);
  twin.boundingSphere = whole.boundingSphere;
  twin.boundingBox = whole.boundingBox;
  return twin;
}

/** Clones `base` into a white vertex-colored `LitMaterial` with unit UV repeat/offset on tiled maps. */
function makeMergedMaterial(base: LitMaterial): { material: LitMaterial; textures: Texture[] } {
  const mat = base.clone();
  sameLooks(mat, base);
  mat.color.setRGB(1, 1, 1);
  mat.vertexColors = true;
  const textures: Texture[] = [];
  for (const name of MAP_SLOTS) {
    const tex = mat[name];
    if (!tex) continue;
    if (tex.repeat.x !== 1 || tex.repeat.y !== 1 || tex.offset.x !== 0 || tex.offset.y !== 0) {
      const copy = tex.clone();
      copy.repeat.set(1, 1);
      copy.offset.set(0, 0);
      mat[name] = copy;
      textures.push(copy);
    }
  }
  return { material: mat, textures };
}

const activeHeroes = new Set<HeroAsOne>();
const castersByRoot = new WeakMap<Node, SkinnedMesh[]>();
const EMPTY_CASTERS: readonly SkinnedMesh[] = [];
const scratchHeroPos = new Vec3();

/** Syncs every live animated hero merge right before scene/lamp shadow rendering (after `viewArms`, death, remote,
 *  and Hall updates have settled). */
export function syncHeroesAsOne(camPos: Vec3): void {
  for (const hero of activeHeroes) {
    hero.sync(hero.worldDistanceTo(camPos));
  }
}

/** Active replacement shadow-caster meshes for a merged hero root (`lampShadows.moved`). */
export function heroCastersOf(root: Node): readonly SkinnedMesh[] {
  return castersByRoot.get(root) ?? EMPTY_CASTERS;
}

/** Manages the merged Bulwark indexed skinned meshes and unified shadow casters for one animated hero. */
export class HeroAsOne {
  private slots: BuiltSlot[] = [];
  private ownedMaterials: Material[] = [];
  private ownedTextures: Texture[] = [];
  private skeleton: Skeleton | null = null;

  /** Original hero pieces currently hidden onto `CROWD_LAYER` and represented by `this.slots`. */
  private mergedPieces: Mesh[] = [];
  private mergedLayers: number[] = [];
  private mergedUnplaced: Mesh[] = [];
  private mergedCasts: boolean[] = [];
  private mergedMats: Material[] = [];

  private dirty = true;
  private paused = false;
  private detailVersion = -1;
  private detailSettled = false;
  private wasShadowsWhole = false;
  private far = false;
  private built = false;

  constructor(private readonly obj: Node, private readonly model: Model) {
    activeHeroes.add(this);
  }

  /** World-space distance from this hero root to `camPos` (handles nested Hall plinths as well as scene roots). */
  worldDistanceTo(camPos: Vec3): number {
    return this.obj.getWorldPosition(scratchHeroPos).distanceTo(camPos);
  }

  /** Marks the merge dirty (e.g. gear, dye, or hair change) so the next `sync` rebuilds cleanly. */
  invalidate(): void {
    this.dirty = true;
  }

  /** Restores original hero pieces and removes merged meshes (used for stowing and `StillAsOne`). */
  pause(): void {
    this.paused = true;
    this.clear();
  }

  /** Re-enables merging on the next `sync`. */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.dirty = true;
  }

  /** Syncs the hero's merged meshes, LOD index swap, and shadow caster detail; called once per hero per frame. */
  sync(distance: number): void {
    if (!HERO_AS_ONE.on || this.paused || !this.obj.parent || !this.obj.visible || isViewModelActive(this.model)) {
      if (this.built) this.clear();
      return;
    }
    if (this.dirty || !this.built || this.mergedStateChanged()) {
      this.rebuild();
    }
    if (!this.built) return;
    // Step `shadowDetail` while any piece's far/shadow indices are still pending, then refresh only index buffers.
    if (!this.detailSettled) tickDetail();
    const dv = shadowDetailVersion();
    const whole = shadowsWhole();
    if ((!this.detailSettled && dv !== this.detailVersion) || whole !== this.wasShadowsWhole) {
      this.refreshIndices(dv, whole);
    }
    const wantFar = farDetailOn.on && (this.far ? distance >= FAR.back : distance > FAR.out);
    if (wantFar !== this.far) {
      this.far = wantFar;
      this.applyFar();
    }
  }

  /** Permanently restores pieces and disposes all merged geometries, materials, textures, and skeleton. */
  dispose(): void {
    activeHeroes.delete(this);
    this.paused = true;
    this.clear();
  }

  /** Fast per-frame check that every merged piece still has the visibility, shadow casting, and material instance it
   *  was built with. (Material property updates on exact-bucket materials flow directly without rebuilding.) */
  private mergedStateChanged(): boolean {
    const pieces = this.mergedPieces;
    const root = this.model.root;
    const crowdMask = 1 << CROWD_LAYER;
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i];
      if (!shownUnder(piece, root)) return true;
      if (piece.castShadow !== this.mergedCasts[i]) return true;
      if (piece.material !== this.mergedMats[i]) return true;
      if (piece.layers.mask !== crowdMask) return true;
    }
    return false;
  }

  private applyFar(): void {
    const useFar = this.far;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (slot.shadowOnly) continue;
      const target = useFar && slot.farGeo ? slot.farGeo : slot.wholeGeo;
      if (slot.mesh.geometry !== target) slot.mesh.geometry = target;
    }
  }

  /** Rebuilds only the merged `far` and `shadow` index buffers from each piece's cached `shadowDetail` indices. */
  private refreshIndices(dv: number, whole: boolean): void {
    this.detailVersion = dv;
    this.wasShadowsWhole = whole;
    let settled = true;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (slot.shadowOnly) {
        const idx = buildMergedIndex(slot.parts, slot.totalVertices, 'shadow', 0);
        if (idx) {
          slot.wholeGeo.setIndex(idx);
          slot.mesh.redraw();
        }
        for (let p = 0; p < slot.parts.length; p++) {
          if (!detailSettled(slot.parts[p].wholeGeo, 'shadow')) settled = false;
        }
      } else {
        const farIdx = buildMergedIndex(slot.parts, slot.totalVertices, 'far', slot.alphaTest);
        if (farIdx) {
          if (slot.farGeo) {
            slot.farGeo.setIndex(farIdx);
          } else {
            slot.farGeo = madeAside(() => makeFarTwin(slot.wholeGeo, farIdx));
          }
        } else if (slot.farGeo) {
          slot.farGeo.dispose();
          slot.farGeo = null;
        }
        if (slot.alphaTest === 0) {
          for (let p = 0; p < slot.parts.length; p++) {
            if (!detailSettled(slot.parts[p].wholeGeo, 'far')) settled = false;
          }
        }
      }
    }
    this.detailSettled = settled;
    this.applyFar();
  }

  private clear(): void {
    if (!this.built) return;
    castersByRoot.delete(this.obj);
    const crowdMask = 1 << CROWD_LAYER;
    for (const piece of this.mergedUnplaced) {
      delete piece.userData.unplaced;
      piece.matrixWorldNeedsUpdate = true;
    }
    for (let i = 0; i < this.mergedPieces.length; i++) {
      // Only restore if the piece is still on CROWD_LAYER (avoid clobbering HIDDEN_LAYER/ARMS_LAYER set by viewArms).
      if (this.mergedPieces[i].layers.mask === crowdMask) {
        this.mergedPieces[i].layers.mask = this.mergedLayers[i];
      }
    }
    for (const slot of this.slots) {
      slot.mesh.removeFromParent();
      slot.farGeo?.dispose();
      slot.wholeGeo.dispose();
    }
    for (const mat of this.ownedMaterials) mat.dispose();
    for (const tex of this.ownedTextures) tex.dispose();
    this.skeleton?.dispose();
    this.slots = [];
    this.ownedMaterials = [];
    this.ownedTextures = [];
    this.skeleton = null;
    this.mergedPieces = [];
    this.mergedLayers = [];
    this.mergedUnplaced = [];
    this.mergedCasts = [];
    this.mergedMats = [];
    this.far = false;
    this.detailSettled = false;
    this.detailVersion = -1;
    this.built = false;
  }

  private rebuild(): void {
    this.clear();
    this.dirty = false;

    const root = this.model.root;
    this.obj.updateMatrixWorld(true);
    const rootInv = this.obj.matrixWorld.clone().invert();

    const pieces: Mesh[] = [];
    root.traverse((o) => {
      const m = o as Mesh;
      if (m.isMesh && shownUnder(m, root) && mergeable(m)) pieces.push(m);
    });
    if (pieces.length < 2) return;

    const bones: Bone[] = [];
    const inverses: Mat4[] = [];
    const rigidJointOf = new Map<Node, number>();
    const skinBoneKey = new Map<string, number>();

    const addSkinBone = (bone: Bone, inv: Mat4): number => {
      const e = inv.elements;
      const key = `${bone.id}|${e[0].toFixed(4)},${e[4].toFixed(4)},${e[8].toFixed(4)},${e[12].toFixed(4)},`
        + `${e[1].toFixed(4)},${e[5].toFixed(4)},${e[9].toFixed(4)},${e[13].toFixed(4)},`
        + `${e[2].toFixed(4)},${e[6].toFixed(4)},${e[10].toFixed(4)},${e[14].toFixed(4)}`;
      let idx = skinBoneKey.get(key);
      if (idx === undefined) {
        idx = bones.length;
        bones.push(bone);
        inverses.push(inv.clone());
        skinBoneKey.set(key, idx);
      }
      return idx;
    };

    const addRigidJoint = (node: Node): number => {
      let idx = rigidJointOf.get(node);
      if (idx === undefined) {
        idx = bones.length;
        bones.push(node as unknown as Bone);
        inverses.push(new Mat4().multiplyMatrices(rootInv, node.matrixWorld).invert());
        rigidJointOf.set(node, idx);
      }
      return idx;
    };

    interface SceneBucket {
      canColorMerge: boolean;
      baseMat: Material;
      parts: HeroPart[];
      uniqueSignature: string | null;
      multipleLooks: boolean;
      alphaTest: number;
    }

    const sceneBuckets = new Map<string, SceneBucket>();
    const shadowBuckets = new Map<Side, HeroPart[]>();
    const skelMaps = new Map<Skeleton, Int32Array>();

    for (const mesh of pieces) {
      const mat = mesh.material as Material;
      const skinned = mesh as SkinnedMesh;
      let joint = -1;
      let boneMap: Int32Array | null = null;

      if (skinned.isSkinnedMesh) {
        boneMap = skelMaps.get(skinned.skeleton) ?? null;
        if (!boneMap) {
          const skel = skinned.skeleton;
          boneMap = new Int32Array(skel.bones.length);
          for (let b = 0; b < skel.bones.length; b++) {
            boneMap[b] = addSkinBone(skel.bones[b], skel.boneInverses[b]);
          }
          skelMaps.set(skel, boneMap);
        }
      } else {
        const useParent = !!mesh.userData.sculpted && !!mesh.parent;
        joint = addRigidJoint(useParent ? mesh.parent! : mesh);
      }

      const sk = slotKeyOf(mesh, mat);
      const litColor = mat instanceof LitMaterial ? mat.color : new Color(1, 1, 1);
      const part: HeroPart = {
        mesh,
        wholeGeo: wholeGeometryOf(mesh),
        joint,
        boneMap,
        color: litColor,
        hasVertexColor: mat.vertexColors,
        uvRx: sk.uvRx,
        uvRy: sk.uvRy,
        uvOx: sk.uvOx,
        uvOy: sk.uvOy,
      };

      let bucket = sceneBuckets.get(sk.key);
      const lookSig = `${litColor.r.toFixed(4)},${litColor.g.toFixed(4)},${litColor.b.toFixed(4)}|${sk.uvRx},${sk.uvRy},${sk.uvOx},${sk.uvOy}`;
      if (!bucket) {
        bucket = {
          canColorMerge: sk.canColorMerge,
          baseMat: mat,
          parts: [part],
          uniqueSignature: lookSig,
          multipleLooks: false,
          alphaTest: mat.alphaTest,
        };
        sceneBuckets.set(sk.key, bucket);
      } else {
        bucket.parts.push(part);
        if (bucket.uniqueSignature !== lookSig) bucket.multipleLooks = true;
      }

      if (mesh.castShadow && mat.alphaTest === 0) {
        let sList = shadowBuckets.get(mat.side);
        if (!sList) shadowBuckets.set(mat.side, sList = []);
        sList.push(part);
      }
    }

    const { skeleton, slots, ownedMaterials, ownedTextures } = madeAside(() => {
      const skel = new Skeleton(bones, inverses);
      const builtSlots: BuiltSlot[] = [];
      const builtMats: Material[] = [];
      const builtTexs: Texture[] = [];
      let maxReach = 0;

      const configMesh = (mesh: SkinnedMesh, name: string, receiveShadow: boolean, castShadow: boolean): void => {
        mesh.name = name;
        mesh.userData.bodyOf = this.obj;
        mesh.userData.drawnOn = this.obj;
        mesh.matrixAutoUpdate = false;
        mesh.matrixWorldAutoUpdate = false;
        mesh.bindMode = DetachedBindMode;
        mesh.bind(skel, IDENTITY);
        mesh.updateMatrixWorld = () => undefined;
        mesh.frustumCulled = false;
        mesh.raycast = () => undefined;
        mesh.receiveShadow = receiveShadow;
        mesh.castShadow = castShadow;
        mesh.layers.set(WORLD_LAYER);
        const bounds = mesh.geometry.boundingSphere!;
        maxReach = Math.max(maxReach, bounds.center.length() + bounds.radius);
      };

      for (const bucket of sceneBuckets.values()) {
        const bakeColor = bucket.canColorMerge && bucket.multipleLooks;
        let mat = bucket.baseMat;
        if (bakeColor) {
          const made = makeMergedMaterial(bucket.baseMat as LitMaterial);
          mat = made.material;
          builtMats.push(mat);
          builtTexs.push(...made.textures);
        } else {
          for (const p of bucket.parts) { p.uvRx = 1; p.uvRy = 1; p.uvOx = 0; p.uvOy = 0; }
        }
        const merged = mergeHeroSlotIndexed(bucket.parts, rootInv, bakeColor, mat.vertexColors, 'whole', bucket.alphaTest);
        const casts = bucket.alphaTest > 0 && bucket.parts.some((p) => p.mesh.castShadow);
        const mesh = new SkinnedMesh(merged.geometry, mat);
        configMesh(mesh, `${this.obj.name} as one`, bucket.parts[0].mesh.receiveShadow, casts);
        builtSlots.push({
          mesh,
          wholeGeo: merged.geometry,
          farGeo: null,
          parts: merged.parts,
          totalVertices: merged.totalVertices,
          alphaTest: bucket.alphaTest,
          shadowOnly: false,
        });
      }

      for (const [side, sParts] of shadowBuckets) {
        const cleanParts = sParts.map((p) => ({ ...p, uvRx: 1, uvRy: 1, uvOx: 0, uvOy: 0 }));
        const merged = mergeHeroSlotIndexed(cleanParts, rootInv, false, false, 'shadow', 0);
        const mesh = new SkinnedMesh(merged.geometry, shadowOnlyMaterial(side));
        configMesh(mesh, `${this.obj.name} shadow as one`, false, true);
        builtSlots.push({
          mesh,
          wholeGeo: merged.geometry,
          farGeo: null,
          parts: merged.parts,
          totalVertices: merged.totalVertices,
          alphaTest: 0,
          shadowOnly: true,
        });
      }

      const reach = maxReach + REACH_SLACK + SHADOW_MARGIN;
      for (const slot of builtSlots) slot.mesh.userData.reach = reach;

      return { skeleton: skel, slots: builtSlots, ownedMaterials: builtMats, ownedTextures: builtTexs };
    });

    const layers: number[] = [];
    const unplaced: Mesh[] = [];
    const casts: boolean[] = [];
    const mats: Material[] = [];
    for (const mesh of pieces) {
      layers.push(mesh.layers.mask);
      casts.push(mesh.castShadow);
      mats.push(mesh.material as Material);
      mesh.layers.set(CROWD_LAYER);
      if (mesh.userData.sculpted && !(mesh as SkinnedMesh).isSkinnedMesh) {
        mesh.userData.unplaced = true;
        unplaced.push(mesh);
      }
    }

    holderOf().add(...slots.map((s) => s.mesh));
    const casters = slots.filter((s) => s.mesh.castShadow).map((s) => s.mesh);
    if (casters.length) castersByRoot.set(this.obj, casters);
    else castersByRoot.delete(this.obj);
    this.skeleton = skeleton;
    this.slots = slots;
    this.ownedMaterials = ownedMaterials;
    this.ownedTextures = ownedTextures;
    this.mergedPieces = pieces;
    this.mergedLayers = layers;
    this.mergedUnplaced = unplaced;
    this.mergedCasts = casts;
    this.mergedMats = mats;
    this.built = true;
    this.refreshIndices(shadowDetailVersion(), shadowsWhole());
  }
}
