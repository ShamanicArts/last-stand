// Transient visual effects (shockwaves, decals, telegraphs, lightning, ice).
// Each effect is { update(dt) -> boolean alive, dispose() }.
import {
  AdditiveBlending, Attribute, CanvasTexture, Color, ColorRepresentation, DoubleSide, DynamicDrawUsage, Euler, Geometry,
  InstancedMesh, LitMaterial, Mat4, Material, Mesh, Node, Quat, SRGBColorSpace, Texture, UnlitMaterial, Vec3,
} from '../engine/api/index.ts';
import * as shapes from '../engine/api/shapes/index.ts';
import { initRubble, updateRubble, clearRubble } from './rubble';
import { burst, smokePuff } from './particles';
import { G } from '../state';
import { additive, nearGlow } from '../core/materials';
import { canvasOf, ctx2d, radialBand, radialDecal, runeCircle, textureFromCanvas } from '../core/textures';
import { rand } from '../util';
import { groundHeight } from '../world/ground';
import { tunable } from '../core/tuning';
import type { Effect, XYZ } from '../types';

/** Positions accept any {x, z} with optional y (ground height). */
type Pos = { x: number; y?: number; z: number };

/** Where a ground effect sits: on the floor under it (the central dais is raised), or at `pos.y` if that is higher. */
const floor = (pos: Pos): number => Math.max(pos.y ?? 0, groundHeight(pos.x, pos.z));

const active: Effect[] = [];
const GEO = {} as Record<'ring' | 'disc' | 'plane' | 'spike' | 'pillar' | 'crystal', Geometry>;
const TEX = {} as Record<'scorch' | 'frost' | 'soft' | 'band' | 'rune' | 'cracks' | 'front' | 'halo' | 'rim' | 'outside', Texture>;

// --- Instanced additive VFX pools -------------------------------------------
// Batches transient additive effects (telegraphs, lava pools, shockwaves, ground flashes, glow rings, light pillars,
// frost/crack/rune decals) into one InstancedMesh per geometry+texture. For AdditiveBlending, opacity multiplies
// RGB linearly (instanceColor = color * intensity * opacity), turning 75-150 per-frame UnlitMaterial writeBuffer
// calls and 100+ draw calls into a handful of dense instanced draws with zero material allocations or churn.
interface PoolHandle { slot: number }
interface PoolOpts {
  name: string;
  geo: () => Geometry;
  map?: () => Texture;
  near?: boolean;
  polygonOffsetFactor?: number;
  renderOrder?: number;
  initialCap?: number;
}

const _poolCol = new Color();
const TELE_ROOT = new Node();

class AdditivePool {
  private mesh: InstancedMesh | null = null;
  private mat: UnlitMaterial | null = null;
  private cap = 0;
  private count = 0;
  private handles: PoolHandle[] = [];
  private dirty = false;

  constructor(private opts: PoolOpts) {}

  private ensureMesh(): InstancedMesh {
    if (!this.mesh) {
      this.cap = this.opts.initialCap ?? 64;
      const mat = new UnlitMaterial({
        color: 0xffffff,
        map: this.opts.map ? this.opts.map() : undefined,
        transparent: true,
        opacity: 1,
        blending: AdditiveBlending,
        depthWrite: false,
        side: DoubleSide,
        toneMapped: true,
        ...(this.opts.polygonOffsetFactor !== undefined
          ? { polygonOffset: true, polygonOffsetFactor: this.opts.polygonOffsetFactor }
          : {}),
      });
      if (this.opts.near !== false) nearGlow(mat);
      this.mat = mat;
      this.mesh = this.makeMesh(this.cap);
    }
    if (this.mesh.parent !== G.scene) G.scene.add(this.mesh);
    return this.mesh;
  }

  private makeMesh(cap: number): InstancedMesh {
    const m = new InstancedMesh(this.opts.geo(), this.mat!, cap);
    m.name = this.opts.name;
    m.instanceMatrix.setUsage(DynamicDrawUsage);
    m.setColorAt(0, _poolCol.setRGB(1, 1, 1));
    m.instanceColor!.setUsage(DynamicDrawUsage);
    m.frustumCulled = false;
    m.raycast = () => undefined;
    if (this.opts.renderOrder) m.renderOrder = this.opts.renderOrder;
    m.count = 0;
    m.visible = false;
    G.scene.add(m);
    return m;
  }

  private grow(): void {
    const old = this.mesh!;
    const nextCap = this.cap * 2;
    const next = this.makeMesh(nextCap);
    (next.instanceMatrix.array as Float32Array).set(
      (old.instanceMatrix.array as Float32Array).subarray(0, this.count * 16),
    );
    (next.instanceColor!.array as Float32Array).set(
      (old.instanceColor!.array as Float32Array).subarray(0, this.count * 3),
    );
    G.scene.remove(old);
    old.dispose();
    this.mesh = next;
    this.cap = nextCap;
  }

  alloc(): PoolHandle {
    this.ensureMesh();
    if (this.count >= this.cap) this.grow();
    const h: PoolHandle = { slot: this.count++ };
    this.handles.push(h);
    this.dirty = true;
    return h;
  }

  set(h: PoolHandle, x: number, y: number, z: number, sx: number, sy: number, sz: number,
    rotY: number, r: number, g: number, b: number): void {
    const s = h.slot;
    if (s < 0) return;
    const mesh = this.mesh!;
    const ma = mesh.instanceMatrix.array as Float32Array;
    const o = s * 16;
    if (rotY === 0) {
      ma[o] = sx;  ma[o + 1] = 0;  ma[o + 2] = 0;   ma[o + 3] = 0;
      ma[o + 4] = 0;  ma[o + 5] = sy; ma[o + 6] = 0;   ma[o + 7] = 0;
      ma[o + 8] = 0;  ma[o + 9] = 0;  ma[o + 10] = sz; ma[o + 11] = 0;
    } else {
      const c = Math.cos(rotY), sn = Math.sin(rotY);
      ma[o] = c * sx;   ma[o + 1] = 0;  ma[o + 2] = -sn * sx; ma[o + 3] = 0;
      ma[o + 4] = 0;    ma[o + 5] = sy; ma[o + 6] = 0;        ma[o + 7] = 0;
      ma[o + 8] = sn * sz; ma[o + 9] = 0; ma[o + 10] = c * sz; ma[o + 11] = 0;
    }
    ma[o + 12] = x; ma[o + 13] = y; ma[o + 14] = z; ma[o + 15] = 1;
    const ca = mesh.instanceColor!.array as Float32Array;
    const co = s * 3;
    ca[co] = r; ca[co + 1] = g; ca[co + 2] = b;
    this.dirty = true;
  }

  free(h: PoolHandle): void {
    const s = h.slot;
    if (s < 0) return;
    h.slot = -1;
    const last = this.count - 1;
    if (s !== last) {
      const moved = this.handles[last];
      this.handles[s] = moved;
      moved.slot = s;
      const ma = this.mesh!.instanceMatrix.array as Float32Array;
      ma.copyWithin(s * 16, last * 16, last * 16 + 16);
      const ca = this.mesh!.instanceColor!.array as Float32Array;
      ca.copyWithin(s * 3, last * 3, last * 3 + 3);
    }
    this.handles.length = last;
    this.count = last;
    this.dirty = true;
    this.flush();
  }

  flush(): void {
    if (!this.dirty || !this.mesh) return;
    this.dirty = false;
    if (this.count > 0 && this.mesh.parent !== G.scene) G.scene.add(this.mesh);
    this.mesh.count = this.count;
    this.mesh.visible = this.count > 0;
    if (this.count > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor!.needsUpdate = true;
    }
  }

  clear(): void {
    for (let i = 0; i < this.handles.length; i++) this.handles[i].slot = -1;
    this.handles.length = 0;
    this.count = 0;
    this.dirty = false;
    if (this.mesh) {
      this.mesh.count = 0;
      this.mesh.visible = false;
    }
  }
}

const FX_POOLS = {
  ring: new AdditivePool({ name: 'fx:rings', geo: () => GEO.ring, initialCap: 128 }),
  disc: new AdditivePool({ name: 'fx:discs', geo: () => GEO.disc, initialCap: 128 }),
  soft: new AdditivePool({ name: 'fx:soft', geo: () => GEO.plane, map: () => TEX.soft, initialCap: 128 }),
  band: new AdditivePool({ name: 'fx:band', geo: () => GEO.plane, map: () => TEX.band, initialCap: 64 }),
  halo: new AdditivePool({ name: 'fx:halo', geo: () => GEO.plane, map: () => TEX.halo, initialCap: 32 }),
  rim: new AdditivePool({ name: 'fx:rim', geo: () => GEO.plane, map: () => TEX.rim, initialCap: 32 }),
  pillar: new AdditivePool({ name: 'fx:pillars', geo: () => GEO.pillar, initialCap: 32 }),
  rune: new AdditivePool({ name: 'fx:runes', geo: () => GEO.plane, map: () => TEX.rune, initialCap: 32 }),
  crack: new AdditivePool({ name: 'fx:cracks', geo: () => GEO.plane, map: () => TEX.cracks, polygonOffsetFactor: -3, initialCap: 32 }),
  frost: new AdditivePool({ name: 'fx:frost', geo: () => GEO.plane, map: () => TEX.frost, near: false, polygonOffsetFactor: -2, renderOrder: 1, initialCap: 32 }),
};
const ALL_FX_POOLS = Object.values(FX_POOLS);
function flushFxPools(): void { for (let i = 0; i < ALL_FX_POOLS.length; i++) ALL_FX_POOLS[i].flush(); }

export function initEffects(): void {
  initRubble();
  GEO.ring = shapes.ring(0.82, 1, 64, 1).rotateX(-Math.PI / 2);
  GEO.disc = shapes.circle(1, 48).rotateX(-Math.PI / 2);
  GEO.plane = shapes.plane(2, 2).rotateX(-Math.PI / 2);
  GEO.spike = shapes.cone(0.22, 1.6, 5, 1).translate(0, 0.8, 0);
  TEX.scorch = radialDecal('rgba(8,6,10,0.85)', 'rgba(8,6,10,0)', true, 5);
  TEX.frost = radialDecal('rgba(170,225,255,0.55)', 'rgba(170,225,255,0)', true, 9);
  TEX.soft = radialDecal('rgba(255,255,255,1)', 'rgba(255,255,255,0)', false);
  TEX.band = radialBand();
  TEX.rune = runeCircle(3, 512);
  TEX.cracks = crackTexture();
  TEX.front = glowRingTexture(BAND_PEAK, 0.12);
  TEX.halo = glowRingTexture(HALO_PEAK, 0.3);
  TEX.rim = glowRingTexture(RIM_PEAK, 0.45);
  TEX.outside = outsideTexture(OUTSIDE_AT);
  GEO.pillar = shapes.cylinder(1, 1, 1, 24, 1, true).translate(0, 0.5, 0);
  GEO.crystal = shapes.octahedron(0.2, 0).scale(0.55, 2.6, 0.55).translate(0, 0.35, 0);
}

export function addEffect<E extends Effect>(e: E): E { active.push(e); return e; }

/** An effect posed as it begins, its update run once at 0 s: a mesh added now is drawn before the next update, at
 *  its geometry's own size and place (a light pillar 1 m round and 1 m tall, a pale drum over a Starfall's impact
 *  in `lab readme`'s crypt; an instanced burst's every crystal at the world's middle). For an effect whose
 *  update is what sizes and places its meshes, and does nothing else at 0 s. */
function placed<E extends Effect>(e: E): E {
  e.update(0);
  flushFxPools();
  return e;
}

// Soft rings of light: a ring drawn as a gradient on one flat quad (`GEO.plane`, 2 m across at scale 1), brightest at
// its peak's share of the quad's half-width and falling off to nothing either side, in place of a ring mesh's hard
// edges (from Victor on #684: "Too much geometry in effects, need to think of something, to make it more triple A").
// Additive with a map, as `groundFlash` is: the same program, so nothing new compiles.
/** where the narrow band's peak (a ring's front), the wide halo's and a warning's rim lie, as shares of the quad's
 *  half-width */
const BAND_PEAK = 0.86, HALO_PEAK = 0.72, RIM_PEAK = 0.8;

/** A ring of light's texture: nothing in the middle, rising to its brightest at `peak` (a share of the radius) over
 *  `width`, and falling off to nothing at the edge, its falloff eased so no edge reads as a line. */
function glowRingTexture(peak: number, width: number): Texture {
  const size = 256;
  const c = canvasOf(size);
  const g = ctx2d(c);
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  const inner = Math.max(0, peak - width);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(inner, 'rgba(255,255,255,0)');
  grad.addColorStop(inner + (peak - inner) * 0.55, 'rgba(255,255,255,0.28)');
  grad.addColorStop(peak, 'rgba(255,255,255,1)');
  grad.addColorStop(peak + (1 - peak) * 0.4, 'rgba(255,255,255,0.3)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return textureFromCanvas(c);
}

/** An additive soft quad of `map` on the floor at `pos` (a ring's or a disc's), with its material. */
function softQuad(pos: Pos, map: Texture, color: ColorRepresentation, intensity: number, opacity: number, lift: number) {
  const mat = additive(color, intensity, opacity);
  mat.map = map;
  const m = new Mesh(GEO.plane, mat);
  m.position.set(pos.x, floor(pos) + lift, pos.z);
  return { m, mat };
}

/** The soft halo's texture, for a ring of light drawn on a quad of one's own (an encounter's bosses' auras). */
export const haloMap = (): Texture => TEX.halo;
/** where the halo's peak lies on its quad (a share of its half-width) */
export const HALO_AT = HALO_PEAK;

/** where a ring's edge lies on the quad lighting the ground outside it (a share of its half-width): far enough in that
 *  the quad, 1 / OUTSIDE_AT times the ring, reaches across the arena */
const OUTSIDE_AT = 0.4;

/** The ground outside a ring lit: nothing inside its edge, rising just past it to a glow that lies on outward, eased
 *  to nothing at the quad's own edge (no line anywhere). */
function outsideTexture(edge: number): Texture {
  const size = 256;
  const c = canvasOf(size);
  const g = ctx2d(c);
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(edge * 0.97, 'rgba(255,255,255,0)');
  grad.addColorStop(edge * 1.06, 'rgba(255,255,255,0.75)');
  grad.addColorStop(edge * 1.3, 'rgba(255,255,255,0.45)');
  grad.addColorStop(0.85, 'rgba(255,255,255,0.3)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return textureFromCanvas(c);
}

/** A ring set on the floor at `pos` each frame (the Ossuary Cantor's choir's): a bright soft band at its radius and
 *  the ground outside it lit, both with no hard edge. `set(radius, edge, outside)` places it, each part lit by its
 *  share (0..1); `dispose` takes it away. */
export function edgeRing(pos: Pos, color: ColorRepresentation, intensity = 1.4) {
  const edge = softQuad(pos, TEX.front, color, intensity * 1.3, 0, 0.1);
  const out = softQuad(pos, TEX.outside, color, intensity * 0.55, 0, 0.095);
  const dispose = tracked(edge.m, [edge.mat, out.mat]);
  G.scene.add(out.m);
  return {
    set(radius: number, edgeLight: number, outsideLight: number): void {
      edge.m.scale.setScalar(radius / BAND_PEAK);
      out.m.scale.setScalar(radius / OUTSIDE_AT);
      edge.mat.opacity = edgeLight;
      out.mat.opacity = outsideLight * 0.8;
    },
    dispose(): void {
      G.scene.remove(out.m);
      dispose();
    },
  };
}

/** A soft ring of light swelling out from `from` to `to` m and fading (a shockwave's, with no hard edge). */
export function glowRing(pos: Pos, { color = 0xffffff, intensity = 2, from = 0.3, to = 4, life = 0.5 } = {}) {
  const pool = FX_POOLS.halo;
  const h = pool.alloc();
  const x = pos.x, y = floor(pos) + 0.08, z = pos.z;
  _poolCol.set(color).multiplyScalar(intensity);
  const cr = _poolCol.r, cg = _poolCol.g, cb = _poolCol.b;
  let t = 0;
  return placed(addEffect({
    update(dt: number) {
      t += dt;
      const k = Math.min(1, t / life);
      const s = (from + (to - from) * (1 - (1 - k) ** 3)) / HALO_PEAK;
      const op = (1 - k) ** 1.6;
      pool.set(h, x, y, z, s, s, s, 0, cr * op, cg * op, cb * op);
      return k < 1;
    },
    dispose() { pool.free(h); },
  }));
}

/** A warning of light where an attack lands: a soft band at `radius` breathing slowly (well under 1.5 a second) and a
 *  soft glow filling in from the middle over `duration`, both with no hard edge. Call cancel() to take it away. */
export function glowTelegraph(pos: Pos, radius: number, duration: number, color: ColorRepresentation): Effect & { cancel(): void } {
  // (its rim wide and falling off inward: a narrow band still read as a drawn line round it)
  const rimPool = FX_POOLS.rim, fillPool = FX_POOLS.soft;
  const bandH = rimPool.alloc(), fillH = fillPool.alloc();
  const x = pos.x, z = pos.z, baseY = floor(pos);
  const bandS = radius / RIM_PEAK;
  _poolCol.set(color);
  const br = _poolCol.r * 1.25, bg = _poolCol.g * 1.25, bb = _poolCol.b * 1.25;
  const fr = _poolCol.r * 0.9, fg = _poolCol.g * 0.9, fb = _poolCol.b * 0.9;
  let t = 0, dead = false;
  return placed(addEffect<Effect & { cancel(): void }>({
    cancel() { dead = true; },
    update(dt: number) {
      t += dt;
      const k = Math.min(1, t / duration);
      const fillS = Math.max(0.01, radius * k);
      const bandOp = 0.7 + 0.25 * Math.sin(t * 7);
      const fillOp = 0.25 + 0.35 * k;
      rimPool.set(bandH, x, baseY + 0.07, z, bandS, bandS, bandS, 0, br * bandOp, bg * bandOp, bb * bandOp);
      fillPool.set(fillH, x, baseY + 0.065, z, fillS, fillS, fillS, 0, fr * fillOp, fg * fillOp, fb * fillOp);
      return !dead && k < 1;
    },
    dispose() { rimPool.free(bandH); fillPool.free(fillH); },
  }));
}

export function updateEffects(dt: number): void {
  updateRubble(dt);
  for (let i = active.length - 1; i >= 0; i--) {
    if (!active[i].update(dt)) { active[i].dispose?.(); active.splice(i, 1); }
  }
  flushFxPools();
}

/** For a harness (tools/lab): how many effects are going now where they were cast (not one standing, `Effect.standing`). */
export const effectsGoing = (): number => active.filter((e) => !e.standing).length;

export function clearEffects(): void {
  for (const e of active) e.dispose?.();
  active.length = 0;
  for (let i = 0; i < ALL_FX_POOLS.length; i++) ALL_FX_POOLS[i].clear();
  clearRubble();
}

function tracked(obj: Node, mats: Material[]): () => void {
  G.scene.add(obj);
  return () => { G.scene.remove(obj); for (const m of mats) m.dispose(); };
}

// Expanding ground shockwave ring.
export function shockwave(pos: Pos, { color = 0xffffff, intensity = 3, from = 0.3, to = 4, life = 0.45, y = floor(pos) + 0.08, thickness = 1 } = {}) {
  const pool = FX_POOLS.ring;
  const h = pool.alloc();
  const x = pos.x, z = pos.z;
  _poolCol.set(color).multiplyScalar(intensity);
  const cr = _poolCol.r, cg = _poolCol.g, cb = _poolCol.b;
  pool.set(h, x, y, z, from, thickness, from, 0, cr, cg, cb);
  pool.flush();
  let t = 0;
  return addEffect({
    update(dt: number) {
      t += dt; const k = Math.min(1, t / life);
      const s = from + (to - from) * (1 - (1 - k) ** 3);
      const op = (1 - k) ** 1.5;
      pool.set(h, x, y, z, s, 1, s, 0, cr * op, cg * op, cb * op);
      return k < 1;
    },
    dispose() { pool.free(h); },
  });
}

/** The ground flash's look (#214): a band of light round a dark middle, a wave spreading out (`hollow` 1), or a lit
 *  disc (0, compared in the lab: `--tune groundFlash.hollow=0`). Over the shoulder the camera looks down on the floor
 *  at the hero's feet, and the disc lit it whole: Iron Bellow's brightest sixteenth was 150 (92 without the flash),
 *  Glacial Nova's 163; hollow, 114 and 149. Made smaller or spreading from its middle, the disc still lit that floor
 *  (163 at 0.6 of its size). Its strength is never tuned: effects stay at full strength (`src/core/AGENTS.md`). */
export const GROUND_FLASH = tunable('groundFlash', { hollow: 1 });

// Flat glow on the ground (a flash under a blow or a cast).
export function groundFlash(pos: Pos, { color = 0xffffff, intensity = 2, radius = 3, life = 0.35 } = {}) {
  const pool = GROUND_FLASH.hollow ? FX_POOLS.band : FX_POOLS.soft;
  const h = pool.alloc();
  const x = pos.x, y = floor(pos) + 0.06, z = pos.z;
  _poolCol.set(color).multiplyScalar(intensity);
  const cr = _poolCol.r, cg = _poolCol.g, cb = _poolCol.b;
  pool.set(h, x, y, z, radius, radius, radius, 0, cr, cg, cb);
  pool.flush();
  let t = 0;
  return addEffect({
    update(dt: number) {
      t += dt;
      const op = Math.max(0, 1 - t / life);
      pool.set(h, x, y, z, radius, radius, radius, 0, cr * op, cg * op, cb * op);
      return t < life;
    },
    dispose() { pool.free(h); },
  });
}

/**
 * A ring of sound rolling out over the floor (the Bell-Warden's toll): its radius grows at `speed` m/s, linear as the
 * gameplay's front is (a shockwave eases out), from `from` to `reach`, fading as it goes, `thickness` its band's share
 * of the radius. Dim and one sweep a ring (the root's flash rule: a pattern crossing the view flashes too). `onStep`
 * is told the radius before and after each frame's growth (the toll judges its hero there).
 */
export function soundRing(pos: Pos, { color = 0xd8e4ff, intensity = 1.3, speed = 9, from = 1, reach = 24, delay = 0,
  onStep = null as ((r0: number, r1: number) => void) | null } = {}) {
  // (soft rings of light: a band at its front, a wash behind it, neither with a hard edge)
  const front = softQuad({ x: 0, z: 0, y: 0 }, TEX.front, color, intensity * 1.2, 0, 0);
  const behind = softQuad({ x: 0, z: 0, y: 0 }, TEX.halo, color, intensity * 0.45, 0, -0.005);
  const mat = front.mat, inner = behind.mat, m = front.m, wash = behind.m;
  m.position.set(0, 0, 0);
  wash.position.set(0, -0.005, 0);
  const g = new Node();
  g.add(m, wash);
  g.position.set(pos.x, floor(pos) + 0.09, pos.z);
  g.visible = false;
  const dispose = tracked(g, [mat, inner]);
  let t = -delay, r = from;
  return addEffect({
    update(dt: number) {
      t += dt;
      if (t < 0) return true;
      const r0 = r;
      r = from + speed * t;
      onStep?.(r0, Math.min(r, reach));
      const k = Math.min(1, (r - from) / (reach - from));
      g.visible = true;
      m.scale.setScalar(r / BAND_PEAK);
      wash.scale.setScalar((r * 0.9) / HALO_PEAK);
      mat.opacity = (1 - k) ** 1.4;
      inner.opacity = (1 - k) ** 2 * 0.8;
      return r < reach;
    },
    dispose,
  });
}

// Ground decal that fades out (scorch / frost).
export function decal(pos: Pos, { type = 'scorch' as 'scorch' | 'frost', size = 2.5, life = 6, opacity = 1 } = {}) {
  const y = floor(pos) + 0.03 + Math.random() * 0.01;
  const rotY = Math.random() * Math.PI * 2;
  if (type === 'frost') {
    const pool = FX_POOLS.frost;
    const h = pool.alloc();
    const x = pos.x, z = pos.z;
    const base = 0.8 * opacity;
    pool.set(h, x, y, z, size, size, size, rotY, base, base, base);
    pool.flush();
    let t = 0, lastOp = opacity;
    return addEffect({
      update(dt: number) {
        t += dt;
        const op = opacity * Math.min(1, (life - t) / 1.5);
        if (op !== lastOp) {
          lastOp = op;
          const c = 0.8 * op;
          pool.set(h, x, y, z, size, size, size, rotY, c, c, c);
        }
        return t < life;
      },
      dispose() { pool.free(h); },
    });
  }
  const mat = new UnlitMaterial({ map: TEX[type], transparent: true, depthWrite: false, opacity, polygonOffset: true, polygonOffsetFactor: -2 });
  const m = new Mesh(GEO.plane, mat);
  m.name = `${type} decal`;
  m.position.set(pos.x, y, pos.z);
  m.rotation.y = rotY;
  m.scale.setScalar(size);
  m.renderOrder = 1;
  const dispose = tracked(m, [mat]);
  let t = 0;
  return addEffect({
    update(dt: number) {
      t += dt;
      const nextOp = opacity * Math.min(1, (life - t) / 1.5);
      if (nextOp !== mat.opacity) mat.opacity = nextOp;
      return t < life;
    },
    dispose,
  });
}

// Enemy attack telegraph: outline ring + filling disc. Call cancel() to remove early.
export function telegraph(pos: Pos, radius: number, duration: number, color: ColorRepresentation = 0xff3020): Effect & { cancel(): void; group: Node } {
  const ringPool = FX_POOLS.ring, discPool = FX_POOLS.disc;
  const ringH = ringPool.alloc(), discH = discPool.alloc();
  const x = pos.x, y = floor(pos) + 0.07, z = pos.z;
  _poolCol.set(color);
  const rr = _poolCol.r * 1.6, rg = _poolCol.g * 1.6, rb = _poolCol.b * 1.6;
  const fr = _poolCol.r * 0.8 * 0.35, fg = _poolCol.g * 0.8 * 0.35, fb = _poolCol.b * 0.8 * 0.35;
  ringPool.set(ringH, x, y, z, radius, 1, radius, 0, rr * 0.9, rg * 0.9, rb * 0.9);
  discPool.set(discH, x, y, z, 1, 1, 1, 0, fr, fg, fb);
  ringPool.flush();
  discPool.flush();
  // Lightweight anchor node kept off G.scene (under TELE_ROOT) so `lab throws`/`twinsBelt` can inspect
  // `ring.parent`, `ring.visible`, and `ring.position` with zero scene-graph or engine overhead.
  const g = new Node();
  g.position.set(x, y, z);
  TELE_ROOT.add(g);
  let t = 0, dead = false;
  const e = addEffect<Effect & { cancel(): void; group: Node }>({
    cancel() { dead = true; },
    group: g,
    update(dt: number) {
      t += dt; const k = Math.min(1, t / duration);
      // a slow pulse: a large ring flashing 3+ times a second is a photosensitivity hazard
      const op = 0.75 + 0.25 * Math.sin(t * 9);
      ringPool.set(ringH, x, y, z, radius, 1, radius, 0, rr * op, rg * op, rb * op);
      discPool.set(discH, x, y, z, radius * k, 1, radius * k, 0, fr, fg, fb);
      return !dead && k < 1;
    },
    dispose() {
      TELE_ROOT.remove(g);
      ringPool.free(ringH);
      discPool.free(discH);
    },
  });
  return e;
}

/**
 * A soft glow on the floor that drifts (the Rootmother's spore clouds): a filled soft disc, `radius` m (a cloud fills
 * its circle: not the ground flash's band, #917), moved to where `at` says each frame (false: gone), swelling in over its
 * first half second and fading over its last. A slow churn (well under a beat a second).
 */
export function driftGlow(at: (t: number, out: Vec3) => boolean, radius: number, life: number,
  { color = 0x8adf40, intensity = 0.9 } = {}): Effect {
  const pool = FX_POOLS.soft;
  const h = pool.alloc();
  _poolCol.set(color).multiplyScalar(intensity);
  const cr = _poolCol.r, cg = _poolCol.g, cb = _poolCol.b;
  const pos = new Vec3();
  let t = 0;
  return placed(addEffect({
    update(dt: number) {
      t += dt;
      if (!at(t, pos)) return false;
      const s = radius * (0.9 + 0.1 * Math.sin(t * 2.1)) * Math.min(1, 0.4 + t * 1.2);
      const op = Math.min(1, t * 2, Math.max(0, life - t)) * (0.75 + 0.25 * Math.sin(t * 1.7));
      pool.set(h, pos.x, floor(pos) + 0.055, pos.z, s, s, s, 0, cr * op, cg * op, cb * op);
      return t < life;
    },
    dispose() { pool.free(h); },
  }));
}

// A pool of lava left where a chunk landed (the Cinder Brute's, entities/throws.ts): a glowing disc over a scorch,
// swelling in, churning slowly (well under a beat a second) and cooling out over its last second.
export function lavaPool(pos: Pos, radius: number, life: number, color: ColorRepresentation = 0xff5a14): Effect {
  const pool = FX_POOLS.soft;
  const glowH = pool.alloc(), coreH = pool.alloc();
  const x = pos.x, z = pos.z, baseY = floor(pos);
  _poolCol.set(color).multiplyScalar(1.6);
  const gr = _poolCol.r, gg = _poolCol.g, gb = _poolCol.b;
  _poolCol.set(0xffc060).multiplyScalar(1.1);
  const cr = _poolCol.r, cg = _poolCol.g, cb = _poolCol.b;
  decal(pos, { size: radius * 1.5, life: life + 4 });
  let t = 0;
  return placed(addEffect({
    update(dt: number) {
      t += dt;
      const swell = Math.min(1, t / 0.25), cool = Math.min(1, Math.max(0, life - t));
      const gs = radius * (0.6 + 0.4 * swell);
      const cs = radius * 0.6 * (0.9 + 0.1 * Math.sin(t * 4));
      const gOp = cool * (0.85 + 0.15 * Math.sin(t * 3.1));
      const cOp = cool * cool * 0.8;
      pool.set(glowH, x, baseY + 0.05, z, gs, gs, gs, 0, gr * gOp, gg * gOp, gb * gOp);
      pool.set(coreH, x, baseY + 0.06, z, cs, cs, cs, 0, cr * cOp, cg * cOp, cb * cOp);
      return t < life;
    },
    dispose() { pool.free(glowH); pool.free(coreH); },
  }));
}

/** how long each tile of a lane on the floor is (m): laid at its own middle's floor, so a lane over the dais's step
 *  climbs it tile by tile rather than running under it */
const LANE_TILE = 1.4;

/**
 * A lane burning onto the floor (the Stag of Ash's charge, entities/stag.ts): from (ox, oz) along `angle` for `length`
 * m, `width` m wide, its fill running out along it over `duration` s and its two edges glowing all the while, a slow
 * pulse (well under the flash rule). The telegraph's materials, one fill and one edge for the whole lane. Call
 * `cancel()` to take it away early.
 */
export function laneMark(ox: number, oz: number, angle: number, length: number, width: number, duration: number,
  color: ColorRepresentation = 0xff6a20): Effect & { cancel(): void } {
  const fillMat = additive(color, 0.8, 0.35), edgeMat = additive(color, 1.6, 0.9);
  const g = new Node(), dx = Math.sin(angle), dz = Math.cos(angle);
  const n = Math.max(1, Math.ceil(length / LANE_TILE)), tile = length / n;
  const fills: Mesh[] = [];
  for (let i = 0; i < n; i++) {
    const along = (i + 0.5) * tile, x = ox + dx * along, z = oz + dz * along, y = floor({ x, z }) + 0.07;
    const fill = new Mesh(GEO.plane, fillMat);
    fill.name = 'lane';
    fill.position.set(x, y, z);
    fill.rotation.y = angle;
    fill.scale.set(width / 2, 1, tile / 2);
    fill.visible = false;
    fills.push(fill);
    for (const side of [-1, 1]) {
      const edge = new Mesh(GEO.plane, edgeMat);
      edge.name = 'lane edge';
      edge.position.set(x + dz * side * width / 2, y + 0.005, z - dx * side * width / 2);
      edge.rotation.y = angle;
      edge.scale.set(0.07, 1, tile / 2);
      g.add(edge);
    }
    g.add(fill);
  }
  const dispose = tracked(g, [fillMat, edgeMat]);
  let t = 0, dead = false;
  return addEffect<Effect & { cancel(): void }>({
    cancel() { dead = true; },
    update(dt: number) {
      t += dt;
      const k = Math.min(1, t / duration);
      fills.forEach((f, i) => { f.visible = i < Math.ceil(k * n); });
      // (a slow pulse: a large mark flashing 3+ times a second is a photosensitivity hazard)
      edgeMat.opacity = 0.75 + 0.25 * Math.sin(t * 8);
      return !dead && k < 1;
    }, dispose,
  });
}

/** how far apart the fire's flames sit along a line it burns (m) */
const FIRE_STEP = 0.85;

/**
 * Fire left burning along the floor from (x0, z0) to (x1, z1) for `life` s (the Stag of Ash's charge): soft glowing
 * pools of it along the line over a scorch (filled soft discs: a fire fills its patch, not the ground flash's band,
 * #917), each churning slowly at its own pace (well under a beat a second), flames
 * and embers rising over it and smoke above, dying down over its last two seconds. The lava pool's materials, one of
 * each for the whole line, and the particle pools: nothing to compile.
 */
export function fireLine(x0: number, z0: number, x1: number, z1: number, reach: number, life: number): Effect {
  const glowMat = additive(0xff5a14, 1.5);
  glowMat.map = TEX.soft;
  const coreMat = additive(0xffb050, 1.0);
  coreMat.map = TEX.soft;
  const scorchMat = new UnlitMaterial({ map: TEX.scorch, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  const g = new Node(), length = Math.hypot(x1 - x0, z1 - z0);
  const n = Math.max(1, Math.round(length / FIRE_STEP)), pools: { glow: Mesh; core: Mesh; phase: number; x: number; z: number; y: number }[] = [];
  for (let i = 0; i <= n; i++) {
    const k = i / n, x = x0 + (x1 - x0) * k, z = z0 + (z1 - z0) * k, y = floor({ x, z });
    const scorch = new Mesh(GEO.plane, scorchMat);
    scorch.name = 'fire scorch';
    scorch.position.set(x, y + 0.03, z);
    scorch.rotation.y = Math.random() * Math.PI * 2;
    scorch.scale.setScalar(reach * 1.5);
    scorch.renderOrder = 1;
    const glow = new Mesh(GEO.plane, glowMat), core = new Mesh(GEO.plane, coreMat);
    glow.name = 'fire glow';
    core.name = 'fire core';
    glow.position.set(x, y + 0.05, z);
    core.position.set(x, y + 0.06, z);
    g.add(scorch, glow, core);
    pools.push({ glow, core, phase: Math.random() * 6.3, x, z, y });
  }
  const dispose = tracked(g, [glowMat, coreMat, scorchMat]);
  const at = new Vec3();
  let t = 0, flame = 0, smoke = 0;
  return placed(addEffect({
    update(dt: number) {
      t += dt;
      const swell = Math.min(1, t / 0.3), dying = Math.min(1, Math.max(0, (life - t) / 2));
      for (const p of pools) {
        p.glow.scale.setScalar(reach * (0.7 + 0.3 * swell) * (0.92 + 0.08 * Math.sin(t * 2.3 + p.phase)));
        p.core.scale.setScalar(reach * 0.55 * swell * (0.85 + 0.15 * Math.sin(t * 3.1 + p.phase)));
      }
      glowMat.opacity = dying * 0.9;
      coreMat.opacity = dying * dying * 0.85;
      const nextScorchOp = Math.min(1, (life + 3 - t) / 3);
      if (nextScorchOp !== scorchMat.opacity) scorchMat.opacity = nextScorchOp;
      flame += dt;
      smoke += dt;
      if (dying > 0.15 && flame > 0.05) {
        flame = 0;
        const p = pools[Math.floor(Math.random() * pools.length)];
        at.set(p.x + (Math.random() - 0.5) * reach, p.y + 0.15, p.z + (Math.random() - 0.5) * reach);
        burst(at, { count: 2, color: 0xffa040, colorEnd: 0xff3010, intensity: 2.2 * dying, speed: 0.4, up: 2.2, life: 0.7, size: 0.32, sizeEnd: 0.05, gravity: -1.5, drag: 1.5 });
      }
      if (dying > 0.3 && smoke > 0.35) {
        smoke = 0;
        const p = pools[Math.floor(Math.random() * pools.length)];
        at.set(p.x, p.y + 0.8, p.z);
        smokePuff(at, { count: 1, color: 0x1a1410, alpha: 0.3, size: 0.9, sizeEnd: 2.4, speed: 0.3, rise: 1.2, life: 2 });
      }
      return t < life + 3;
    }, dispose,
  }));
}

// Jagged lightning bolt rendered as a camera-facing ribbon.
const _a = new Vec3(), _b = new Vec3(), _d = new Vec3(), _side = new Vec3(), _view = new Vec3();
export function lightning(from: Vec3, to: Vec3, { color = 0x9fb2ff, intensity = 5, width = 0.09, life = 0.14, segments = 12, jag = 0.5, branches = 2 } = {}) {
  const build = (a: Vec3, b: Vec3, segs: number, w: number) => {
    const pts: Vec3[] = [];
    _d.subVectors(b, a);
    for (let i = 0; i <= segs; i++) {
      const p = a.clone().addScaledVector(_d, i / segs);
      if (i > 0 && i < segs) p.add(new Vec3(rand(-jag, jag), rand(-jag, jag) * 0.6, rand(-jag, jag)));
      pts.push(p);
    }
    const pos = new Float32Array(pts.length * 2 * 3);
    G.camera.getWorldDirection(_view);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[Math.min(i + 1, pts.length - 1)], o = pts[Math.max(i - 1, 0)];
      _side.subVectors(q, o).cross(_view).normalize().multiplyScalar(w * (1 - (i / pts.length) * 0.5));
      pos.set([p.x + _side.x, p.y + _side.y, p.z + _side.z, p.x - _side.x, p.y - _side.y, p.z - _side.z], i * 6);
    }
    const idx: number[] = [];
    for (let i = 0; i < pts.length - 1; i++) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    const geo = new Geometry();
    geo.setAttribute('position', new Attribute(pos, 3));
    geo.setIndex(idx);
    return { geo, pts };
  };
  const mat = additive(color, intensity);
  const group = new Node();
  const geos: Geometry[] = [];
  const main = build(from, to, segments, width);
  group.add(new Mesh(main.geo, mat)); geos.push(main.geo);
  for (let i = 0; i < branches; i++) {
    const start = main.pts[1 + Math.floor(Math.random() * (main.pts.length - 2))];
    _a.copy(start); _b.copy(start).add(new Vec3(rand(-1.5, 1.5), rand(-1, 0.3), rand(-1.5, 1.5)));
    const br = build(_a.clone(), _b.clone(), 5, width * 0.5);
    group.add(new Mesh(br.geo, mat)); geos.push(br.geo);
  }
  G.scene.add(group);
  let t = 0;
  return addEffect({
    update(dt: number) { t += dt; mat.opacity = Math.random() < 0.3 ? 0.3 : 1 - t / life; return t < life; },
    dispose() { G.scene.remove(group); mat.dispose(); for (const g of geos) g.dispose(); },
  });
}

/** What spikes erupting from the ground are: ice (a frost skill's), or thorns (the Rootmother's: dark wood, a little
 *  sap in it). The same material's program either way: its colours and strengths alone differ. */
const SPIKES = {
  ice: { color: 0xbfe8ff, emissive: 0x3aa0ff, emissiveIntensity: 0.6, roughness: 0.15, opacity: 0.9, clearcoat: 1 },
  thorn: { color: 0x2e2216, emissive: 0x3a6a10, emissiveIntensity: 0.12, roughness: 0.75, opacity: 1, clearcoat: 0.1 },
};

// Spikes erupting from the ground in a radius (ice by default), standing `life` s in all, `height` times their size.
export function iceSpikes(center: Pos, radius: number, count = 28, inner = 0,
  { look = 'ice' as keyof typeof SPIKES, life = 2.2, height = 1 } = {}): Effect {
  const mat = new LitMaterial({ ...SPIKES[look], metalness: 0, transparent: true, flatShading: true });
  const inst = new InstancedMesh(GEO.spike, mat, count);
  inst.name = `${look} spikes`;
  inst.castShadow = true;
  const data: { x: number; z: number; s: number; delay: number; tilt: number; rot: number; tilt2: number }[] = [];
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2, r = Math.sqrt(inner * inner + Math.random() * (radius * radius - inner * inner));
    data.push({ x: center.x + Math.cos(a) * r, z: center.z + Math.sin(a) * r, s: rand(0.5, 1.3), delay: (r / radius) * 0.25, tilt: rand(-0.5, 0.5), rot: rand(0, 6.28), tilt2: rand(-0.5, 0.5) });
  }
  const m4 = new Mat4(), q = new Quat(), e = new Euler(), s = new Vec3(), p = new Vec3();
  G.scene.add(inst);
  let t = 0, settled = false;
  return placed(addEffect({
    update(dt: number) {
      t += dt;
      const still = t > 0.38 && t < life - 0.5;
      if (!still || !settled) {
        settled = still;
        for (let i = 0; i < count; i++) {
          const d = data[i];
          const lt = t - d.delay;
          let k = lt <= 0 ? 0 : Math.min(1, lt / 0.12);
          if (t > life - 0.5) k *= Math.max(0, (life - t) / 0.5);
          e.set(d.tilt, d.rot, d.tilt2); q.setFromEuler(e);
          s.set(d.s * (0.6 + 0.4 * k), d.s * k * height + 0.001, d.s * (0.6 + 0.4 * k));
          p.set(d.x, groundHeight(d.x, d.z) - 0.1, d.z);
          m4.compose(p, q, s);
          inst.setMatrixAt(i, m4);
        }
        inst.instanceMatrix.needsUpdate = true;
      }
      return t < life;
    },
    dispose() { G.scene.remove(inst); mat.dispose(); inst.dispose(); },
  }));
}

export function effectCount(): number { return active.length; }

// Jagged radial cracks (white on transparent), tinted by the material.
function crackTexture(): CanvasTexture {
  const size = 512, c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.strokeStyle = '#fff'; g.lineCap = 'round';
  g.shadowColor = '#fff'; g.shadowBlur = 6;
  const branch = (x: number, y: number, a: number, len: number, w: number, depth: number): void => {
    g.lineWidth = w;
    g.beginPath(); g.moveTo(x, y);
    let px = x, py = y;
    const steps = 6;
    for (let i = 0; i < steps; i++) {
      a += rand(-0.45, 0.45);
      px += Math.cos(a) * len / steps; py += Math.sin(a) * len / steps;
      g.lineTo(px, py);
      if (depth > 0 && Math.random() < 0.3) { g.stroke(); branch(px, py, a + rand(-1, 1), len * 0.45, w * 0.6, depth - 1); g.lineWidth = w; g.beginPath(); g.moveTo(px, py); }
    }
    g.stroke();
  };
  for (let i = 0; i < 11; i++) branch(size / 2, size / 2, (i / 11) * Math.PI * 2 + rand(-0.2, 0.2), rand(150, 240), 5, 2);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/** Small rotating rune glyph marking a target spot. Returns an effect with cancel(). */
export function glyphMarker(pos: Pos, { radius = 1.2, color = 0xffffff, intensity = 1.2, life = 0.5 } = {}) {
  const pool = FX_POOLS.rune;
  const h = pool.alloc();
  const x = pos.x, y = floor(pos) + 0.05, z = pos.z;
  _poolCol.set(color).multiplyScalar(intensity);
  const cr = _poolCol.r, cg = _poolCol.g, cb = _poolCol.b;
  pool.set(h, x, y, z, radius * 1.3, radius * 1.3, radius * 1.3, 0, 0, 0, 0);
  pool.flush();
  let t = 0, rot = 0, dead = false;
  const e = addEffect({
    cancel() { dead = true; },
    update(dt: number) {
      t += dt;
      rot += dt * 2.5;
      const k = Math.min(1, t / life);
      const s = radius * (1.3 - 0.3 * k);
      const op = Math.min(1, t * 6) * (0.75 + 0.25 * Math.sin(t * 9));
      pool.set(h, x, y, z, s, s, s, rot, cr * op, cg * op, cb * op);
      return !dead && t < life + 0.1;
    },
    dispose() { pool.free(h); },
  });
  return e;
}

/** how long a light pillar takes to rise to its whole light (s) */
const PILLAR_RISE = 0.06;

/** Brief vertical beam of light (impact from above). `sink`: the share of its height it loses as it fades (0: its
 *  top stays where it was, for pillars that come one after another, each lit till the next's comes). */
export function lightPillar(pos: Pos, { color = 0xffffff, intensity = 3, radius = 0.6, height = 9, life = 0.45, sink = 0.4 } = {}) {
  const pool = FX_POOLS.pillar;
  const h = pool.alloc();
  const x = pos.x, y = floor(pos), z = pos.z;
  _poolCol.set(color).multiplyScalar(intensity);
  const cr = _poolCol.r, cg = _poolCol.g, cb = _poolCol.b;
  let t = 0;
  return placed(addEffect({
    update(dt: number) {
      t += dt;
      const k = t / life;
      const w = radius * (1 - k) ** 0.5;
      // (risen over its first frames: shown whole at once, every 0.14 s a Starfall's crystals land, the over-the-
      // shoulder view flashed 3 times a second, `lab cast starfall`)
      const op = Math.min(1, t / PILLAR_RISE) * (1 - k) ** 2;
      pool.set(h, x, y, z, w, height * (1 - sink * k), w, 0, cr * op, cg * op, cb * op);
      return k < 1;
    },
    dispose() { pool.free(h); },
  }));
}

/** Glowing cracks in the floor that cool down and fade. */
export function crackDecal(pos: Pos, { size = 3, color = 0xffffff, intensity = 2.5, life = 3 } = {}) {
  const pool = FX_POOLS.crack;
  const h = pool.alloc();
  const x = pos.x, y = floor(pos) + 0.04, z = pos.z;
  const rotY = Math.random() * Math.PI * 2;
  _poolCol.set(color).multiplyScalar(intensity);
  const cr = _poolCol.r, cg = _poolCol.g, cb = _poolCol.b;
  pool.set(h, x, y, z, size, size, size, rotY, cr, cg, cb);
  pool.flush();
  let t = 0;
  return addEffect({
    update(dt: number) {
      t += dt;
      const k = t / life;
      // flash hot, then cool to a dim ember glow
      const m = Math.max(0, 1.6 * Math.exp(-t * 3) + 0.35 * (1 - k));
      pool.set(h, x, y, z, size, size, size, rotY, cr * m, cg * m, cb * m);
      return k < 1;
    },
    dispose() { pool.free(h); },
  });
}

/** Crystals jut out of the ground around a point, then shatter. `onShatter(pos)` per crystal. */
export function crystalBurst(center: Pos, { count = 8, radius = 1.6, color = 0x5dffa8, life = 1.1, scale = 1, onShatter = null as ((p: Vec3) => void) | null } = {}): Effect {
  const mat = new LitMaterial({
    color: 0x0c2a1e, emissive: new Color(color), emissiveIntensity: 2.2, roughness: 0.15, metalness: 0.1, flatShading: true,
    transparent: true,
  });
  const inst = new InstancedMesh(GEO.crystal, mat, count);
  inst.castShadow = true;
  const data: { x: number; z: number; a: number; tilt: number; s: number; spin: number; delay: number }[] = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + rand(-0.3, 0.3), r = rand(0.3, 1) * radius;
    // tilt outwards, away from the impact
    data.push({ x: center.x + Math.cos(a) * r, z: center.z + Math.sin(a) * r, a, tilt: rand(0.35, 0.8), s: rand(0.7, 1.3) * scale, spin: rand(0, 6.28), delay: r / radius * 0.08 });
  }
  const m4 = new Mat4(), q = new Quat(), e = new Euler(), s = new Vec3(), p = new Vec3();
  G.scene.add(inst);
  let t = 0, shattered = false, grown = false;
  return placed(addEffect({
    update(dt: number) {
      t += dt;
      if (!grown) {
        for (let i = 0; i < count; i++) {
          const d = data[i];
          const lt = t - d.delay;
          const grow = lt <= 0 ? 0 : 1 - (1 - Math.min(1, lt / 0.09)) ** 3;
          // axis tilted away from the centre: rotate around the tangent
          e.set(Math.sin(d.a) * d.tilt, d.spin, -Math.cos(d.a) * d.tilt, 'YXZ'); q.setFromEuler(e);
          s.set(d.s, d.s * grow + 0.001, d.s);
          p.set(d.x, Math.max(center.y ?? 0, groundHeight(d.x, d.z)) - 0.15, d.z);
          inst.setMatrixAt(i, m4.compose(p, q, s));
        }
        inst.instanceMatrix.needsUpdate = true;
        if (t >= 0.18) grown = true;
      }
      const nextEm = 2.2 + Math.max(0, 1 - t * 3) * 4;
      if (nextEm !== mat.emissiveIntensity) mat.emissiveIntensity = nextEm;
      if (!shattered && t > life) {
        shattered = true;
        if (onShatter) for (const d of data) onShatter(new Vec3(d.x, 0.5 * d.s, d.z));
        return false;
      }
      return true;
    },
    dispose() { G.scene.remove(inst); mat.dispose(); inst.dispose(); },
  }));
}
